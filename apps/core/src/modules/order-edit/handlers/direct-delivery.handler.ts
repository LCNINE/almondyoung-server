import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { Permission } from '@app/authorization';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { ShipmentPlanningService } from '../../fulfillment/services/shipment-planning.service';
import { OneOrderDirectManager } from '../../fulfillment/supplier-shipment/one-order-direct/one-order-direct.manager';
import {
  loadDirectDeliveryFacts,
  takeoverBlockers,
} from '../../fulfillment/supplier-shipment/one-order-direct/one-order-direct.reader';
import { OrderEditTargetReader, ShipmentLineView } from '../order-edit-target.reader';
import type {
  ApplyContext,
  HandlerApplied,
  HandlerPreview,
  OrderEditEffect,
  OrderEditHandler,
  OrderEditInputOf,
  OrderEditRefusal,
  ShipmentMoveInput,
} from '../order-edit.types';
import { directBlockerRefusal } from './direct-delivery-refusal';
import { moveRefusal, sumBySku } from './shipment-moves';

type DirectEdit = OrderEditInputOf<'direct_delivery'>;

/** `moves` 가 상자의 모든 줄을 전량 덮으면 상자째다 — `moves` 가 없는 것과 같다 */
function coversWholeBox(lines: ShipmentLineView[], moves: ShipmentMoveInput[] | undefined): boolean {
  if (!moves || moves.length === 0) return true;
  const qtyByLine = new Map(moves.map((move) => [move.shipmentLineId, move.qty]));
  return lines.every((line) => qtyByLine.get(line.id) === line.qty);
}

/** 편집 «직배로 넘기기» — 상자째 또는 고른 줄만 공급처가 고객에게 바로 보내게 한다(나누기 → 넘기기, 한 트랜잭션) */
@Injectable()
export class DirectDeliveryEditHandler implements OrderEditHandler<'direct_delivery'> {
  readonly kind = 'direct_delivery';
  readonly permission: Permission = 'fulfillment.order.write';

  constructor(
    private readonly planning: ShipmentPlanningService,
    private readonly direct: OneOrderDirectManager,
    private readonly targets: OrderEditTargetReader,
  ) {}

  async preview(tx: DbTx, salesOrderId: string, edit: DirectEdit): Promise<HandlerPreview> {
    if (!(await this.targets.shipmentInOrder(tx, salesOrderId, edit.shipmentId))) {
      return { refusal: { code: 'ORDER_EDIT_TARGET_NOT_IN_ORDER', message: '이 주문의 상자가 아닙니다' } };
    }
    const [supplier] = await tx
      .select({ id: wmsTables.suppliers.id, name: wmsTables.suppliers.name })
      .from(wmsTables.suppliers)
      .where(eq(wmsTables.suppliers.id, edit.supplierId))
      .limit(1);
    if (!supplier) {
      return { refusal: { code: 'ORDER_EDIT_BLOCKED', message: '없는 공급처입니다' } };
    }
    const facts = await loadDirectDeliveryFacts(tx, edit.shipmentId);
    const blocked = directBlockerRefusal(takeoverBlockers(facts));
    if (blocked) return { refusal: blocked };

    const lines = await this.targets.linesOfShipment(tx, edit.shipmentId);
    const whole = coversWholeBox(lines, edit.moves);
    const moves = whole ? [] : (edit.moves ?? []);
    if (!whole) {
      const refusal = moveRefusal(lines, salesOrderId, moves, { supplierBox: false });
      if (refusal) return { refusal };
    } else if (edit.moves && edit.moves.length > 0 && lines.some((line) => line.salesOrderId !== salesOrderId)) {
      return foreignLine();
    }

    const byId = new Map(lines.map((line) => [line.id, line]));
    const picked = whole
      ? lines.map((line) => ({ line, qty: line.qty }))
      : moves.flatMap((move) => {
          const line = byId.get(move.shipmentLineId);
          return line ? [{ line, qty: move.qty }] : [];
        });
    const movedBySku = sumBySku(picked.map(({ line, qty }) => ({ skuId: line.skuId, qty })));
    const movedByLine = new Map(picked.map(({ line, qty }) => [line.id, qty]));
    const stays = whole
      ? []
      : sumBySku(lines.map((line) => ({ skuId: line.skuId, qty: line.qty - (movedByLine.get(line.id) ?? 0) })));
    const codes = await this.targets.skuCodes(
      tx,
      [...movedBySku, ...stays].map((row) => row.skuId),
    );
    const code = (skuId: string) => codes.get(skuId) ?? skuId;
    const effects: OrderEditEffect[] = [
      ...movedBySku.map((row) => ({
        text: `${supplier.name} 이 보냅니다: ${code(row.skuId)} ${row.qty}개`,
        tone: 'neutral' as const,
      })),
      ...stays.map((row) => ({ text: `창고에 남는 것: ${code(row.skuId)} ${row.qty}개`, tone: 'neutral' as const })),
    ];
    // 줄 일부만 넘기면 그 줄의 잡은 재고 중 넘기는 수량만큼이 풀린다
    const released = picked.reduce((sum, { line, qty }) => sum + Math.min(line.reservedQty, qty), 0);
    if (released > 0) {
      effects.push({ text: `창고 예약 ${released}개를 다른 주문에 돌립니다`, tone: 'loss' });
    }
    if (edit.carrier && edit.trackingNo) {
      effects.push({ text: `송장 ${edit.carrier} ${edit.trackingNo} 로 바로 발송합니다`, tone: 'neutral' });
    }
    const [version] = await this.targets.shipmentVersions(tx, [edit.shipmentId]);
    return {
      refusal: null,
      fingerprint: {
        shipmentId: edit.shipmentId,
        manifestVersion: version.manifestVersion,
        reservationVersion: version.reservationVersion,
        lineVersions: whole ? [] : picked.map(({ line }) => [line.id, line.lineVersion]).sort(compareById),
        supplierId: edit.supplierId,
      },
      effects,
    };
  }

