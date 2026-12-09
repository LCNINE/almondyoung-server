import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { inArray, sql } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { ShipHoldDateDto, ShipHoldResultDto } from '../dto/stock-hold-command.dto';
import { ShipmentCommandReasonDto, ShipmentPlanningActor } from '../dto/shipment-planning.dto';
import { FulfillmentCommandService } from '../services/fulfillment-command.service';
import { FulfillmentWorkflowGate } from '../services/fulfillment-workflow-gate.service';
import { SHIP_HOLD_INDEFINITE_DATE, shipHoldUntilFromDate } from './ship-hold-date';
import { lockStockHoldScope } from './stock-hold-scope';

const ORDER = wmsTables.fulfillmentOrders;

/** 날짜는 KST 0시에 저절로 효력을 잃는다. 날짜 상한은 미확정이라 호출 경계에서 따로 결정한다. */
@Injectable()
export class ShipHoldManager {
  constructor(
    private readonly commands: FulfillmentCommandService,
    private readonly audit: AuditService,
    private readonly workflowGate: FulfillmentWorkflowGate,
  ) {}

  hold(
    shipmentId: string,
    dto: ShipHoldDateDto,
    idempotencyKey: string,
    actor: ShipmentPlanningActor,
    tx?: DbTx,
  ): Promise<ShipHoldResultDto> {
    this.workflowGate.assertV2MutationAllowed('shipment.ship_hold');
    if (!dto.reason?.trim()) throw new BadRequestException('사유를 입력해 주세요');
    const until = shipHoldUntilFromDate(dto.until ?? SHIP_HOLD_INDEFINITE_DATE);
    return this.commands.execute(
      {
        commandType: 'shipment.ship_hold',
        idempotencyKey,
        canonicalRequest: { shipmentId, actorId: actor.id, ...dto },
      },
      async (trx) => {
        const scope = await lockStockHoldScope(trx, shipmentId);
        const now = await this.databaseNow(trx);
        if (until <= now) throw new BadRequestException('해제 날짜는 내일 이후여야 합니다');
        const orders = await this.lockOrders(trx, scope.fulfillmentOrderIds);
        if (orders.some((order) => order.holdUntil !== null && order.holdUntil > now)) {
          throw new ConflictException({ code: 'SHIP_HOLD_ALREADY_ACTIVE' });
        }

        const at = new Date();
        const changed = await trx
          .update(ORDER)
          .set({ shipHoldUntil: until, shipHoldReason: dto.reason.trim(), shipHoldSetAt: at, updatedAt: at })
          .where(inArray(ORDER.id, scope.fulfillmentOrderIds))
          .returning({ id: ORDER.id });
        if (changed.length !== scope.fulfillmentOrderIds.length) {
          throw new ConflictException({ code: 'SHIP_HOLD_SCOPE_CHANGED' });
        }
        await this.audit.logUserActionRequired(
          'shipment.ship_hold',
          'fulfillment',
          `shipment.ship_hold ${shipmentId}`,
          { userId: actor.id },
          {
            shipmentId,
            fulfillmentOrderIds: scope.fulfillmentOrderIds,
            until: until.toISOString(),
            reason: dto.reason,
          },
          trx,
        );
        const response = { shipmentId, changedOrders: changed.length, holdUntil: until.toISOString() };
        return { response, resourceType: 'shipment', resourceId: shipmentId };
      },
      tx,
    );
  }

  cancel(
    shipmentId: string,
    dto: ShipmentCommandReasonDto,
    idempotencyKey: string,
    actor: ShipmentPlanningActor,
    tx?: DbTx,
  ): Promise<ShipHoldResultDto> {
    this.workflowGate.assertV2MutationAllowed('shipment.ship_hold_cancel');
    if (!dto.reason?.trim()) throw new BadRequestException('사유를 입력해 주세요');
    return this.commands.execute(
      {
        commandType: 'shipment.ship_hold_cancel',
        idempotencyKey,
        canonicalRequest: { shipmentId, actorId: actor.id, ...dto },
      },
      async (trx) => {
        const scope = await lockStockHoldScope(trx, shipmentId, { allowBlocked: true });
        if (scope.fulfillmentOrderIds.length === 0) throw new ConflictException({ code: 'SHIP_HOLD_NO_ORDER' });
        const orders = await this.lockOrders(trx, scope.fulfillmentOrderIds);
        if (orders.every((order) => order.holdUntil === null)) {
          throw new ConflictException({ code: 'SHIP_HOLD_NOT_SET' });
        }

        const at = new Date();
        const changed = await trx
          .update(ORDER)
          .set({ shipHoldUntil: null, shipHoldReason: null, shipHoldSetAt: null, updatedAt: at })
          .where(inArray(ORDER.id, scope.fulfillmentOrderIds))
          .returning({ id: ORDER.id });
        if (changed.length !== scope.fulfillmentOrderIds.length) {
          throw new ConflictException({ code: 'SHIP_HOLD_SCOPE_CHANGED' });
        }
        await this.audit.logUserActionRequired(
          'shipment.ship_hold_cancel',
          'fulfillment',
          `shipment.ship_hold_cancel ${shipmentId}`,
          { userId: actor.id },
          { shipmentId, fulfillmentOrderIds: scope.fulfillmentOrderIds, reason: dto.reason },
          trx,
        );
        const response = { shipmentId, changedOrders: changed.length, holdUntil: null };
        return { response, resourceType: 'shipment', resourceId: shipmentId };
      },
      tx,
    );
  }

  private async lockOrders(trx: DbTx, orderIds: readonly string[]) {
    return trx
      .select({ id: ORDER.id, holdUntil: ORDER.shipHoldUntil })
      .from(ORDER)
      .where(inArray(ORDER.id, [...orderIds]))
      .orderBy(ORDER.id)
      .for('update');
  }

  private async databaseNow(trx: DbTx): Promise<Date> {
    const [row] = (await trx.execute(sql`SELECT now() AS now`)) as unknown as [{ now: string | Date }];
    const now = row.now instanceof Date ? row.now : new Date(row.now);
    if (Number.isNaN(now.getTime())) throw new Error('Database clock returned an invalid timestamp');
    return now;
  }
}
