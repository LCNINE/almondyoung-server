import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { NotFoundError } from '@app/shared';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { ShipmentWaybillReader } from './shipment-waybill.reader';
import { inRollbackTx, makeDb, seedPickableShipment } from '../services/__support__';
import { ambientDbService } from '../services/__support__/simple-outbound-wiring';
import { assembleLabels } from '../waybill/__support__/label-fixtures';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('송장번호로 발송취소·송장삭제 대상 찾기', () => {
  const { sql, db } = makeDb(DATABASE_URL as string);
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
});
