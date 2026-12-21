import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { eq } from 'drizzle-orm';
import { NotFoundError } from '@app/shared';
import { FULFILLMENT_STREAM, SHIPMENT_STREAM } from '@packages/event-contracts/streams';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { seedOrder, seedWorld } from '../order-progress/__support__/order-progress.fixtures';
import { outboxPublisherFor } from '../outbox/__support__/outbox-publisher.factory';
import { FulfillmentCommandService } from '../services/fulfillment-command.service';
import { FulfillmentInvariantService } from '../services/fulfillment-invariant.service';
import { FulfillmentProgressService } from '../services/fulfillment-progress.service';
import { FulfillmentWorkflowGate } from '../services/fulfillment-workflow-gate.service';
import { ShipmentDeliveryTrackingService } from '../services/shipment-delivery-tracking.service';
import { ShipmentReservationService } from '../services/shipment-reservation.service';
import { inRollbackTx, makeDb, makeDbService } from '../services/__support__';
import { seedSupplierShare } from '../../sales-order/line-quantities/__support__/shipment-facts.fixtures';
import { SupplierDeliveryConfirmationManager } from './supplier-delivery-confirmation.manager';
import { SupplierDeliveryConfirmationReader } from './supplier-delivery-confirmation.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('SupplierDeliveryConfirmationManager', () => {
  jest.setTimeout(120_000);
  const { sql: client, db } = makeDb(DATABASE_URL as string);
  const dbService = makeDbService(db);

  afterAll(async () => client.end());

  function manager() {
    const gate = new FulfillmentWorkflowGate(new ConfigService({ FULFILLMENT_WORKFLOW_MODE: 'v2' }));
    const reservations = new ShipmentReservationService(
      dbService,
      {} as never,
      new FulfillmentProgressService(),
      new FulfillmentInvariantService(),
    );
    const tracking = new ShipmentDeliveryTrackingService(
      dbService,
      outboxPublisherFor(SHIPMENT_STREAM, dbService),
      outboxPublisherFor(FULFILLMENT_STREAM, dbService),
      gate,
      reservations,
    );
    return new SupplierDeliveryConfirmationManager(new FulfillmentCommandService(dbService), tracking, gate);
  }

  it('근거와 배송완료를 한 번 남기고, 같은 키·다른 키의 재요청에 원 확인을 돌려준다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx);
      const order = await seedOrder(tx);
      const box = await seedSupplierShare(tx, world, order, { stage: 'shipped' });
      const [shipment] = await tx
        .select({ manifestVersion: wmsTables.shipments.manifestVersion })
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, box.shipmentId));
      const [waybill] = await tx
        .insert(wmsTables.waybills)
        .values({
          shipmentId: box.shipmentId,
          source: 'manual',
          carrier: 'EPOST',
          status: 'used',
          trackingNo: `TEST-${randomUUID()}`,
          manifestVersion: shipment.manifestVersion,
          recipientHash: 'a'.repeat(64),
        })
        .returning({ id: wmsTables.waybills.id });
      const [attempt] = await tx
        .insert(wmsTables.dispatchAttempts)
        .values({
          shipmentId: box.shipmentId,
          attemptNo: 1,
          kind: 'supplier',
          status: 'dispatched',
          idempotencyKey: `supplier-confirm-test-${randomUUID()}`,
          waybillId: waybill.id,
          dispatchedAt: new Date(),
        })
        .returning({ id: wmsTables.dispatchAttempts.id });
      const service = manager();
      const records = new SupplierDeliveryConfirmationReader(dbService);
      const actorId = randomUUID();
      const key = `confirm-${randomUUID()}`;

      expect(await records.getRecord(box.shipmentId, tx)).toEqual({ confirmed: false });
      await expect(records.getRecord(randomUUID(), tx)).rejects.toThrow(NotFoundError);
      const [warehouseBox] = await tx
        .insert(wmsTables.shipments)
        .values({ warehouseId: world.warehouseId })
        .returning({ id: wmsTables.shipments.id });
      await expect(records.getRecord(warehouseBox.id, tx)).rejects.toThrow(NotFoundError);

      const first = await service.confirm(box.shipmentId, '공급처 배송완료 확인', key, actorId, tx);
      expect(first).toMatchObject({ result: 'confirmed', shipmentId: box.shipmentId, dispatchAttemptId: attempt.id });
      expect(await records.getRecord(box.shipmentId, tx)).toEqual({
        confirmed: true,
        actorId,
        confirmedAt: first.confirmedAt,
        evidenceSource: 'manual',
        evidence: '공급처 배송완료 확인',
      });
      expect(await service.confirm(box.shipmentId, '공급처 배송완료 확인', key, actorId, tx)).toEqual(first);
      const later = await service.confirm(box.shipmentId, '다시 확인', `confirm-${randomUUID()}`, actorId, tx);
      expect(later).toMatchObject({ result: 'already_confirmed', confirmationId: first.confirmationId });
      await expect(service.confirm(box.shipmentId, '다른 근거', key, actorId, tx)).rejects.toMatchObject({
        status: 409,
        response: {
          code: 'FULFILLMENT_IDEMPOTENCY_MISMATCH',
          message:
            '앞서 보낸 배송 확인 요청과 근거가 다릅니다. 상자 상세에서 확인 기록을 확인해 주세요. 아직 확인 전이면 새 요청으로 진행해 주세요.',
        },
      });

      const [current] = await tx
        .select({ status: wmsTables.shipments.status })
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, box.shipmentId));
      expect(current.status).toBe('delivered');
      expect(
        await tx
          .select()
          .from(wmsTables.supplierDeliveryConfirmations)
          .where(eq(wmsTables.supplierDeliveryConfirmations.shipmentId, box.shipmentId)),
      ).toHaveLength(1);
      expect(
        await tx
          .select()
          .from(wmsTables.shipmentTracking)
          .where(eq(wmsTables.shipmentTracking.dispatchAttemptId, attempt.id)),
      ).toHaveLength(1);
    });
  });
});
