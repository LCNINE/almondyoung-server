import { Injectable } from '@nestjs/common';
import type { Permission } from '@app/authorization';
import { DbTx } from '../../inventory/schema/inventory.schema';
import { OneOrderDirectManager } from '../../fulfillment/supplier-shipment/one-order-direct/one-order-direct.manager';
import {
  dispatchBlockers,
  loadDirectDeliveryFacts,
  returnBlockers,
} from '../../fulfillment/supplier-shipment/one-order-direct/one-order-direct.reader';
import { normalizeTrackingNo } from '../../fulfillment/supplier-shipment/supplier-dispatch';
import type { OperatorEditDelta } from '../../sales-order/amendments/operator-edit-delta';
import { OrderEditTargetReader } from '../order-edit-target.reader';
import type {
  ApplyContext,
  HandlerApplied,
  HandlerPreview,
  OrderEditEffect,
  OrderEditInputOf,
  TransactionOrderEditHandler,
} from '../order-edit.types';
import { directBlockerRefusal } from './direct-delivery-refusal';

/** 적용이 쓰는 것 — 미리보기가 읽은 상자 버전·함께 담긴 다른 주문 id·효과 문구 */
interface FollowupPlan {
  manifestVersion: number;
  otherOrderIds: string[];
  effects: OrderEditEffect[];
}

const NOT_IN_ORDER = {
  refusal: { code: 'ORDER_EDIT_TARGET_NOT_IN_ORDER', message: '이 주문의 상자가 아닙니다' },
} as const satisfies HandlerPreview;

/** 같은 상자에 줄이 담긴 다른 주문 — 커널이 상자를 바꾸기 전에 읽는다. 기록은 주문마다 한 행(설계 §5.4) */
async function otherOrdersOf(
  targets: OrderEditTargetReader,
  tx: DbTx,
  salesOrderId: string,
  shipmentId: string,
): Promise<string[]> {
  return (await targets.ordersOfShipments(tx, [shipmentId])).filter((id) => id !== salesOrderId);
}

function withOthersEffect(effects: OrderEditEffect[], others: string[]): OrderEditEffect[] {
  return others.length === 0
    ? effects
    : [...effects, { text: `함께 담긴 다른 주문 ${others.length}건에도 적용됩니다`, tone: 'loss' }];
}

/** 편집 «직배 송장 넣기» — 공급처 상자에 송장을 넣어 발송한 것으로 한다. 송장 번호는 커널과 같은 기준으로 정리해 보인다 */
@Injectable()
export class DirectDeliveryDispatchEditHandler implements TransactionOrderEditHandler<
  'direct_delivery_dispatch',
  FollowupPlan
> {
  readonly mode = 'transaction' as const;
  readonly kind = 'direct_delivery_dispatch';
  readonly permission: Permission = 'fulfillment.order.write';

  constructor(
    private readonly direct: OneOrderDirectManager,
    private readonly targets: OrderEditTargetReader,
  ) {}

  async preview(
    tx: DbTx,
    salesOrderId: string,
    edit: OrderEditInputOf<'direct_delivery_dispatch'>,
  ): Promise<HandlerPreview<FollowupPlan>> {
    if (!(await this.targets.shipmentInOrder(tx, salesOrderId, edit.shipmentId))) return NOT_IN_ORDER;
    const facts = await loadDirectDeliveryFacts(tx, edit.shipmentId);
    const blocked = directBlockerRefusal(dispatchBlockers(facts), 'dispatch', {
      supplierBox: facts.box.supplierId !== null,
    });
    if (blocked) return { refusal: blocked };
    const [version] = await this.targets.shipmentVersions(tx, [edit.shipmentId]);
    const others = await otherOrdersOf(this.targets, tx, salesOrderId, edit.shipmentId);
    const effects = withOthersEffect(
      [{ text: `송장 ${edit.carrier} ${normalizeTrackingNo(edit.trackingNo)} 로 발송합니다`, tone: 'neutral' }],
      others,
    );
    return {
      refusal: null,
      permissions: [],
      fingerprint: { shipmentId: edit.shipmentId, manifestVersion: version.manifestVersion },
      effects,
      plan: { manifestVersion: version.manifestVersion, otherOrderIds: others, effects },
    };
  }

  async apply(
    tx: DbTx,
    ctx: ApplyContext,
    edit: OrderEditInputOf<'direct_delivery_dispatch'>,
    plan: FollowupPlan,
  ): Promise<HandlerApplied> {
    // 커널 DTO 에는 사유 칸이 없다 — 사유·메모는 관문 기록에만 남는다
    const sent = await this.direct.dispatch(
      edit.shipmentId,
      { carrier: edit.carrier, trackingNo: edit.trackingNo, expectedManifestVersion: plan.manifestVersion },
      ctx.kernelKey,
      ctx.actor,
      tx,
    );
    const deltas: OperatorEditDelta[] = [
      {
        type: 'direct_delivery_dispatch',
        shipmentId: sent.shipmentId,
        waybillId: sent.waybillId,
        carrier: edit.carrier,
        trackingNo: normalizeTrackingNo(edit.trackingNo),
      },
    ];
    const links = [{ targetType: 'waybill', targetId: sent.waybillId, relationName: 'applied_by' }];
    return {
      deltas,
      effects: plan.effects,
      links,
      relatedOrders: plan.otherOrderIds.map((id) => ({ salesOrderId: id, deltas, links })),
      amendmentId: null,
    };
  }
}

