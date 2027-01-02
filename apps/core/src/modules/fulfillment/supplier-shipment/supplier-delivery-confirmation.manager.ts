import { Injectable } from '@nestjs/common';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { and, desc, eq, ne } from 'drizzle-orm';
import { wmsTables, type DbTx } from '../../inventory/schema/inventory.schema';
import { FulfillmentCommandService } from '../services/fulfillment-command.service';
import { FulfillmentWorkflowGate } from '../services/fulfillment-workflow-gate.service';
import { lockShipmentConnectedComponentGraph } from '../services/shipment-reservation.service';
import { ShipmentDeliveryTrackingService } from '../services/shipment-delivery-tracking.service';

export type SupplierDeliveryConfirmationResult = {
  shipmentId: string;
  dispatchAttemptId: string;
  confirmationId: string;
  confirmedAt: string;
  evidenceSource: 'manual';
  result: 'confirmed' | 'already_confirmed';
};

@Injectable()
export class SupplierDeliveryConfirmationManager {
  constructor(
    private readonly commands: FulfillmentCommandService,
    private readonly tracking: ShipmentDeliveryTrackingService,
    private readonly workflowGate: FulfillmentWorkflowGate,
  ) {}

  async confirm(
    shipmentId: string,
    evidence: string,
    idempotencyKey: string,
    actorId: string,
    tx?: DbTx,
  ): Promise<SupplierDeliveryConfirmationResult> {
    this.workflowGate.assertV2MutationAllowed('shipment.supplier.delivery_confirm');
    const trimmed = evidence.trim();
    if (!trimmed || trimmed.length > 1000) {
      throw new BadRequestError('배송 확인 근거를 1~1000자로 적어 주세요.');
    }

    return this.commands.execute<SupplierDeliveryConfirmationResult>(
      {
        commandType: 'shipment.supplier.delivery_confirm',
        idempotencyKey,
        canonicalRequest: { shipmentId, evidence: trimmed, actorId },
        idempotencyMismatchMessage:
          '앞서 보낸 배송 확인 요청과 근거가 다릅니다. 상자 상세에서 확인 기록을 확인해 주세요. 아직 확인 전이면 새 요청으로 진행해 주세요.',
      },
      async (trx) => {
        const lines = await trx
          .select({ fulfillmentOrderItemId: wmsTables.shipmentLines.fulfillmentOrderItemId })
          .from(wmsTables.shipmentLines)
          .where(eq(wmsTables.shipmentLines.shipmentId, shipmentId));
        if (lines.length === 0) throw new NotFoundError('상자를 찾을 수 없습니다.');
        await lockShipmentConnectedComponentGraph(
          trx,
          lines.map((line) => line.fulfillmentOrderItemId),
        );
        const [shipment] = await trx
          .select()
          .from(wmsTables.shipments)
          .where(eq(wmsTables.shipments.id, shipmentId))
          .for('update');
        if (!shipment) throw new NotFoundError('상자를 찾을 수 없습니다.');
        if (!shipment.supplierId || shipment.warehouseId) {
          throw new ConflictError('공급처 배송 상자만 확인할 수 있습니다.');
        }

        const [attempt] = await trx
          .select()
          .from(wmsTables.dispatchAttempts)
          .where(
            and(
              eq(wmsTables.dispatchAttempts.shipmentId, shipmentId),
              ne(wmsTables.dispatchAttempts.status, 'recalled'),
            ),
          )
          .orderBy(desc(wmsTables.dispatchAttempts.attemptNo))
          .limit(1)
          .for('update');
        if (!attempt || attempt.kind !== 'supplier' || attempt.status !== 'dispatched') {
          throw new ConflictError('발송된 공급처 상자만 배송 확인할 수 있습니다.');
        }

        const [existing] = await trx
          .select()
          .from(wmsTables.supplierDeliveryConfirmations)
          .where(eq(wmsTables.supplierDeliveryConfirmations.dispatchAttemptId, attempt.id));
        if (shipment.status === 'delivered') {
          if (!existing) throw new ConflictError('이미 배송완료된 상자입니다.');
          return {
            resourceType: 'shipment',
            resourceId: shipmentId,
            attemptId: attempt.id,
            response: {
              shipmentId,
              dispatchAttemptId: attempt.id,
              confirmationId: existing.id,
              confirmedAt: existing.confirmedAt.toISOString(),
              evidenceSource: 'manual' as const,
              result: 'already_confirmed' as const,
            },
          };
        }
        if (!['shipped', 'in_transit'].includes(shipment.status) || existing) {
          throw new ConflictError('진행 중인 공급처 상자만 배송 확인할 수 있습니다.');
        }

        const [waybill] = attempt.waybillId
          ? await trx
              .select({ status: wmsTables.waybills.status, trackingNo: wmsTables.waybills.trackingNo })
              .from(wmsTables.waybills)
              .where(eq(wmsTables.waybills.id, attempt.waybillId))
          : [];
        if (!waybill || waybill.status !== 'used' || !waybill.trackingNo) {
          throw new ConflictError('사용한 송장이 있는 공급처 상자만 배송 확인할 수 있습니다.');
        }

        const now = new Date();
        const [confirmation] = await trx
          .insert(wmsTables.supplierDeliveryConfirmations)
          .values({ shipmentId, dispatchAttemptId: attempt.id, actorId, evidence: trimmed, confirmedAt: now })
          .returning({ id: wmsTables.supplierDeliveryConfirmations.id });
        await this.tracking.recordSupplierConfirmation(attempt, confirmation.id, now, trx);
        return {
          resourceType: 'shipment',
          resourceId: shipmentId,
          attemptId: attempt.id,
          response: {
            shipmentId,
            dispatchAttemptId: attempt.id,
            confirmationId: confirmation.id,
            confirmedAt: now.toISOString(),
            evidenceSource: 'manual' as const,
            result: 'confirmed' as const,
          },
        };
      },
      tx,
    );
  }
}
