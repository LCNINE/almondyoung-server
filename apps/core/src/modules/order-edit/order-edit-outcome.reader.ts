import { ForbiddenException, Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { PermissionCheckpoints } from '@app/authorization';
import { and, eq } from 'drizzle-orm';
import { OutboundTenant } from '@app/tenancy';
import { authzSubjectOf } from '../../platform/auth/system-actor';
import { ShipmentPlanningActor } from '../fulfillment/dto/shipment-planning.dto';
import { AuditService } from '../inventory/shared/services/audit.service';
import { DbTx, wmsSchema, wmsTables } from '../inventory/schema/inventory.schema';
import { OrderEditOutcomeResponseDto } from './dto/order-edit.dto';
import { ORDER_EDIT_HANDLERS, OrderEditHandler, OrderEditKind } from './order-edit.types';

export interface OrderEditOutcomeInput {
  salesOrderId: string;
  kind: OrderEditKind;
  idempotencyKey: string;
}

/** 주문 편집 결과의 최소 증거만 반환한다. 명령 행 없음은 미실행의 증거가 아니다. */
@Injectable()
export class OrderEditOutcomeReader {
  private readonly handlers: ReadonlyMap<OrderEditKind, OrderEditHandler>;

  constructor(
    @InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>,
    private readonly tenant: OutboundTenant,
    private readonly checkpoints: PermissionCheckpoints,
    private readonly audit: AuditService,
    @Inject(ORDER_EDIT_HANDLERS) handlers: OrderEditHandler[],
  ) {
    this.handlers = new Map(handlers.map((handler) => [handler.kind, handler]));
  }

  async read(
    input: OrderEditOutcomeInput,
    actor: ShipmentPlanningActor,
    tx?: DbTx,
  ): Promise<OrderEditOutcomeResponseDto> {
    const tenantId = this.tenant.tenantId();
    if (!tenantId || this.dbService.currentDatabaseKey() !== tenantId) {
      throw new ForbiddenException('Tenant database is required');
    }

    const handler = this.handlers.get(input.kind);
    if (!handler) throw new ForbiddenException('Order edit kind is not available');
    if (!this.checkpoints.check('order_edit.outcome', authzSubjectOf(actor), [handler.permission])) {
      throw new ForbiddenException('Order edit kind permission required');
    }

    return this.dbService.run(async (trx) => {
      const commandTable = wmsTables.fulfillmentCommandRequests;
      const [command] = await trx
        .select({
          status: commandTable.status,
          resourceType: commandTable.resourceType,
          resourceId: commandTable.resourceId,
          responseSnapshot: commandTable.responseSnapshot,
        })
        .from(commandTable)
        .where(
          and(
            eq(commandTable.commandType, 'order_edit.apply'),
            eq(commandTable.idempotencyKey, input.idempotencyKey.trim()),
          ),
        )
        .limit(1);

      let result: OrderEditOutcomeResponseDto = { state: 'unknown', amendmentId: null };

      if (command?.status === 'completed' && command.resourceType === 'sales_order_amendment' && command.resourceId) {
        const amendmentTable = wmsTables.salesOrderAmendments;
        const [amendment] = await trx
          .select({ id: amendmentTable.id, status: amendmentTable.status })
          .from(amendmentTable)
          .where(
            and(
              eq(amendmentTable.id, command.resourceId),
              eq(amendmentTable.salesOrderId, input.salesOrderId),
              eq(amendmentTable.createdBy, actor.id),
            ),
          )
          .limit(1);

        const response = command.responseSnapshot as Record<string, unknown> | null;
        const matches =
          response !== null &&
          typeof response === 'object' &&
          !Array.isArray(response) &&
          response.kind === input.kind &&
          response.amendmentId === amendment?.id;

        if (matches && amendment?.status === 'applied') {
          result = { state: 'applied', amendmentId: amendment.id };
        } else if (matches && amendment?.status === 'settling') {
          result = { state: 'pending', amendmentId: amendment.id };
        }
      }

      try {
        await this.audit.logUserActionRequired(
          'order_edit.outcome_read',
          'order_edit',
          'order_edit.outcome_read',
          { userId: actor.id },
          { salesOrderId: input.salesOrderId, kind: input.kind, state: result.state },
          trx,
        );
      } catch (_) {
        throw new ServiceUnavailableException('Order edit outcome audit unavailable');
      }

      return result;
    }, tx);
  }
}
