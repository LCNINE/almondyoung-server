import { randomUUID } from 'crypto';
import { sql } from 'drizzle-orm';
import { DbTx } from '../../inventory/schema/inventory.schema';
import { makeDb, makeDbService } from '../services/__support__';
import { overlap } from '../services/__support__/committed-overlap';
import { lockShipmentConnectedComponentGraph } from '../services/shipment-reservation.service';
import { FulfillmentCommandService } from '../services/fulfillment-command.service';
import { removeWorld } from '../stock-allocation/__support__/remove-world';
import { boxItemsOf, consignment, dispatch, recallAndRedispatch, seedBox } from './__support__/consignment-seed';
import { ConsignmentHandoverTargetReader } from './consignment-handover-target.reader';
import { ConsignmentHandoverStaleError } from './consignment-handover.errors';
import { handoverStateOf } from './consignment-handover.judge';
import { ConsignmentHandoverManager } from './consignment-handover.manager';
import { ConsignmentHandoverDrizzleStore } from './consignment-handover.store';
import { ConsignmentHandoverViewReader } from './consignment-handover-view.reader';
import { ConsignmentWaybillReader } from './consignment-waybill.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

type Seeded = { warehouseId: string; holderId: string; shipmentId: string; attemptId: string; trackingNo: string };

/**
 * 전달 기록의 동시성 — 두 연결이 같은 상자를 두고 겨룬다. 다른 연결이 봐야 하므로 시드를 커밋하고,
 * `afterAll` 이 만든 창고에 딸린 행(전달 기록·명령 기록·출고·송장 포함)을 지운다.
 */