  async apply(tx: DbTx, ctx: ApplyContext, edit: DirectEdit): Promise<HandlerApplied> {
    const seen = await this.preview(tx, ctx.salesOrderId, edit);
    if (seen.refusal) throw new Error('order edit target vanished between preview and apply');
    const lines = await this.targets.linesOfShipment(tx, edit.shipmentId);
    const whole = coversWholeBox(lines, edit.moves);
    const byId = new Map<string, ShipmentLineView>(lines.map((line) => [line.id, line]));
    const actor = ctx.actor;

    let targetShipmentId = edit.shipmentId;
    let splitOperationId: string | null = null;
    let movedSource = lines.map((line) => ({ skuId: line.skuId, qty: line.qty }));
    const [sourceVersion] = await this.targets.shipmentVersions(tx, [edit.shipmentId]);
    let manifestVersion = sourceVersion.manifestVersion;
    if (!whole) {
      const moves = (edit.moves ?? []).map((move) => {
        const line = byId.get(move.shipmentLineId);
        if (!line) throw new Error('order edit target vanished between preview and apply');
        return { shipmentLineId: move.shipmentLineId, qty: move.qty, expectedLineVersion: line.lineVersion };
      });
      // 직배 사유 코드는 나누기 사유 목록에 없다 — 코드 없이 사유 문장만 싣는다
      const split = await this.planning.split(
        edit.shipmentId,
        {
          reason: `직배로 돌리기 — ${ctx.reason}`,
          note: ctx.note ?? undefined,
          expectedManifestVersion: manifestVersion,
          moves,
        },
        `${ctx.kernelKey}:split`,
        actor,
        tx,
      );
      targetShipmentId = split.target.shipmentId;
      manifestVersion = split.target.manifestVersion;
      splitOperationId = split.operationId;
      movedSource = (edit.moves ?? []).flatMap((move) => {
        const line = byId.get(move.shipmentLineId);
        return line ? [{ skuId: line.skuId, qty: move.qty }] : [];
      });
    }
    const took = await this.direct.takeover(
      targetShipmentId,
      {
        supplierId: edit.supplierId,
        expectedManifestVersion: manifestVersion,
        carrier: edit.carrier,
        trackingNo: edit.trackingNo,
        reason: ctx.reason,
        reasonCode: ctx.reasonCode ?? undefined,
        requestChannel: ctx.requestChannel ?? undefined,
        csCaseId: ctx.csCaseId ?? undefined,
        note: ctx.note ?? undefined,
      },
      `${ctx.kernelKey}:takeover`,
      actor,
      tx,
    );
    return {
      deltas: [
        {
          type: 'direct_delivery',
          sourceShipmentId: edit.shipmentId,
          supplierShipmentId: took.shipmentId,
          supplierId: edit.supplierId,
          splitOperationId,
          takeoverOperationId: took.operationId,
          moved: sumBySku(movedSource),
          dispatched: took.dispatched,
        },
      ],
      effects: seen.effects,
      links: [
        ...(splitOperationId
          ? [{ targetType: 'shipment_operation', targetId: splitOperationId, relationName: 'applied_by' }]
          : []),
        { targetType: 'shipment_operation', targetId: took.operationId, relationName: 'applied_by' },
      ],
      relatedOrders: [],
      amendmentId: null,
    };
  }
}

function foreignLine(): { refusal: OrderEditRefusal } {
  return { refusal: { code: 'ORDER_EDIT_TARGET_NOT_IN_ORDER', message: '이 주문의 상자 줄이 아닙니다' } };
}

function compareById(a: (string | number)[], b: (string | number)[]): number {
  return String(a[0]).localeCompare(String(b[0]));
}
