import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { Permission } from '@app/authorization';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { loadSellmateShipmentIds } from '../../fulfillment/services/sellmate-handed-over-shipments';
import { ShipmentPlanningService } from '../../fulfillment/services/shipment-planning.service';
import { OrderEditTargetReader, ShipmentLineView } from '../order-edit-target.reader';
import type {
  ApplyContext,
  HandlerApplied,
  HandlerPreview,
  OrderEditEffect,
  OrderEditHandler,
  OrderEditInputOf,
} from '../order-edit.types';
import { moveRefusal, sumBySku } from './shipment-moves';

type SplitEdit = OrderEditInputOf<'split'>;

/** 편집 «나누기» — 고른 줄·수량을 새 작성 중 상자로 옮기는 커널(`split`)을 관문의 한 길로 감싼다 */
@Injectable()
export class SplitEditHandler implements OrderEditHandler<'split'> {
  readonly kind = 'split';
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
      fingerprint: {
        shipmentId: edit.shipmentId,
        manifestVersion: version.manifestVersion,
        reservationVersion: version.reservationVersion,
        lineVersions: picked.map(({ line }) => [line.id, line.lineVersion]).sort(compareById),
      },
      effects,
    };
  }

  async apply(tx: DbTx, ctx: ApplyContext, edit: SplitEdit): Promise<HandlerApplied> {
    const seen = await this.preview(tx, ctx.salesOrderId, edit);
    if (seen.refusal) throw new Error('order edit target vanished between preview and apply');
    const [version] = await this.targets.shipmentVersions(tx, [edit.shipmentId]);
    const lines = await this.targets.linesOfShipment(tx, edit.shipmentId);
    const byId = new Map<string, ShipmentLineView>(lines.map((line) => [line.id, line]));
    const moves = edit.moves.map((move) => {
      const line = byId.get(move.shipmentLineId);
      if (!line) throw new Error('order edit target vanished between preview and apply');
      return { shipmentLineId: move.shipmentLineId, qty: move.qty, expectedLineVersion: line.lineVersion };
    });
    const result = await this.planning.split(
      edit.shipmentId,
      {
        reason: ctx.reason,
        reasonCode: ctx.reasonCode ?? undefined,
        requestChannel: ctx.requestChannel ?? undefined,
        csCaseId: ctx.csCaseId ?? undefined,
        note: ctx.note ?? undefined,
        expectedManifestVersion: version.manifestVersion,
        moves,
        newBoxFillsFirst: edit.newBoxFillsFirst,
      },
      ctx.kernelKey,
      ctx.actor,
      tx,
    );
    const moved = sumBySku(
      edit.moves.flatMap((move) => {
        const line = byId.get(move.shipmentLineId);
        return line ? [{ skuId: line.skuId, qty: move.qty }] : [];
      }),
    );
    return {
      deltas: [
        {
          type: 'shipment_split',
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
}

function compareById(a: (string | number)[], b: (string | number)[]): number {
  return String(a[0]).localeCompare(String(b[0]));
}
