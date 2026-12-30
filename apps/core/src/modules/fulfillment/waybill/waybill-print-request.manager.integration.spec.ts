import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { ambientDbService, inRollbackTx, makeDb, seedPickableShipment, startBatchFor } from '../services/__support__';
import { assembleLabels, promoteToCarrierWaybill } from './__support__/label-fixtures';
import { WaybillPrintRequestManager } from './waybill-print-request.manager';
import { WaybillPrintRequestRepository } from './waybill-print-request.repository';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('송장 출력 요청 (DB integration)', () => {
  jest.setTimeout(120_000);
  const { sql, db } = makeDb(DATABASE_URL as string);
  afterAll(async () => sql.end({ timeout: 5 }));

  const cs = { id: randomUUID() };
  const worker = { id: randomUUID() };

  async function printableBox(tx: DbTx) {
    const box = await seedPickableShipment(tx, 2);
    await promoteToCarrierWaybill(tx, box);
    await startBatchFor(tx, box);
    const manager = new WaybillPrintRequestManager(
      new WaybillPrintRequestRepository(),
      assembleLabels(ambientDbService(tx)).assembler,
      ambientDbService(tx),
    );
    const [shipment] = await tx.select().from(wmsTables.shipments).where(eq(wmsTables.shipments.id, box.shipmentId));
    if (!shipment.warehouseId) throw new Error('fixture box has no warehouse');
    return { box, manager, warehouseId: shipment.warehouseId };
  }

  const rowsOf = (tx: DbTx, shipmentId: string) =>
    tx.select().from(wmsTables.waybillPrintRequests).where(eq(wmsTables.waybillPrintRequests.shipmentId, shipmentId));
  const waybillsOf = (tx: DbTx, shipmentId: string) =>
    tx.select().from(wmsTables.waybills).where(eq(wmsTables.waybills.shipmentId, shipmentId));

  it('두 번 요청해도 한 건이고, 송장은 새로 생기지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { box, manager, warehouseId } = await printableBox(tx);
      const before = await waybillsOf(tx, box.shipmentId);
      const first = await manager.request(box.shipmentId, randomUUID(), cs, tx);
      const second = await manager.request(box.shipmentId, randomUUID(), cs, tx);
      expect(second.id).toBe(first.id);
      expect(first.trackingNo).toBe(before[0].trackingNo);
      expect(await rowsOf(tx, box.shipmentId)).toHaveLength(1);
      expect(await waybillsOf(tx, box.shipmentId)).toEqual(before);
      expect((await manager.open(warehouseId, tx)).map((r) => r.id)).toEqual([first.id]);
      expect(await manager.open(randomUUID(), tx)).toEqual([]);
    });
  });

  it('배치가 시작되지 않은 상자는 까닭과 함께 거절하고 아무것도 남기지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { box, manager } = await printableBox(tx);
      const other = await seedPickableShipment(tx, 1);
      await promoteToCarrierWaybill(tx, other);
      await expect(manager.request(other.shipmentId, randomUUID(), cs, tx)).rejects.toThrow(
        /^WAYBILL_LABEL_NOT_ALLOCATED:/,
      );
      await expect(manager.request(randomUUID(), randomUUID(), cs, tx)).rejects.toThrow(/^WAYBILL_SHIPMENT_NOT_FOUND:/);
      expect(await rowsOf(tx, other.shipmentId)).toEqual([]);
      expect(await rowsOf(tx, box.shipmentId)).toEqual([]);
    });
  });

  it('같은 화면을 본 두 사람 중 먼저 누른 쪽만 출력하고, 다시 출력은 바뀐 횟수를 본 뒤에만 된다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { box, manager } = await printableBox(tx);
      const { id } = await manager.request(box.shipmentId, randomUUID(), cs, tx);
      expect(await manager.start(id, 0, worker, tx)).toMatchObject({ attempts: 1, outcome: null });
      await expect(manager.start(id, 0, { id: randomUUID() }, tx)).rejects.toThrow(/^WAYBILL_PRINT_REQUEST_CHANGED:/);
      expect(await manager.start(id, 1, worker, tx)).toMatchObject({ attempts: 2 });
    });
  });

  it('출력을 누르기 전에는 «나왔음»으로 닫지 못하고, 닫은 뒤에는 같은 답만 받는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { box, manager, warehouseId } = await printableBox(tx);
      const { id } = await manager.request(box.shipmentId, randomUUID(), cs, tx);
      await expect(manager.finish(id, { attempts: 0, outcome: 'printed' }, worker, tx)).rejects.toThrow(
        /^WAYBILL_PRINT_REQUEST_NOT_STARTED:/,
      );
      await manager.start(id, 0, worker, tx);
      const done = await manager.finish(id, { attempts: 1, outcome: 'printed' }, worker, tx);
      expect(done).toMatchObject({ outcome: 'printed' });
      expect(await manager.finish(id, { attempts: 1, outcome: 'printed' }, worker, tx)).toEqual(done);
      await expect(manager.finish(id, { attempts: 1, outcome: 'not_printed' }, worker, tx)).rejects.toThrow(
        /^WAYBILL_PRINT_REQUEST_CLOSED:/,
      );
      await expect(manager.start(id, 1, worker, tx)).rejects.toThrow(/^WAYBILL_PRINT_REQUEST_CLOSED:/);
      expect(await manager.open(warehouseId, tx)).toEqual([]);
      const [row] = await rowsOf(tx, box.shipmentId);
      expect(row).toMatchObject({ requestedBy: cs.id, lastAttemptBy: worker.id, closedBy: worker.id });
    });
  });

  it('창고가 누르기 전에는 거둘 수 있고, 누른 뒤에는 거절한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { box, manager } = await printableBox(tx);
      const first = await manager.request(box.shipmentId, randomUUID(), cs, tx);
      expect(await manager.cancel(first.id, cs, tx)).toMatchObject({ outcome: 'canceled' });
      const second = await manager.request(box.shipmentId, randomUUID(), cs, tx);
      expect(second.id).not.toBe(first.id);
      await manager.start(second.id, 0, worker, tx);
      await expect(manager.cancel(second.id, cs, tx)).rejects.toThrow(/^WAYBILL_PRINT_REQUEST_STARTED:/);
      expect(await rowsOf(tx, box.shipmentId)).toHaveLength(2);
    });
  });

  it('응답을 잃은 사이 창고가 뽑아 닫았어도, 같은 키로 다시 보내면 처음 요청을 받는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { box, manager, warehouseId } = await printableBox(tx);
      const key = randomUUID();
      const { id } = await manager.request(box.shipmentId, key, cs, tx);
      await manager.start(id, 0, worker, tx);
      await manager.finish(id, { attempts: 1, outcome: 'printed' }, worker, tx);
      expect(await manager.request(box.shipmentId, key, cs, tx)).toMatchObject({ id, outcome: 'printed' });
      expect(await rowsOf(tx, box.shipmentId)).toHaveLength(1);
      expect(await manager.open(warehouseId, tx)).toEqual([]);
      const other = await seedPickableShipment(tx, 1);
      await expect(manager.request(other.shipmentId, key, cs, tx)).rejects.toThrow(
        /^WAYBILL_PRINT_REQUEST_KEY_REUSED:/,
      );
    });
  });

  it('최근 요청은 상자마다 하나만 돌려준다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { box, manager } = await printableBox(tx);
      const old = await manager.request(box.shipmentId, randomUUID(), cs, tx);
      await manager.cancel(old.id, cs, tx);
      // 한 트랜잭션 안에서는 now() 가 같아 앞 요청을 과거로 옮긴다
      await tx
        .update(wmsTables.waybillPrintRequests)
        .set({ requestedAt: new Date('2026-01-01T00:00:00Z') })
        .where(eq(wmsTables.waybillPrintRequests.id, old.id));
      const latest = await manager.request(box.shipmentId, randomUUID(), cs, tx);
      expect((await manager.latest([box.shipmentId, randomUUID()], tx)).map((r) => r.id)).toEqual([latest.id]);
    });
  });
});
