import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { NotFoundError } from '@app/shared';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { ShipmentWaybillReader } from './shipment-waybill.reader';
import { inRollbackTx, makeDb, seedPickableShipment } from '../services/__support__';
import { ambientDbService } from '../services/__support__/simple-outbound-wiring';
import { assembleLabels } from '../waybill/__support__/label-fixtures';

const DATABASE_URL = process.env.DATABASE_URL ?? '';
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('송장번호로 발송취소·송장삭제 대상 찾기', () => {
  const { sql, db } = makeDb(DATABASE_URL);
  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });
  const readerFor = (tx: DbTx) => {
    const dbService = ambientDbService(tx);
    return new ShipmentWaybillReader(dbService, assembleLabels(dbService).states);
  };
  const seedAttempt = (tx: DbTx, shipmentId: string, attemptNo: number, status: 'dispatched' | 'recalled') =>
    tx
      .insert(wmsTables.dispatchAttempts)
      .values({
        shipmentId,
        attemptNo,
        idempotencyKey: `it-${randomUUID()}`,
        kind: 'supplier',
        status,
        dispatchedAt: new Date('2026-12-01T00:00:00Z'),
        recalledAt: status === 'recalled' ? new Date('2026-12-02T00:00:00Z') : null,
      })
      .returning({ id: wmsTables.dispatchAttempts.id });

  it('등록된 송장이면 상자·송장·계획 버전과 가린 수령자를 준다', async () => {
    await inRollbackTx(db, async (tx) => {
      const box = await seedPickableShipment(tx, 1);
      const [shipment] = await tx.select().from(wmsTables.shipments).where(eq(wmsTables.shipments.id, box.shipmentId));
      const expected = await readerFor(tx).byTrackingNo(box.trackingNo, box.warehouseId);

      const target = await readerFor(tx).stationTargetOf(` ${box.trackingNo} `, box.warehouseId);

      expect(target).toEqual({
        trackingNo: box.trackingNo,
        shipmentId: box.shipmentId,
        shipmentStatus: shipment.status,
        waybillId: box.waybillId,
        manifestVersion: shipment.manifestVersion,
        dispatchAttemptId: null,
        recipientMasked: expected.recipientMasked,
      });
    });
  });

  it('발송된 상자면 마지막 dispatched 발송 시도 id 를 준다', async () => {
    await inRollbackTx(db, async (tx) => {
      const box = await seedPickableShipment(tx, 1);
      await seedAttempt(tx, box.shipmentId, 1, 'dispatched');
      const [second] = await seedAttempt(tx, box.shipmentId, 2, 'dispatched');
      await seedAttempt(tx, box.shipmentId, 3, 'recalled');
      await tx.update(wmsTables.waybills).set({ status: 'used' }).where(eq(wmsTables.waybills.id, box.waybillId));

      const target = await readerFor(tx).stationTargetOf(box.trackingNo, box.warehouseId);

      expect(target.dispatchAttemptId).toBe(second.id);
    });
  });

  it('다른 창고 송장은 LOCATION_OUTBOUND_WAREHOUSE_MISMATCH, 무효 송장·없는 번호는 NotFound', async () => {
    await inRollbackTx(db, async (tx) => {
      const box = await seedPickableShipment(tx, 1);
      const reader = readerFor(tx);

      await expect(reader.stationTargetOf(box.trackingNo, randomUUID())).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'LOCATION_OUTBOUND_WAREHOUSE_MISMATCH' }),
      });
      await expect(reader.stationTargetOf(`NOPE-${randomUUID()}`, box.warehouseId)).rejects.toBeInstanceOf(
        NotFoundError,
      );

      await tx.update(wmsTables.waybills).set({ status: 'voided' }).where(eq(wmsTables.waybills.id, box.waybillId));

      await expect(reader.stationTargetOf(box.trackingNo, box.warehouseId)).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  it('송장삭제 대상이 이미 발송됐으면 STATION_WAYBILL_ALREADY_DISPATCHED, 아니면 대상을 준다', async () => {
    await inRollbackTx(db, async (tx) => {
      const box = await seedPickableShipment(tx, 1);
      const reader = readerFor(tx);

      await expect(reader.stationVoidTargetOf(box.trackingNo, box.warehouseId)).resolves.toMatchObject({
        waybillId: box.waybillId,
      });

      await seedAttempt(tx, box.shipmentId, 1, 'dispatched');

      await expect(reader.stationVoidTargetOf(box.trackingNo, box.warehouseId)).rejects.toMatchObject({
        status: 409,
        response: {
          code: 'STATION_WAYBILL_ALREADY_DISPATCHED',
          error: 'STATION_WAYBILL_ALREADY_DISPATCHED',
          message: '이미 발송된 송장이에요. 발송취소를 쓰세요',
        },
      });
    });
  });

  it('발송취소 대상에 dispatched 발송 시도가 없으면 STATION_WAYBILL_NOT_DISPATCHED', async () => {
    await inRollbackTx(db, async (tx) => {
      const box = await seedPickableShipment(tx, 1);
      const reader = readerFor(tx);

      await expect(reader.stationRecallTargetOf(box.trackingNo, box.warehouseId)).rejects.toMatchObject({
        status: 409,
        response: {
          code: 'STATION_WAYBILL_NOT_DISPATCHED',
          error: 'STATION_WAYBILL_NOT_DISPATCHED',
          message: '발송되지 않은 송장이에요',
        },
      });

      const [attempt] = await seedAttempt(tx, box.shipmentId, 1, 'dispatched');

      await expect(reader.stationRecallTargetOf(box.trackingNo, box.warehouseId)).resolves.toMatchObject({
        dispatchAttemptId: attempt.id,
      });
    });
  });

  it('같은 키로 끝난 작업이 있으면 무효가 된 송장이라도 같은 결과를 주고, 다른 요청이면 FULFILLMENT_IDEMPOTENCY_MISMATCH', async () => {
    await inRollbackTx(db, async (tx) => {
      const box = await seedPickableShipment(tx, 1);
      const other = await seedPickableShipment(tx, 1);
      const reader = readerFor(tx);
      const expected = await reader.byTrackingNo(box.trackingNo, box.warehouseId);
      const actorId = randomUUID();
      const idempotencyKey = `it-${randomUUID()}`;
      const query = {
        operationType: 'waybill_void' as const,
        reason: '발송 화면 송장삭제',
        idempotencyKey,
        trackingNo: box.trackingNo,
        warehouseId: box.warehouseId,
        actorId,
      };

      await expect(reader.stationReplayOf(query)).resolves.toBeNull();

      const [operation] = await tx
        .insert(wmsTables.shipmentOperations)
        .values({
          type: 'waybill_void',
          status: 'completed',
          operatorId: actorId,
          reason: '발송 화면 송장삭제',
          idempotencyKey,
          requestHash: 'a'.repeat(64),
          completedAt: new Date(),
        })
        .returning({ id: wmsTables.shipmentOperations.id });
      await tx.insert(wmsTables.shipmentOperationMembers).values({
        operationId: operation.id,
        shipmentId: box.shipmentId,
        role: 'source',
      });
      await tx.update(wmsTables.waybills).set({ status: 'voided' }).where(eq(wmsTables.waybills.id, box.waybillId));

      await expect(reader.stationReplayOf({ ...query, trackingNo: ` ${box.trackingNo} ` })).resolves.toEqual({
        trackingNo: box.trackingNo,
        recipientMasked: expected.recipientMasked,
      });
      await expect(reader.stationReplayOf({ ...query, operationType: 'recall' })).resolves.toBeNull();

      for (const mismatch of [
        { trackingNo: other.trackingNo },
        { actorId: randomUUID() },
        { warehouseId: randomUUID() },
        { reason: 'dispatch_mistake' },
      ]) {
        await expect(reader.stationReplayOf({ ...query, ...mismatch })).rejects.toMatchObject({
          status: 409,
          response: { code: 'FULFILLMENT_IDEMPOTENCY_MISMATCH' },
        });
      }
    });
  });
});
