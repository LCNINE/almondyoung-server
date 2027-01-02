import { Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { NotFoundError } from '@app/shared';
import { Permission, PermissionCheckpoints } from '@app/authorization';
import { and, gt, inArray, sql } from 'drizzle-orm';
import { authzSubjectOf } from '../../platform/auth/system-actor';
import { DbTx, wmsSchema, wmsTables } from '../inventory/schema/inventory.schema';
import { ShipmentPlanningActor } from '../fulfillment/dto/shipment-planning.dto';
import { LineCompositionEditReader } from '../fulfillment/line-composition-edit/line-composition-edit.reader';
import { loadStockHoldScope } from '../fulfillment/stock-hold/stock-hold-scope';
import { SalesOrdersService } from '../sales-order/services/sales-orders.service';
import {
  SEND_EXTRA_NO_REMAINING,
  hasPurchasedRemaining,
  purchasedRemainingByLine,
} from '../sales-order/extra-send/send-extra-remaining';
import { OrderEditTargetReader } from './order-edit-target.reader';
import { LINE_COMPOSITION_NO_REMAINING } from './line-composition-cancelled-refusal';
import { lineCompositionBoxRefusal } from './line-composition-box-refusal';
import { CLOSED_ORDER_STATUSES } from './order-edit-status';
import {
  holdActionReadinessOf,
  orderActionReadinessOf,
  type HoldReadiness,
  type OrderAction,
  type ActionReadiness,
} from './order-action-readiness.policy';

const ACTION_PERMISSIONS = [
  'order.order.edit',
  'order.order.cancel',
  'fulfillment.shipment.override_recipient',
  'order.matching.write',
  'order.claim.write',
  'fulfillment.order.hold',
] as const satisfies readonly Permission[];

export type OrderActionReadinessResponse = {
  salesOrderId: string;
  checkedAt: string;
  actions: Record<OrderAction, ActionReadiness>;
  shipHold: Array<{ shipmentId: string } & ActionReadiness>;
};

type LiveBox = { id: string; status: string; supplierHandoffId: string | null };

function recipientBlockOf(boxes: LiveBox[]): string | undefined {
  if (boxes.length === 0) return 'RECIPIENT_NO_BOX';
  if (boxes.every((box) => box.supplierHandoffId !== null)) return 'RECIPIENT_HANDED_OFF';
  if (boxes.some((box) => box.supplierHandoffId === null && box.status !== 'draft')) {
    return 'RECIPIENT_BOX_NOT_DRAFT';
  }

  return undefined;
}

const LINE_COMPOSITION_REASON_PRIORITY: Record<string, number> = {
  ORDER_EDIT_BOX_NOT_DRAFT: 0,
  ORDER_EDIT_BOX_IN_WORK: 1,
  ORDER_EDIT_BOX_UNAVAILABLE: 2,
  ORDER_EDIT_BLOCKED: 3,
  ORDER_EDIT_BOX_DISPATCHED: 4,
};

/** 입력 전 시작 가능 여부만 읽는다. 적용 가능 여부는 기존 preview·명령 guard가 다시 판정한다. */
@Injectable()
export class OrderActionReadinessReader {
  constructor(
    @InjectTypedDb<typeof wmsSchema>()
    private readonly dbService: DbService<typeof wmsSchema>,
    private readonly targets: OrderEditTargetReader,
    private readonly salesOrders: SalesOrdersService,
    private readonly checkpoints: PermissionCheckpoints,
    private readonly compositions: LineCompositionEditReader,
  ) {}

  read(salesOrderId: string, actor: ShipmentPlanningActor): Promise<OrderActionReadinessResponse> {
    return this.dbService.run(async (tx) => {
      const base = await this.targets.actionReadinessBase(tx, salesOrderId);
      if (!base) throw new NotFoundError('Sales order not found');

      const permissions = new Set<string>();
      const subject = authzSubjectOf(actor);
      for (const key of ACTION_PERMISSIONS) {
        if (this.checkpoints.check('cs_readiness.action', subject, [key])) {
          permissions.add(key);
        }
      }

      const cancelable =
        base.hasLines &&
        !CLOSED_ORDER_STATUSES.includes(base.status) &&
        permissions.has('order.order.edit') &&
        permissions.has('order.order.cancel')
          ? await this.hasCancelableQuantity(tx, salesOrderId, base.cancelLineIds)
          : false;

      const liveBoxes = CLOSED_ORDER_STATUSES.includes(base.status)
        ? []
        : await this.targets.liveShipmentsOfOrder(tx, salesOrderId);
      const recipientReasonCode = recipientBlockOf(liveBoxes);

      const lineCompositionRefusal =
        base.hasLines &&
        !CLOSED_ORDER_STATUSES.includes(base.status) &&
        permissions.has('order.order.edit') &&
        permissions.has('order.matching.write')
          ? await this.lineCompositionRefusal(tx, base.lineIds)
          : undefined;

      const purchasedRemaining =
        !CLOSED_ORDER_STATUSES.includes(base.status) &&
        permissions.has('order.order.edit') &&
        permissions.has('order.claim.write')
          ? await purchasedRemainingByLine(tx, salesOrderId)
          : null;

      let sendExtraReasonCode: string | undefined;
      if (purchasedRemaining !== null && !hasPurchasedRemaining(purchasedRemaining)) {
        sendExtraReasonCode = SEND_EXTRA_NO_REMAINING.code;
      } else if (base.fulfillmentOrderCount > 1) {
        sendExtraReasonCode = 'SEND_EXTRA_MULTI_FO';
      } else if (!base.fulfillmentOrderId) {
        sendExtraReasonCode = 'SEND_EXTRA_NO_FULFILLMENT_ORDER';
      } else if (!base.fulfillmentWarehouseId) {
        sendExtraReasonCode = 'SEND_EXTRA_NOT_WAREHOUSE';
      }

      const shipHold: OrderActionReadinessResponse['shipHold'] = [];
      for (const box of liveBoxes) {
        const hold = permissions.has('fulfillment.order.hold')
          ? await this.holdReadiness(tx, box.id)
          : ({ kind: 'hold' } satisfies HoldReadiness);
        shipHold.push({ shipmentId: box.id, ...holdActionReadinessOf(hold, permissions) });
      }

      return {
        salesOrderId,
        checkedAt: new Date().toISOString(),
        actions: orderActionReadinessOf({
          orderStatus: base.status,
          hasLines: base.hasLines,
          cancelable,
          recipientReasonCode,
          lineCompositionReasonCode: lineCompositionRefusal?.code,
          lineCompositionReasonMessage: lineCompositionRefusal?.message,
          sendExtraReasonCode,
          permissions,
        }),
        shipHold,
      };
    });
  }

  private async hasCancelableQuantity(tx: DbTx, salesOrderId: string, lineIds: string[]): Promise<boolean> {
    if (lineIds.length === 0) return false;

    const quantities = await this.salesOrders.cancellableQuantities(salesOrderId, lineIds, tx);
    return [...quantities.values()].some((quantity) => quantity > 0);
  }

  /** 미리보기와 같은 상자·입점사 판정을 줄마다 보되, 하나라도 열리면 시작한다. */
  private async lineCompositionRefusal(
    tx: DbTx,
    lineIds: string[],
  ): Promise<{ code: string; message?: string } | undefined> {
    if (lineIds.length === 0) return LINE_COMPOSITION_NO_REMAINING;

    const boxesByLine = await this.compositions.boxesOfLines(tx, lineIds);
    const supplierLines = await this.compositions.linesInSupplierShipment(tx, lineIds);
    const workReasons = new Map<string, { code: string; message: string } | null>();
    let blockedReason: { code: string; message?: string } | undefined;
    const remember = (reason: { code: string; message?: string }) => {
      if (
        !blockedReason ||
        (LINE_COMPOSITION_REASON_PRIORITY[reason.code] ?? 1) <
          (LINE_COMPOSITION_REASON_PRIORITY[blockedReason.code] ?? 1)
      ) {
        blockedReason = reason;
      }
    };

    for (const lineId of lineIds) {
      const boxes = boxesByLine.get(lineId) ?? [];
      const boxRefusal = lineCompositionBoxRefusal(boxes);
      if (boxRefusal) {
        remember(boxRefusal);
        continue;
      }

      let workReason: { code: string; message: string } | null = null;
      for (const box of boxes) {
        if (!workReasons.has(box.shipmentId)) {
          workReasons.set(box.shipmentId, await this.targets.boxWorkRefusal(tx, box.shipmentId));
        }
        workReason = workReasons.get(box.shipmentId) ?? null;
        if (workReason) break;
      }
      if (workReason) {
        remember(workReason);
        continue;
      }

      if (supplierLines.has(lineId)) {
        remember({ code: 'ORDER_EDIT_BLOCKED' });
        continue;
      }

      return undefined;
    }

    return blockedReason;
  }

  private async holdReadiness(tx: DbTx, shipmentId: string): Promise<HoldReadiness> {
    const scope = await loadStockHoldScope(tx, shipmentId, { knownShipmentExists: true });
    if (scope.fulfillmentOrderIds.length === 0) return { kind: 'none' };

    const [held] = await tx
      .select({ id: wmsTables.fulfillmentOrders.id })
      .from(wmsTables.fulfillmentOrders)
      .where(
        and(
          inArray(wmsTables.fulfillmentOrders.id, scope.fulfillmentOrderIds),
          gt(wmsTables.fulfillmentOrders.shipHoldUntil, sql`now()`),
        ),
      )
      .limit(1);

    if (held) return { kind: 'release' };
    if (scope.blocked) return { kind: 'blocked', reasonCode: scope.blocked };

    return { kind: 'hold' };
  }
}
