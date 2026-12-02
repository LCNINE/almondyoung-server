import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { Permission } from '@app/authorization';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { loadSellmateShipmentIds } from '../../fulfillment/services/sellmate-handed-over-shipments';
import { ShipmentPlanningService } from '../../fulfillment/services/shipment-planning.service';
import { OrderEditTargetReader } from '../order-edit-target.reader';
import type {
  ApplyContext,
  HandlerApplied,
  HandlerPreview,
  OrderEditEffect,
  OrderEditInputOf,
  TransactionOrderEditHandler,
} from '../order-edit.types';
import { moveRefusal, sumBySku } from './shipment-moves';

type SplitEdit = OrderEditInputOf<'split'>;

/** 적용이 쓰는 것 — 미리보기가 읽은 상자 버전·줄마다 커널에 넘길 줄 버전·옮겨지는 몫·효과 문구 */
interface SplitPlan {
  manifestVersion: number;
  moves: { shipmentLineId: string; qty: number; expectedLineVersion: number }[];
  moved: { skuId: string; qty: number }[];
  effects: OrderEditEffect[];
}

/** 편집 «나누기» — 고른 줄·수량을 새 작성 중 상자로 옮기는 커널(`split`)을 관문의 한 길로 감싼다 */
@Injectable()
export class SplitEditHandler implements TransactionOrderEditHandler<'split', SplitPlan> {
  readonly mode = 'transaction' as const;
  readonly kind = 'split';
  readonly permission: Permission = 'fulfillment.warehouse.operate';

  constructor(
    private readonly planning: ShipmentPlanningService,
    private readonly targets: OrderEditTargetReader,
  ) {}

  async preview(tx: DbTx, salesOrderId: string, edit: SplitEdit): Promise<HandlerPreview<SplitPlan>> {
    if (!(await this.targets.shipmentInOrder(tx, salesOrderId, edit.shipmentId))) {
      return { refusal: { code: 'ORDER_EDIT_TARGET_NOT_IN_ORDER', message: '이 주문의 상자가 아닙니다' } };
    }
    const [box] = await tx
      .select({ status: wmsTables.shipments.status, supplierId: wmsTables.shipments.supplierId })
      .from(wmsTables.shipments)
      .where(eq(wmsTables.shipments.id, edit.shipmentId))
      .limit(1);
    if (!box || box.status !== 'draft') {
      return {
        refusal: {
          code: 'ORDER_EDIT_BOX_NOT_DRAFT',
          message: '작성 중인 상자만 나눌 수 있습니다. 출고 준비에서 빼기로 작성 중으로 되돌린 뒤 다시 하세요',
        },
      };
    }
    if ((await loadSellmateShipmentIds(tx, [edit.shipmentId])).size > 0) {
      return {
        refusal: { code: 'ORDER_EDIT_BLOCKED', message: '셀메이트로 내보내는 상자입니다. 셀메이트에서 고치세요' },
      };
    }
    const inWork = await this.targets.boxWorkRefusal(tx, edit.shipmentId);
    if (inWork) return { refusal: inWork };

    const lines = await this.targets.linesOfShipment(tx, edit.shipmentId);
    const refusal = moveRefusal(lines, salesOrderId, edit.moves, { supplierBox: box.supplierId !== null });
    if (refusal) return { refusal };

    const [version] = await this.targets.shipmentVersions(tx, [edit.shipmentId]);
    const byId = new Map(lines.map((line) => [line.id, line]));
    const picked = edit.moves.flatMap((move) => {
      const line = byId.get(move.shipmentLineId);
      return line ? [{ line, qty: move.qty }] : [];
    });
    const movedBySku = sumBySku(picked.map(({ line, qty }) => ({ skuId: line.skuId, qty })));
    const movedByLine = new Map(picked.map(({ line, qty }) => [line.id, qty]));
    const stays = sumBySku(
      lines.map((line) => ({ skuId: line.skuId, qty: line.qty - (movedByLine.get(line.id) ?? 0) })),
    );
    const codes = await this.targets.skuCodes(
      tx,
      [...movedBySku, ...stays].map((row) => row.skuId),
    );
    const code = (skuId: string) => codes.get(skuId) ?? skuId;
    const effects: OrderEditEffect[] = [
      ...movedBySku.map((row) => ({ text: `새 상자로: ${code(row.skuId)} ${row.qty}개`, tone: 'neutral' as const })),
      ...stays.map((row) => ({ text: `남는 상자: ${code(row.skuId)} ${row.qty}개`, tone: 'neutral' as const })),
    ];
    if (edit.newBoxFillsFirst) {
      effects.push({ text: '새 상자에 재고를 먼저 채웁니다', tone: 'neutral' });
    }
    return {
      refusal: null,
      permissions: [],
      fingerprint: {
        shipmentId: edit.shipmentId,
        manifestVersion: version.manifestVersion,
        reservationVersion: version.reservationVersion,
        lineVersions: picked.map(({ line }) => [line.id, line.lineVersion]).sort(compareById),
      },
      effects,
      plan: {
        manifestVersion: version.manifestVersion,
        moves: picked.map(({ line, qty }) => ({
          shipmentLineId: line.id,
          qty,
          expectedLineVersion: line.lineVersion,
        })),
        moved: movedBySku,
        effects,
      },
    };
  }

  async apply(tx: DbTx, ctx: ApplyContext, edit: SplitEdit, plan: SplitPlan): Promise<HandlerApplied> {
    const result = await this.planning.split(
      edit.shipmentId,
      {
        reason: ctx.reason,
        reasonCode: ctx.reasonCode ?? undefined,
        requestChannel: ctx.requestChannel ?? undefined,
        csCaseId: ctx.csCaseId ?? undefined,
        note: ctx.note ?? undefined,
        expectedManifestVersion: plan.manifestVersion,
        moves: plan.moves,
        newBoxFillsFirst: edit.newBoxFillsFirst,
      },
      ctx.kernelKey,
      ctx.actor,
      tx,
    );
    return {
      deltas: [
        {
          type: 'shipment_split',
          sourceShipmentId: result.source.shipmentId,
          targetShipmentId: result.target.shipmentId,
          operationId: result.operationId,
          moved: plan.moved,
        },
      ],
      effects: plan.effects,
      links: [{ targetType: 'shipment_operation', targetId: result.operationId, relationName: 'applied_by' }],
      relatedOrders: [],
      amendmentId: null,
    };
  }
}

function compareById(a: (string | number)[], b: (string | number)[]): number {
  return String(a[0]).localeCompare(String(b[0]));
}
