import { Injectable } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import type { Permission } from '@app/authorization';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { ShipmentPlanningService } from '../../fulfillment/services/shipment-planning.service';
import { OrderEditTargetReader } from '../order-edit-target.reader';
import type {
  ApplyContext,
  HandlerApplied,
  HandlerPreview,
  OrderEditEffect,
  OrderEditHandler,
  OrderEditInputOf,
} from '../order-edit.types';

type SplitEdit = OrderEditInputOf<'split_unreserved'>;
type SkuQty = { skuId: string; qty: number };

/** 상자 줄의 SKU 별 합 — 같은 SKU 가 여러 줄이면 합친다. SKU id 순으로 고정한다 */
function sumBySku(rows: SkuQty[]): SkuQty[] {
  const totals = new Map<string, number>();
  for (const row of rows) totals.set(row.skuId, (totals.get(row.skuId) ?? 0) + row.qty);
  return [...totals.entries()]
    .map(([skuId, qty]) => ({ skuId, qty }))
    .filter((row) => row.qty > 0)
    .sort((a, b) => (a.skuId < b.skuId ? -1 : a.skuId > b.skuId ? 1 : 0));
}

/** 편집 «있는 것만 먼저» — 상자의 미예약 몫을 새 작성 중 상자로 나누는 커널(`splitUnreserved`)을 관문의 한 길로 감싼다 */
@Injectable()
export class SplitUnreservedEditHandler implements OrderEditHandler<'split_unreserved'> {
  readonly kind = 'split_unreserved';
  readonly permission: Permission = 'fulfillment.warehouse.operate';

  constructor(
    private readonly planning: ShipmentPlanningService,
    private readonly targets: OrderEditTargetReader,
  ) {}

  async preview(tx: DbTx, salesOrderId: string, edit: SplitEdit): Promise<HandlerPreview> {
    if (!(await this.targets.shipmentInOrder(tx, salesOrderId, edit.shipmentId))) {
      return { refusal: { code: 'ORDER_EDIT_TARGET_NOT_IN_ORDER', message: '이 주문의 상자가 아닙니다' } };
    }
    const [box] = await tx
      .select({ status: wmsTables.shipments.status, supplierId: wmsTables.shipments.supplierId })
      .from(wmsTables.shipments)
      .where(eq(wmsTables.shipments.id, edit.shipmentId))
      .limit(1);
    if (!box || box.supplierId !== null || box.status !== 'draft') {
      return {
        refusal: {
          code: 'ORDER_EDIT_BOX_NOT_DRAFT',
          message: '작성 중인 창고 상자만 나눌 수 있습니다. 출고 준비에서 빼기로 작성 중으로 되돌린 뒤 다시 하세요',
        },
      };
    }
    const inWork = await this.targets.boxWorkRefusal(tx, edit.shipmentId);
    if (inWork) return { refusal: inWork };
    const lines = await this.linesOf(tx, edit.shipmentId);
    const missing = sumBySku(lines.map((line) => ({ skuId: line.skuId, qty: line.qty - line.reservedQty })));
    const reserved = sumBySku(lines.map((line) => ({ skuId: line.skuId, qty: line.reservedQty })));
    if (missing.length === 0) {
      return { refusal: { code: 'ORDER_EDIT_NOTHING_TO_CHANGE', message: '모자란 상품이 없습니다' } };
    }
    if (reserved.length === 0) {
      return {
        refusal: { code: 'ORDER_EDIT_NOTHING_TO_CHANGE', message: '있는 것이 없어 먼저 보낼 수 없습니다' },
      };
    }
    const [version] = await this.targets.shipmentVersions(tx, [edit.shipmentId]);
    const codes = await this.targets.skuCodes(
      tx,
      [...missing, ...reserved].map((row) => row.skuId),
    );
    const code = (skuId: string) => codes.get(skuId) ?? skuId;
    const effects: OrderEditEffect[] = [
      ...reserved.map((row) => ({ text: `먼저 보냄: ${code(row.skuId)} ${row.qty}개`, tone: 'gain' as const })),
      ...missing.map((row) => ({ text: `나중에 따로: ${code(row.skuId)} ${row.qty}개`, tone: 'neutral' as const })),
    ];
    return {
      refusal: null,
      fingerprint: {
        shipmentId: edit.shipmentId,
        manifestVersion: version.manifestVersion,
        reservationVersion: version.reservationVersion,
      },
      effects,
    };
  }

  async apply(tx: DbTx, ctx: ApplyContext, edit: SplitEdit): Promise<HandlerApplied> {
    const seen = await this.preview(tx, ctx.salesOrderId, edit);
    if (seen.refusal) throw new Error('order edit target vanished between preview and apply');
    const [version] = await this.targets.shipmentVersions(tx, [edit.shipmentId]);
    const lines = await this.linesOf(tx, edit.shipmentId);
    const moved = sumBySku(lines.map((line) => ({ skuId: line.skuId, qty: line.qty - line.reservedQty })));
    const result = await this.planning.splitUnreserved(
      edit.shipmentId,
      {
        reason: ctx.reason,
        reasonCode: ctx.reasonCode ?? undefined,
        requestChannel: ctx.requestChannel ?? undefined,
        csCaseId: ctx.csCaseId ?? undefined,
        note: ctx.note ?? undefined,
        expectedManifestVersion: version.manifestVersion,
      },
      ctx.kernelKey,
      ctx.actor,
      tx,
    );
    return {
      deltas: [
        {
          type: 'shipment_split_unreserved',
          sourceShipmentId: result.source.shipmentId,
          targetShipmentId: result.target.shipmentId,
          operationId: result.operationId,
          moved,
        },
      ],
      effects: seen.effects,
      links: [{ targetType: 'shipment_operation', targetId: result.operationId, relationName: 'applied_by' }],
      relatedOrders: [],
      amendmentId: null,
    };
  }

  private linesOf(tx: DbTx, shipmentId: string): Promise<{ skuId: string; qty: number; reservedQty: number }[]> {
    return tx
      .select({
        skuId: wmsTables.shipmentLines.skuId,
        qty: wmsTables.shipmentLines.qty,
        reservedQty: wmsTables.shipmentLines.reservedQty,
      })
      .from(wmsTables.shipmentLines)
      .where(eq(wmsTables.shipmentLines.shipmentId, shipmentId))
      .orderBy(asc(wmsTables.shipmentLines.id));
  }
}