/** 편집 «창고로 되돌리기» — 공급처 상자를 창고 출고 상자로 되돌리고 재고를 다시 배정한다 */
@Injectable()
export class DirectDeliveryReturnEditHandler implements TransactionOrderEditHandler<
  'direct_delivery_return',
  FollowupPlan
> {
  readonly mode = 'transaction' as const;
  readonly kind = 'direct_delivery_return';
  readonly permission: Permission = 'fulfillment.order.write';

  constructor(
    private readonly direct: OneOrderDirectManager,
    private readonly targets: OrderEditTargetReader,
  ) {}

  async preview(
    tx: DbTx,
    salesOrderId: string,
    edit: OrderEditInputOf<'direct_delivery_return'>,
  ): Promise<HandlerPreview<FollowupPlan>> {
    if (!(await this.targets.shipmentInOrder(tx, salesOrderId, edit.shipmentId))) return NOT_IN_ORDER;
    const facts = await loadDirectDeliveryFacts(tx, edit.shipmentId);
    const blocked = directBlockerRefusal(returnBlockers(facts), 'return', {
      supplierBox: facts.box.supplierId !== null,
    });
    if (blocked) return { refusal: blocked };
    const [version] = await this.targets.shipmentVersions(tx, [edit.shipmentId]);
    const effects: OrderEditEffect[] = [{ text: '창고 출고로 되돌립니다 — 재고를 다시 배정합니다', tone: 'neutral' }];
    if (facts.box.supplierHandoffId !== null) {
      effects.push({ text: '입점사에 이미 넘긴 상자입니다. 입점사에 취소를 알리세요', tone: 'loss' });
    }
    const others = await otherOrdersOf(this.targets, tx, salesOrderId, edit.shipmentId);
    const shown = withOthersEffect(effects, others);
    return {
      refusal: null,
      permissions: [],
      effects: shown,
      fingerprint: {
        shipmentId: edit.shipmentId,
        manifestVersion: version.manifestVersion,
        reservationVersion: version.reservationVersion,
      },
      plan: { manifestVersion: version.manifestVersion, otherOrderIds: others, effects: shown },
    };
  }

  async apply(
    tx: DbTx,
    ctx: ApplyContext,
    edit: OrderEditInputOf<'direct_delivery_return'>,
    plan: FollowupPlan,
  ): Promise<HandlerApplied> {
    const returned = await this.direct.returnToWarehouse(
      edit.shipmentId,
      {
        expectedManifestVersion: plan.manifestVersion,
        reason: ctx.reason,
        reasonCode: ctx.reasonCode ?? undefined,
        requestChannel: ctx.requestChannel ?? undefined,
        csCaseId: ctx.csCaseId ?? undefined,
        note: ctx.note ?? undefined,
      },
      ctx.kernelKey,
      ctx.actor,
      tx,
    );
    const deltas: OperatorEditDelta[] = [
      {
        type: 'direct_delivery_return',
        previousShipmentId: returned.previousShipmentId,
        shipmentId: returned.shipmentId,
        operationId: returned.operationId,
        wasHandedOff: returned.wasHandedOff,
      },
    ];
    const links = [{ targetType: 'shipment_operation', targetId: returned.operationId, relationName: 'applied_by' }];
    return {
      deltas,
      effects: plan.effects,
      links,
      relatedOrders: plan.otherOrderIds.map((id) => ({ salesOrderId: id, deltas, links })),
      amendmentId: null,
    };
  }
}