describeIfDb('위탁 송장 전달 기록 — 동시성 (DB integration)', () => {
  jest.setTimeout(60_000);
  let observer: ReturnType<typeof makeDb>;
  let waybills: ConsignmentWaybillReader;
  let manager: ConsignmentHandoverManager;
  const store = new ConsignmentHandoverDrizzleStore();
  const run = `handover-race-${randomUUID()}`;
  const worlds: Seeded[] = [];
  const first = { id: randomUUID(), roles: [] };
  const second = { id: randomUUID(), roles: [] };

  beforeAll(() => {
    observer = makeDb(DATABASE_URL as string);
    // 서비스는 늘 넘겨받은 트랜잭션으로 쓴다 — 어느 연결의 트랜잭션이든 그 연결에서 돈다
    const dbService = makeDbService(observer.db);
    waybills = new ConsignmentWaybillReader(dbService, new ConsignmentHandoverViewReader());
    manager = new ConsignmentHandoverManager(
      new FulfillmentCommandService(dbService),
      store,
      new ConsignmentHandoverTargetReader(waybills),
    );
  });

  afterAll(async () => {
    try {
      await observer.db.transaction(async (raw) => {
        const tx = raw as unknown as DbTx;
        // 전달 기록이 명령 기록을 restrict 로 물고 있어 기록부터 지운다(주문 줄은 cascade)
        for (const w of worlds) {
          await tx.execute(sql`DELETE FROM consignment_waybill_handovers WHERE shipment_id IN (
            SELECT id FROM shipments WHERE warehouse_id = ${w.warehouseId}::uuid)`);
        }
        await tx.execute(
          sql`DELETE FROM fulfillment_command_requests WHERE command_type = 'consignment_waybill_handover' AND idempotency_key LIKE ${`${run}%`}`,
        );
        for (const w of worlds) {
          const shipments = sql`SELECT id FROM shipments WHERE warehouse_id = ${w.warehouseId}::uuid`;
          const journals = (await tx.execute(sql`
            SELECT stock_journal_id AS id FROM dispatch_attempts WHERE shipment_id IN (${shipments}) AND stock_journal_id IS NOT NULL
            UNION SELECT reversal_journal_id FROM dispatch_attempts WHERE shipment_id IN (${shipments}) AND reversal_journal_id IS NOT NULL`)) as unknown as Array<{
            id: string;
          }>;
          await tx.execute(sql`DELETE FROM dispatch_attempts WHERE shipment_id IN (${shipments})`);
          await tx.execute(sql`DELETE FROM waybills WHERE shipment_id IN (${shipments})`);
          for (const { id } of journals) await tx.execute(sql`DELETE FROM stock_journals WHERE id = ${id}::uuid`);
          await removeWorld(tx, { warehouseId: w.warehouseId, holderId: w.holderId, locationId: '', skuId: '' });
        }
      });
    } finally {
      await observer.sql.end();
    }
  });

  /** 화주 하나·상자 하나·지금 번호 출고 하나를 커밋한다 */
  async function seedDispatchedBox(): Promise<Seeded> {
    return observer.db.transaction(async (raw) => {
      const tx = raw as unknown as DbTx;
      const { warehouseId, holderId } = await consignment(tx);
      const box = await seedBox(tx, warehouseId, holderId, holderId);
      const d = await dispatch(tx, box.shipmentId);
      const seeded = { warehouseId, holderId, shipmentId: box.shipmentId, ...d };
      worlds.push(seeded);
      return seeded;
    });
  }

  /** 출고 되돌림과 같은 잠금(상자 그래프)을 쥐고 그 출고를 되돌린 뒤 새로 낸다 */
  async function recallUnderGraphLock(tx: DbTx, s: Seeded) {
    await lockShipmentConnectedComponentGraph(tx, await boxItemsOf(tx, s.shipmentId));
    return recallAndRedispatch(tx, s.shipmentId, s.attemptId);
  }

  const record = (tx: DbTx, s: Seeded, actor: typeof first, key: string, at: Date) =>
    manager.record({ holderId: s.holderId, dispatchAttemptIds: [s.attemptId], method: 'excel' }, key, actor, at, tx);

  async function stateNow(s: Seeded) {
    return observer.db.transaction(async (raw) => {
      const tx = raw as unknown as DbTx;
      const judged = await waybills.judgeShipments(tx, s.holderId, [s.shipmentId]);
      const facts = await store.listFor(tx, { shipmentIds: [s.shipmentId], salesOrderIds: [] });
      return { facts, state: handoverStateOf(judged.shipments[0], facts) };
    });
  }

  async function commandsWith(key: string): Promise<number> {
    const rows = (await observer.db.execute(
      sql`SELECT count(*)::int AS n FROM fulfillment_command_requests WHERE command_type = 'consignment_waybill_handover' AND idempotency_key = ${key}`,
    )) as unknown as Array<{ n: number }>;
    return rows[0].n;
  }

  it('기록이 상자를 먼저 잡으면 되돌림은 기다렸다가 진행하고, 그 상자는 옛 번호를 알린 정정 필요 상태가 된다', async () => {
    const s = await seedDispatchedBox();
    const at = new Date('2026-01-05T03:00:00Z');
    const { second: recalled } = await overlap(
      observer,
      (tx) => record(tx, s, first, `${run}-a`, at),
      (tx) => recallUnderGraphLock(tx, s),
    );
    expect(recalled.ok).toBe(true);
    const { facts, state } = await stateNow(s);
    expect(facts.map((f) => f.dispatchAttemptId)).toEqual([s.attemptId]);
    expect(state).toMatchObject({ state: 'correction_needed', lastOld: { trackingNo: s.trackingNo } });
  });

  it('되돌림이 상자를 먼저 잡으면 기록은 기다렸다가 바뀐 번호로 거절되고, 기록도 명령 기록도 남지 않는다', async () => {
    const s = await seedDispatchedBox();
    const key = `${run}-b`;
    const { second: recorded } = await overlap(
      observer,
      (tx) => recallUnderGraphLock(tx, s),
      (tx) => record(tx, s, first, key, new Date()),
    );
    expect(recorded.ok).toBe(false);
    if (!recorded.ok) expect(recorded.error).toBeInstanceOf(ConsignmentHandoverStaleError);
    expect((await stateNow(s)).facts).toEqual([]);
    expect(await commandsWith(key)).toBe(0);
  });

  it('같은 키를 두 연결이 동시에 보내면 뒤 요청은 앞 요청이 끝나길 기다려 같은 응답을 받고, 기록은 한 번만 남는다', async () => {
    const s = await seedDispatchedBox();
    const key = `${run}-c`;
    const at = new Date('2026-01-05T03:00:00Z');
    const result = await overlap(
      observer,
      (tx) => record(tx, s, first, key, at),
      (tx) => record(tx, s, first, key, at),
    );
    expect(result.second).toEqual({ ok: true, value: result.first });
    expect((await stateNow(s)).facts).toHaveLength(1);
    expect(await commandsWith(key)).toBe(1);
  });

  it('두 담당자가 다른 키로 같은 번호를 동시에 남기면 뒤 사람은 기다렸다가 남기고, 앞선 기록을 함께 받는다', async () => {
    const s = await seedDispatchedBox();
    const at = new Date('2026-01-05T03:00:00Z');
    const later = new Date('2026-01-05T03:05:00Z');
    const result = await overlap(
      observer,
      (tx) => record(tx, s, first, `${run}-d1`, at),
      (tx) => record(tx, s, second, `${run}-d2`, later),
    );
    expect(result.second.ok).toBe(true);
    if (result.second.ok) {
      expect(result.second.value.previouslyRecorded).toEqual([
        { dispatchAttemptId: s.attemptId, recordedBy: first.id, handedOverAt: at.toISOString() },
      ]);
    }
    const { facts, state } = await stateNow(s);
    expect(facts.map((f) => f.recordedBy)).toEqual([first.id, second.id]);
    expect(state).toMatchObject({ state: 'handed', last: { recordedBy: second.id } });
  });
});
