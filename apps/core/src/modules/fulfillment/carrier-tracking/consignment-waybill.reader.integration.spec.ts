import { randomUUID } from 'crypto';
import { NotFoundError } from '@app/shared';
import { eq, sql } from 'drizzle-orm';
import * as postgres from 'postgres';
import { drizzle, PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { inRollbackTx, makeDbService, seedHolder } from '../services/__support__';
import { labelOrderNoOf } from '../waybill/waybill.reader';
import { FulfillmentCommandService } from '../services/fulfillment-command.service';
import { ConsignmentHandoverTargetReader } from './consignment-handover-target.reader';
import { ConsignmentHandoverStaleError, ConsignmentRevocationStaleError } from './consignment-handover.errors';
import { ConsignmentHandoverManager } from './consignment-handover.manager';
import { SAME_ORDER_HANDOVER_LIMIT } from './consignment-handover.judge';
import { ConsignmentHandoverDrizzleStore } from './consignment-handover.store';
import { ConsignmentHandoverViewReader } from './consignment-handover-view.reader';
import { ConsignmentWaybillReader } from './consignment-waybill.reader';
import { consignment, dispatch, recall, recallAndRedispatch, seedBox } from './__support__/consignment-seed';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

const HOUR = 60 * 60 * 1000;

describeIfDb('위탁 화주 출고 송장 판정 (DB integration)', () => {
  jest.setTimeout(120_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;

  beforeAll(() => {
    client = postgres(DATABASE_URL as string, { max: 4 });
    db = drizzle(client, { schema: wmsSchema });
  });

  afterAll(async () => {
    await client.end();
  });

  const reader = (tx: DbTx) =>
    new ConsignmentWaybillReader(makeDbService(tx as never), new ConsignmentHandoverViewReader());

  /** 기존 판정 테스트용 — 하루 전부터 지금 뒤까지 한 페이지 */
  const recent = () => ({
    from: new Date(Date.now() - 24 * HOUR),
    to: new Date(Date.now() + HOUR),
    limit: 100,
    offset: 0,
  });

  it('배송완료 상자도 지금 번호로 싣고, 집하 스캔이 없으면 모름으로 둔다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouseId, holderId } = await consignment(tx);
      const delivered = await seedBox(tx, warehouseId, holderId, holderId);
      const shipped = await seedBox(tx, warehouseId, holderId, holderId);
      const d = await dispatch(tx, delivered.shipmentId, { shipmentStatus: 'delivered', acceptedScanAt: new Date() });
      const s = await dispatch(tx, shipped.shipmentId);

      const out = await reader(tx).forHolder(holderId, recent(), tx);

      expect(out.mixed).toEqual([]);
      expect(out.rows).toHaveLength(2);
      expect(out.rows.find((r) => r.trackingNo === d.trackingNo)).toMatchObject({
        shipmentStatus: 'delivered',
        number: { state: 'current' },
        pickup: 'scanned',
      });
      expect(out.rows.find((r) => r.trackingNo === s.trackingNo)).toMatchObject({
        shipmentStatus: 'shipped',
        number: { state: 'current' },
        pickup: 'unknown',
      });
    });
  });

  it('되돌린 출고의 번호는 택배사가 가져갔어도 옛 번호이고, 다시 출고한 새 번호 하나만 지금 번호다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouseId, holderId } = await consignment(tx);
      const box = await seedBox(tx, warehouseId, holderId, holderId);
      const first = await dispatch(tx, box.shipmentId, { recalled: true, acceptedScanAt: new Date() });
      const second = await dispatch(tx, box.shipmentId, { attemptNo: 2 });

      const { rows, shipments } = await reader(tx).forHolder(holderId, recent(), tx);

      expect(rows.find((r) => r.trackingNo === first.trackingNo)).toMatchObject({
        number: { state: 'old', reason: 'recalled' },
        pickup: 'scanned',
      });
      expect(rows.filter((r) => r.number.state === 'current').map((r) => r.trackingNo)).toEqual([second.trackingNo]);

      // 상자 판정: 라벨과 같은 주문번호, 새 번호를 알릴 번호로, 옛 번호를 알렸다면 정정
      const so = wmsTables.salesOrders;
      const [order] = await tx
        .select({
          displayOrderNo: so.displayOrderNo,
          orderDate: so.orderDate,
          channelOrderId: so.channelOrderId,
          manualVendorId: so.manualVendorId,
        })
        .from(so)
        .where(eq(so.id, box.salesOrderId));
      const label = labelOrderNoOf(order);
      expect(label).not.toBeNull();
      expect(shipments).toEqual([
        {
          shipmentId: box.shipmentId,
          orderNos: [label],
          handoverDispatchAttemptId: second.attemptId,
          attention: 'number_changed',
          handover: { state: 'not_handed' },
          sameOrderHandovers: [],
          sameOrderHandoversTruncated: false,
        },
      ]);
    });
  });

  it('출고가 살아 있어도 송장이 used 가 아니면 지금 번호라고 하지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouseId, holderId } = await consignment(tx);
      const box = await seedBox(tx, warehouseId, holderId, holderId);
      await dispatch(tx, box.shipmentId, { waybillStatus: 'voided' });

      const { rows } = await reader(tx).forHolder(holderId, recent(), tx);

      expect(rows).toHaveLength(1);
      expect(rows[0].number).toEqual({ state: 'old', reason: 'waybill_not_used' });
    });
  });

  it('다른 화주와 자사 상자는 싣지 않고, 아직 출고하지 않은 상자도 싣지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouseId, holderId } = await consignment(tx);
      const { holderId: otherHolderId } = await seedHolder(tx);
      const { holderId: ownHolderId } = await seedHolder(tx);
      const mine = await seedBox(tx, warehouseId, holderId, holderId);
      const other = await seedBox(tx, warehouseId, otherHolderId, otherHolderId);
      const own = await seedBox(tx, warehouseId, ownHolderId, null);
      await seedBox(tx, warehouseId, holderId, holderId);
      const m = await dispatch(tx, mine.shipmentId);
      await dispatch(tx, other.shipmentId);
      await dispatch(tx, own.shipmentId);

      const out = await reader(tx).forHolder(holderId, recent(), tx);

      expect(out.rows.map((r) => r.trackingNo)).toEqual([m.trackingNo]);
      expect(out.mixed).toEqual([]);
    });
  });

  it('같은 화주라도 in_house 출고는 싣지 않고, 3pl 상자에 섞이면 모드 섞임으로 드러낸다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouseId, holderId } = await consignment(tx);
      const inHouse = await seedBox(tx, warehouseId, holderId, holderId, 'in_house');
      await dispatch(tx, inHouse.shipmentId);
      const box = await seedBox(tx, warehouseId, holderId, holderId);
      const stray = await seedBox(tx, warehouseId, holderId, holderId, 'in_house');
      await tx
        .update(wmsTables.shipmentLines)
        .set({ shipmentId: box.shipmentId })
        .where(eq(wmsTables.shipmentLines.id, stray.lineId));
      await dispatch(tx, box.shipmentId);

      const out = await reader(tx).forHolder(holderId, recent(), tx);

      expect(out.rows).toEqual([]);
      expect(out.mixed).toEqual([{ shipmentId: box.shipmentId, reason: 'mixed_mode' }]);
    });
  });

  it('한 상자에 다른 화주가 섞이면 판정하지 않고 섞인 상자로 드러낸다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouseId, holderId } = await consignment(tx);
      const { holderId: ownHolderId } = await seedHolder(tx);
      const { holderId: otherHolderId } = await seedHolder(tx);
      const box = await seedBox(tx, warehouseId, holderId, holderId);
      const foreign = await seedBox(tx, warehouseId, otherHolderId, otherHolderId);
      const stray = await seedBox(tx, warehouseId, ownHolderId, null);
      // 합포장 자격이 막는 조합을 일부러 만든다 — 스키마는 막지 않는다
      await tx
        .update(wmsTables.shipmentLines)
        .set({ shipmentId: box.shipmentId })
        .where(eq(wmsTables.shipmentLines.id, stray.lineId));
      await tx
        .update(wmsTables.shipmentLines)
        .set({ shipmentId: box.shipmentId })
        .where(eq(wmsTables.shipmentLines.id, foreign.lineId));
      await dispatch(tx, box.shipmentId);

      const out = await reader(tx).forHolder(holderId, recent(), tx);

      expect(out.rows).toEqual([]);
      expect(out.mixed).toEqual([{ shipmentId: box.shipmentId, reason: 'mixed_holder' }]);
      // 판정 결과에 다른 화주 식별자가 실리지 않는다
      expect(JSON.stringify(out)).not.toContain(otherHolderId);
      expect(JSON.stringify(out)).not.toContain(ownHolderId);
    });
  });

  it('이 DB 에 없는 화주는 없음으로 거절하고, 있는 화주의 상자 0개는 빈 페이지로 준다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { holderId } = await consignment(tx);

      await expect(reader(tx).forHolder(randomUUID(), recent(), tx)).rejects.toBeInstanceOf(NotFoundError);
      await expect(reader(tx).forHolder(holderId, recent(), tx)).resolves.toMatchObject({
        rows: [],
        mixed: [],
        total: 0,
      });
    });
  });

  describe('기간·페이지', () => {
    const T0 = new Date('2026-01-10T00:00:00Z');
    const at = (hours: number) => new Date(T0.getTime() + hours * HOUR);
    const period = { from: at(0), to: at(24) };

    /** 옛 출고를 되돌리고 다시 출고한 상자 — 시도 둘 */
    async function reshipped(tx: DbTx, warehouseId: string, holderId: string, oldAt: Date, newAt: Date) {
      const box = await seedBox(tx, warehouseId, holderId, holderId);
      const old = await dispatch(tx, box.shipmentId, { recalled: true, dispatchedAt: oldAt });
      const cur = await dispatch(tx, box.shipmentId, { attemptNo: 2, dispatchedAt: newAt });
      return { shipmentId: box.shipmentId, old: old.trackingNo, cur: cur.trackingNo };
    }

    it('상자의 가장 늦은 출고 시각이 [from,to) 안이면 그 상자의 시도를 전부 싣고, 밖이면 옛 시도가 안이어도 싣지 않는다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouseId, holderId } = await consignment(tx);
        const atFrom = await seedBox(tx, warehouseId, holderId, holderId);
        const atTo = await seedBox(tx, warehouseId, holderId, holderId);
        const before = await seedBox(tx, warehouseId, holderId, holderId);
        const f = await dispatch(tx, atFrom.shipmentId, { dispatchedAt: at(0) });
        await dispatch(tx, atTo.shipmentId, { dispatchedAt: at(24) });
        await dispatch(tx, before.shipmentId, { dispatchedAt: at(-1) });
        const movedIn = await reshipped(tx, warehouseId, holderId, at(-5), at(3));
        await reshipped(tx, warehouseId, holderId, at(2), at(30));

        const out = await reader(tx).forHolder(holderId, { ...period, limit: 100, offset: 0 }, tx);

        expect(out.total).toBe(2);
        expect(out.rows.map((r) => r.trackingNo)).toEqual([f.trackingNo, movedIn.old, movedIn.cur]);
        expect(out.rows.find((r) => r.trackingNo === movedIn.old)?.number).toEqual({
          state: 'old',
          reason: 'recalled',
        });
      });
    });

    it('페이지는 상자 단위라 한 상자의 시도가 두 페이지로 갈리지 않고, 같은 시각은 상자 id 순이며 total 은 페이지마다 같다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouseId, holderId } = await consignment(tx);
        const a = await reshipped(tx, warehouseId, holderId, at(1), at(5));
        const b = await reshipped(tx, warehouseId, holderId, at(2), at(5));
        const c = await reshipped(tx, warehouseId, holderId, at(3), at(4));
        const [first, second] = [a, b].sort((x, y) => (x.shipmentId < y.shipmentId ? -1 : 1));

        const p1 = await reader(tx).forHolder(holderId, { ...period, limit: 2, offset: 0 }, tx);
        const p2 = await reader(tx).forHolder(holderId, { ...period, limit: 2, offset: 2 }, tx);
        const p3 = await reader(tx).forHolder(holderId, { ...period, limit: 2, offset: 4 }, tx);

        expect([p1.total, p2.total, p3.total]).toEqual([3, 3, 3]);
        expect(p1.rows.map((r) => r.trackingNo)).toEqual([c.old, c.cur, first.old, first.cur]);
        expect(p2.rows.map((r) => r.trackingNo)).toEqual([second.old, second.cur]);
        expect(p3.rows).toEqual([]);
        expect(p3.mixed).toEqual([]);
        expect(p1).toMatchObject({ limit: 2, offset: 0, from: period.from, to: period.to });
      });
    });

    it('섞인 상자도 페이지의 한 칸으로 세고 total 에 든다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouseId, holderId } = await consignment(tx);
        const { holderId: otherHolderId } = await seedHolder(tx);
        const mixedBox = await seedBox(tx, warehouseId, holderId, holderId);
        const foreign = await seedBox(tx, warehouseId, otherHolderId, otherHolderId);
        await tx
          .update(wmsTables.shipmentLines)
          .set({ shipmentId: mixedBox.shipmentId })
          .where(eq(wmsTables.shipmentLines.id, foreign.lineId));
        await dispatch(tx, mixedBox.shipmentId, { dispatchedAt: at(1) });
        const plain = await seedBox(tx, warehouseId, holderId, holderId);
        const p = await dispatch(tx, plain.shipmentId, { dispatchedAt: at(2) });

        const p1 = await reader(tx).forHolder(holderId, { ...period, limit: 1, offset: 0 }, tx);
        const p2 = await reader(tx).forHolder(holderId, { ...period, limit: 1, offset: 1 }, tx);

        expect(p1.total).toBe(2);
        expect(p1.rows).toEqual([]);
        expect(p1.mixed).toEqual([{ shipmentId: mixedBox.shipmentId, reason: 'mixed_holder' }]);
        expect(p2.total).toBe(2);
        expect(p2.rows.map((r) => r.trackingNo)).toEqual([p.trackingNo]);
        expect(p2.mixed).toEqual([]);
      });
    });

    it('다시 확인할 상자만 고르면 기간 전체에서 판정이 알림을 붙이는 상자만 쪽으로 나누고, 끄면 전부 준다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouseId, holderId } = await consignment(tx);
        const plainA = await seedBox(tx, warehouseId, holderId, holderId);
        await dispatch(tx, plainA.shipmentId, { dispatchedAt: at(1) });
        const plainB = await seedBox(tx, warehouseId, holderId, holderId);
        await dispatch(tx, plainB.shipmentId, { dispatchedAt: at(2) });
        const changed = await reshipped(tx, warehouseId, holderId, at(3), at(4));
        const recalledOnly = await seedBox(tx, warehouseId, holderId, holderId);
        await dispatch(tx, recalledOnly.shipmentId, { recalled: true, dispatchedAt: at(5) });
        const voidedOnly = await seedBox(tx, warehouseId, holderId, holderId);
        await dispatch(tx, voidedOnly.shipmentId, { waybillStatus: 'voided', dispatchedAt: at(7) });
        const plainC = await seedBox(tx, warehouseId, holderId, holderId);
        await dispatch(tx, plainC.shipmentId, { dispatchedAt: at(8) });

        const all = await reader(tx).forHolder(holderId, { ...period, limit: 100, offset: 0 }, tx);
        const p1 = await reader(tx).forHolder(holderId, { ...period, limit: 2, offset: 0, needsCheck: true }, tx);
        const p2 = await reader(tx).forHolder(holderId, { ...period, limit: 2, offset: 2, needsCheck: true }, tx);

        expect(all.total).toBe(6);
        expect(all.needsCheck).toBe(false);
        expect([p1.total, p2.total]).toEqual([3, 3]);
        expect(p1.needsCheck).toBe(true);
        expect([...p1.shipments, ...p2.shipments].map((s) => [s.shipmentId, s.attention])).toEqual([
          [changed.shipmentId, 'number_changed'],
          [recalledOnly.shipmentId, 'no_current_number'],
          [voidedOnly.shipmentId, 'no_current_number'],
        ]);
        // 판정하는 상자에서는 판정기와 같은 기준 — 끈 쪽에서 알림이 붙은 상자가 곧 고른 상자다(섞인 상자는 다음 사례)
        expect(all.shipments.filter((s) => s.attention !== null).map((s) => s.shipmentId)).toEqual(
          [...p1.shipments, ...p2.shipments].map((s) => s.shipmentId),
        );
        expect(p1.rows.map((r) => r.trackingNo)).toEqual([changed.old, changed.cur, expect.any(String)]);
      });
    });

    it('다시 확인할 상자만 고르면 섞인 상자도 같은 번호 조건일 때만 섞인 상자로 드러내고, 번호가 그대로면 뺀다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouseId, holderId } = await consignment(tx);
        const { holderId: otherHolderId } = await seedHolder(tx);
        const mixedBox = async () => {
          const own = await seedBox(tx, warehouseId, holderId, holderId);
          const foreign = await seedBox(tx, warehouseId, otherHolderId, otherHolderId);
          await tx
            .update(wmsTables.shipmentLines)
            .set({ shipmentId: own.shipmentId })
            .where(eq(wmsTables.shipmentLines.id, foreign.lineId));
          return own.shipmentId;
        };
        const mixedChanged = await mixedBox();
        await dispatch(tx, mixedChanged, { recalled: true, dispatchedAt: at(1) });
        await dispatch(tx, mixedChanged, { attemptNo: 2, dispatchedAt: at(2) });
        const mixedPlain = await mixedBox();
        await dispatch(tx, mixedPlain, { dispatchedAt: at(3) });
        const plain = await seedBox(tx, warehouseId, holderId, holderId);
        await dispatch(tx, plain.shipmentId, { dispatchedAt: at(4) });

        const all = await reader(tx).forHolder(holderId, { ...period, limit: 100, offset: 0 }, tx);
        const checked = await reader(tx).forHolder(
          holderId,
          { ...period, limit: 100, offset: 0, needsCheck: true },
          tx,
        );

        expect(all.total).toBe(3);
        expect(all.mixed.map((m) => m.shipmentId)).toEqual([mixedChanged, mixedPlain]);
        expect(checked.total).toBe(1);
        expect(checked.mixed).toEqual([{ shipmentId: mixedChanged, reason: 'mixed_holder' }]);
        expect(checked.shipments).toEqual([]);
        expect(checked.rows).toEqual([]);
      });
    });
  });

  describe('전달 기록 — 잠근 뒤 다시 판정', () => {
    const targets = (tx: DbTx) => new ConsignmentHandoverTargetReader(reader(tx));

    const store = new ConsignmentHandoverDrizzleStore();
    const manager = (tx: DbTx) =>
      new ConsignmentHandoverManager(new FulfillmentCommandService(makeDbService(tx as never)), store, targets(tx));
    const savedFor = (tx: DbTx, shipmentIds: string[]) => store.listFor(tx, { shipmentIds, salesOrderIds: [] });
    const actor = { id: randomUUID(), roles: [] };

    it('지금 번호를 낸 출고는 그 번호·주문으로 대상이 되고, 상자 잠금을 잡는다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouseId, holderId } = await consignment(tx);
        const box = await seedBox(tx, warehouseId, holderId, holderId);
        const now = await dispatch(tx, box.shipmentId);
        const out = await targets(tx).lockAndJudge(tx, holderId, [now.attemptId]);
        expect(out).toEqual([
          {
            shipmentId: box.shipmentId,
            handoverDispatchAttemptId: now.attemptId,
            trackingNo: now.trackingNo,
            salesOrderIds: [box.salesOrderId],
            attention: null,
          },
        ]);
        const locks = await tx.execute<{ n: number }>(sql`
          SELECT count(*)::int AS n FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
           WHERE l.pid = pg_backend_pid() AND c.relname = 'shipments' AND l.mode = 'RowShareLock'`);
        expect(locks[0].n).toBeGreaterThan(0);
      });
    });

    it('되돌린 뒤 다시 출고한 상자에서 옛 출고를 기록하려 하면 바뀐 번호로 거절하고 아무것도 남기지 않는다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouseId, holderId } = await consignment(tx);
        const box = await seedBox(tx, warehouseId, holderId, holderId);
        const old = await dispatch(tx, box.shipmentId, {
          recalled: true,
          dispatchedAt: new Date(Date.now() - 5 * HOUR),
        });
        await dispatch(tx, box.shipmentId, { attemptNo: 2 });
        await expect(
          manager(tx).record(
            { holderId, dispatchAttemptIds: [old.attemptId], method: 'excel' },
            `k-${randomUUID()}`,
            actor,
            new Date(),
          ),
        ).rejects.toBeInstanceOf(ConsignmentHandoverStaleError);
        expect(await savedFor(tx, [box.shipmentId])).toEqual([]);
      });
    });

    it('다른 화주의 출고는 대상으로 나오지 않는다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouseId, holderId } = await consignment(tx);
        const { holderId: otherHolderId } = await seedHolder(tx);
        const theirs = await seedBox(tx, warehouseId, otherHolderId, otherHolderId);
        const d = await dispatch(tx, theirs.shipmentId);
        expect(await targets(tx).lockAndJudge(tx, holderId, [d.attemptId])).toEqual([]);
      });
    });

    it('같은 키로 다시 보내면 처음 응답을 받고 한 번만 남는다. 같은 키에 다른 묶음이면 거절한다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouseId, holderId } = await consignment(tx);
        const a = await seedBox(tx, warehouseId, holderId, holderId);
        const b = await seedBox(tx, warehouseId, holderId, holderId);
        const da = await dispatch(tx, a.shipmentId);
        const db2 = await dispatch(tx, b.shipmentId);
        const key = `k-${randomUUID()}`;
        const first = await manager(tx).record(
          { holderId, dispatchAttemptIds: [da.attemptId, db2.attemptId], method: 'excel' },
          key,
          actor,
          new Date(),
        );
        const again = await manager(tx).record(
          { holderId, dispatchAttemptIds: [db2.attemptId, da.attemptId], method: 'excel' },
          key,
          actor,
          new Date(),
        );
        expect(again).toEqual(first);
        expect(await savedFor(tx, [a.shipmentId, b.shipmentId])).toHaveLength(2);
        await expect(
          manager(tx).record({ holderId, dispatchAttemptIds: [da.attemptId], method: 'excel' }, key, actor, new Date()),
        ).rejects.toMatchObject({ response: { code: 'FULFILLMENT_IDEMPOTENCY_MISMATCH' } });
      });
    });

    it('바뀐 번호로 거절된 키는 남지 않아, 다시 불러온 번호로 같은 키를 써도 기록된다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouseId, holderId } = await consignment(tx);
        const box = await seedBox(tx, warehouseId, holderId, holderId);
        const old = await dispatch(tx, box.shipmentId, {
          recalled: true,
          dispatchedAt: new Date(Date.now() - 5 * HOUR),
        });
        const now = await dispatch(tx, box.shipmentId, { attemptNo: 2 });
        const key = `k-${randomUUID()}`;
        await expect(
          manager(tx).record(
            { holderId, dispatchAttemptIds: [old.attemptId], method: 'excel' },
            key,
            actor,
            new Date(),
          ),
        ).rejects.toBeInstanceOf(ConsignmentHandoverStaleError);
        const ok = await manager(tx).record(
          { holderId, dispatchAttemptIds: [now.attemptId], method: 'excel' },
          key,
          actor,
          new Date(),
        );
        expect(ok.recorded).toBe(1);
        expect((await savedFor(tx, [box.shipmentId])).map((h) => h.trackingNo)).toEqual([now.trackingNo]);
      });
    });

    it('남긴 기록은 알린 번호·주문·담당자와 함께 상자로도, 주문으로도 찾아진다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouseId, holderId } = await consignment(tx);
        const box = await seedBox(tx, warehouseId, holderId, holderId);
        const other = await seedBox(tx, warehouseId, holderId, holderId);
        const d = await dispatch(tx, box.shipmentId);
        await dispatch(tx, other.shipmentId);
        const at = new Date('2026-01-05T03:00:00Z');
        await manager(tx).record(
          { holderId, dispatchAttemptIds: [d.attemptId], method: 'excel' },
          `k-${randomUUID()}`,
          actor,
          at,
        );
        const expected = [
          {
            dispatchAttemptId: d.attemptId,
            shipmentId: box.shipmentId,
            salesOrderIds: [box.salesOrderId],
            trackingNo: d.trackingNo,
            handedOverAt: at,
            recordedBy: actor.id,
            method: 'excel',
            kind: 'handover',
          },
        ];
        expect(await savedFor(tx, [box.shipmentId])).toEqual(expected);
        expect(await store.listFor(tx, { shipmentIds: [], salesOrderIds: [box.salesOrderId] })).toEqual(expected);
        expect(
          await store.listFor(tx, { shipmentIds: [other.shipmentId], salesOrderIds: [other.salesOrderId] }),
        ).toEqual([]);
      });
    });

    it('두 담당자가 같은 번호를 남기면 둘 다 남고, 뒤 사람은 앞선 기록을 받는다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouseId, holderId } = await consignment(tx);
        const box = await seedBox(tx, warehouseId, holderId, holderId);
        const d = await dispatch(tx, box.shipmentId);
        const first = { id: randomUUID(), roles: [] };
        const at = new Date('2026-01-05T03:00:00Z');
        await manager(tx).record(
          { holderId, dispatchAttemptIds: [d.attemptId], method: 'excel' },
          `k-${randomUUID()}`,
          first,
          at,
        );
        const second = await manager(tx).record(
          { holderId, dispatchAttemptIds: [d.attemptId], method: 'excel' },
          `k-${randomUUID()}`,
          actor,
          new Date('2026-01-05T03:05:00Z'),
        );
        expect(second.previouslyRecorded).toEqual([
          { dispatchAttemptId: d.attemptId, recordedBy: first.id, handedOverAt: at.toISOString() },
        ]);
        expect((await savedFor(tx, [box.shipmentId])).map((h) => h.recordedBy)).toEqual([first.id, actor.id]);
      });
    });

    it('앞선 기록은 그 출고의 담당자마다 가장 늦은 한 줄만 읽는다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouseId, holderId } = await consignment(tx);
        const box = await seedBox(tx, warehouseId, holderId, holderId);
        const now = await dispatch(tx, box.shipmentId);
        const other = { id: randomUUID(), roles: [] };
        const record = (who: typeof actor, at: string) =>
          manager(tx).record(
            { holderId, dispatchAttemptIds: [now.attemptId], method: 'excel' },
            `k-${randomUUID()}`,
            who,
            new Date(at),
          );
        await record(actor, '2026-01-05T01:00:00Z');
        await record(actor, '2026-01-05T02:00:00Z');
        await record(other, '2026-01-05T01:30:00Z');
        const result = await record(other, '2026-01-05T03:00:00Z');
        expect(result.previouslyRecorded).toEqual([
          { dispatchAttemptId: now.attemptId, recordedBy: other.id, handedOverAt: '2026-01-05T01:30:00.000Z' },
          { dispatchAttemptId: now.attemptId, recordedBy: actor.id, handedOverAt: '2026-01-05T02:00:00.000Z' },
        ]);
        expect(await savedFor(tx, [box.shipmentId])).toHaveLength(4);
      });
    });

    it('조회 응답: 옛 번호만 알렸으면 정정 필요, 지금 번호까지 알리면 알림으로 바뀐다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouseId, holderId } = await consignment(tx);
        const box = await seedBox(tx, warehouseId, holderId, holderId);
        const old = await dispatch(tx, box.shipmentId, { dispatchedAt: new Date(Date.now() - 2 * HOUR) });
        const at = new Date('2026-01-05T03:00:00Z');
        await manager(tx).record(
          { holderId, dispatchAttemptIds: [old.attemptId], method: 'excel' },
          `k-${randomUUID()}`,
          actor,
          at,
        );
        const now = await recallAndRedispatch(tx, box.shipmentId, old.attemptId);

        const before = await reader(tx).forHolder(holderId, recent(), tx);
        expect(before.shipments).toHaveLength(1);
        expect(before.shipments[0].handoverDispatchAttemptId).toBe(now.attemptId);
        expect(before.shipments[0].sameOrderHandovers).toEqual([]);
        // 응답 기록은 번호·시각·기록자만 — 판매주문 id 는 싣지 않는다
        expect(before.shipments[0].handover).toEqual({
          state: 'correction_needed',
          lastOld: {
            dispatchAttemptId: old.attemptId,
            trackingNo: old.trackingNo,
            handedOverAt: at,
            recordedBy: actor.id,
            method: 'excel',
            kind: 'handover',
          },
        });

        const later = new Date('2026-01-05T04:00:00Z');
        await manager(tx).record(
          { holderId, dispatchAttemptIds: [now.attemptId], method: 'excel' },
          `k-${randomUUID()}`,
          actor,
          later,
        );
        const after = await reader(tx).forHolder(holderId, recent(), tx);
        expect(after.shipments[0].handover).toEqual({
          state: 'handed',
          last: {
            dispatchAttemptId: now.attemptId,
            trackingNo: now.trackingNo,
            handedOverAt: later,
            recordedBy: actor.id,
            method: 'excel',
            kind: 'handover',
          },
        });
      });
    });

    it('조회 응답: 알린 번호를 되돌리고 아직 다시 출고하지 않았으면 무효라고 보이고, 다시 출고하면 정정 필요로 바뀐다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouseId, holderId } = await consignment(tx);
        const box = await seedBox(tx, warehouseId, holderId, holderId);
        const old = await dispatch(tx, box.shipmentId, { dispatchedAt: new Date(Date.now() - 2 * HOUR) });
        const at = new Date('2026-01-05T03:00:00Z');
        await manager(tx).record(
          { holderId, dispatchAttemptIds: [old.attemptId], method: 'excel' },
          `k-${randomUUID()}`,
          actor,
          at,
        );
        const handedOld = {
          dispatchAttemptId: old.attemptId,
          trackingNo: old.trackingNo,
          handedOverAt: at,
          recordedBy: actor.id,
          method: 'excel',
          kind: 'handover',
        };

        await recall(tx, old.attemptId);
        const recalled = await reader(tx).forHolder(holderId, recent(), tx);
        expect(recalled.shipments).toHaveLength(1);
        expect(recalled.shipments[0]).toMatchObject({
          handoverDispatchAttemptId: null,
          attention: 'no_current_number',
        });
        expect(recalled.shipments[0].handover).toEqual({ state: 'handed_number_invalid', lastOld: handedOld });
        // 무효가 된 번호로는 다시 기록할 수 없다 — 아무것도 남지 않는다
        await expect(
          manager(tx).record(
            { holderId, dispatchAttemptIds: [old.attemptId], method: 'excel' },
            `k-${randomUUID()}`,
            actor,
            new Date(),
          ),
        ).rejects.toBeInstanceOf(ConsignmentHandoverStaleError);
        expect(await savedFor(tx, [box.shipmentId])).toHaveLength(1);

        const now = await dispatch(tx, box.shipmentId, { attemptNo: 2 });
        const redispatched = await reader(tx).forHolder(holderId, recent(), tx);
        expect(redispatched.shipments[0].handoverDispatchAttemptId).toBe(now.attemptId);
        expect(redispatched.shipments[0].handover).toEqual({ state: 'correction_needed', lastOld: handedOld });
      });
    });

    it('알린 번호를 되돌린 상자에 무효 알림을 남기면 무효 알림함으로 보이고, 다시 출고해도 정정 대상이 아니다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouseId, holderId } = await consignment(tx);
        const box = await seedBox(tx, warehouseId, holderId, holderId);
        const old = await dispatch(tx, box.shipmentId, { dispatchedAt: new Date(Date.now() - 2 * HOUR) });
        await manager(tx).record(
          { holderId, dispatchAttemptIds: [old.attemptId], method: 'excel' },
          `k-${randomUUID()}`,
          actor,
          new Date('2026-01-05T03:00:00Z'),
        );
        await recall(tx, old.attemptId);

        const at = new Date('2026-01-05T04:00:00Z');
        const result = await manager(tx).revoke(
          { holderId, shipmentIds: [box.shipmentId], method: 'phone' },
          `k-${randomUUID()}`,
          actor,
          at,
        );
        expect(result).toEqual({ revoked: 1, revokedAt: at.toISOString(), previouslyRevoked: [] });
        const saved = await savedFor(tx, [box.shipmentId]);
        expect(saved.map((h) => [h.kind, h.method, h.trackingNo])).toEqual([
          ['handover', 'excel', old.trackingNo],
          ['revoke', 'phone', old.trackingNo],
        ]);

        const page = await reader(tx).forHolder(holderId, recent(), tx);
        expect(page.shipments[0].handover).toEqual({
          state: 'revoked',
          last: {
            dispatchAttemptId: old.attemptId,
            trackingNo: old.trackingNo,
            handedOverAt: at,
            recordedBy: actor.id,
            method: 'phone',
            kind: 'revoke',
          },
        });

        // 같은 상자에 다시 누르면 새로 남기지 않고 앞선 무효 알림을 알려 준다
        const again = await manager(tx).revoke(
          { holderId, shipmentIds: [box.shipmentId], method: 'email' },
          `k-${randomUUID()}`,
          actor,
          new Date('2026-01-05T05:00:00Z'),
        );
        expect(again.revoked).toBe(0);
        expect(again.previouslyRevoked).toEqual([
          {
            shipmentId: box.shipmentId,
            dispatchAttemptId: old.attemptId,
            recordedBy: actor.id,
            handedOverAt: at.toISOString(),
            method: 'phone',
          },
        ]);

        await dispatch(tx, box.shipmentId, { attemptNo: 2 });
        const redispatched = await reader(tx).forHolder(holderId, recent(), tx);
        expect(redispatched.shipments[0].handover).toEqual({ state: 'not_handed' });
      });
    });

    it('지금 번호가 있는 상자·다른 화주 상자에는 무효 알림을 남기지 않고 거절한다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouseId, holderId } = await consignment(tx);
        const live = await seedBox(tx, warehouseId, holderId, holderId);
        const d = await dispatch(tx, live.shipmentId);
        await manager(tx).record(
          { holderId, dispatchAttemptIds: [d.attemptId], method: 'excel' },
          `k-${randomUUID()}`,
          actor,
          new Date(),
        );
        await expect(
          manager(tx).revoke(
            { holderId, shipmentIds: [live.shipmentId], method: 'phone' },
            `k-${randomUUID()}`,
            actor,
            new Date(),
          ),
        ).rejects.toBeInstanceOf(ConsignmentRevocationStaleError);

        const { holderId: otherHolderId } = await seedHolder(tx);
        const theirs = await seedBox(tx, warehouseId, otherHolderId, otherHolderId);
        const td = await dispatch(tx, theirs.shipmentId);
        await recall(tx, td.attemptId);
        await expect(
          manager(tx).revoke(
            { holderId, shipmentIds: [theirs.shipmentId], method: 'phone' },
            `k-${randomUUID()}`,
            actor,
            new Date(),
          ),
        ).rejects.toBeInstanceOf(ConsignmentRevocationStaleError);
        expect((await savedFor(tx, [live.shipmentId, theirs.shipmentId])).map((h) => h.kind)).toEqual(['handover']);
      });
    });

    it('조회 응답: 같은 주문을 페이지 밖 다른 상자 번호로 알린 기록을 싣고, 그 번호가 지금 유효한지 따라간다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouseId, holderId } = await consignment(tx);
        const box = await seedBox(tx, warehouseId, holderId, holderId);
        const other = await seedBox(tx, warehouseId, holderId, holderId);
        const od = await dispatch(tx, other.shipmentId, { dispatchedAt: new Date(Date.now() - 3 * HOUR) });
        await dispatch(tx, box.shipmentId);
        const at = new Date('2026-01-05T03:00:00Z');
        await manager(tx).record(
          { holderId, dispatchAttemptIds: [od.attemptId], method: 'excel' },
          `k-${randomUUID()}`,
          actor,
          at,
        );
        // 그 기록이 이 상자의 주문도 알린 것으로 남은 경우(상자가 나뉘거나 대체됨)
        const [h] = await tx
          .select({ id: wmsTables.consignmentWaybillHandovers.id })
          .from(wmsTables.consignmentWaybillHandovers)
          .where(eq(wmsTables.consignmentWaybillHandovers.shipmentId, other.shipmentId));
        await tx
          .insert(wmsTables.consignmentWaybillHandoverOrders)
          .values({ handoverId: h.id, salesOrderId: box.salesOrderId });

        // 늦게 출고한 상자만 담는 둘째 페이지 — 다른 상자는 페이지 밖이다
        const page = { ...recent(), limit: 1, offset: 1 };
        const valid = await reader(tx).forHolder(holderId, page, tx);
        expect(valid.shipments.map((s) => s.shipmentId)).toEqual([box.shipmentId]);
        expect(valid.shipments[0].handover).toEqual({ state: 'not_handed' });
        expect(valid.shipments[0].sameOrderHandovers).toEqual([
          { shipmentId: other.shipmentId, trackingNo: od.trackingNo, handedOverAt: at, numberNowValid: true },
        ]);

        // 다시 출고하면 다른 상자가 더 늦게 출고한 상자가 되어 페이지 순서가 바뀐다 — 상자로 찾는다
        await recallAndRedispatch(tx, other.shipmentId, od.attemptId);
        const invalid = await reader(tx).forHolder(holderId, recent(), tx);
        expect(invalid.shipments.find((s) => s.shipmentId === box.shipmentId)?.sameOrderHandovers).toEqual([
          { shipmentId: other.shipmentId, trackingNo: od.trackingNo, handedOverAt: at, numberNowValid: false },
        ]);
      });
    });

    it('조회 응답: 같은 주문이라도 다른 화주 상자 번호로 알린 기록은 싣지 않는다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouseId, holderId } = await consignment(tx);
        const { holderId: otherHolderId } = await seedHolder(tx);
        const box = await seedBox(tx, warehouseId, holderId, holderId);
        const theirs = await seedBox(tx, warehouseId, otherHolderId, otherHolderId);
        await dispatch(tx, box.shipmentId);
        const td = await dispatch(tx, theirs.shipmentId);
        await manager(tx).record(
          { holderId: otherHolderId, dispatchAttemptIds: [td.attemptId], method: 'excel' },
          `k-${randomUUID()}`,
          actor,
          new Date(),
        );
        const [h] = await tx
          .select({ id: wmsTables.consignmentWaybillHandovers.id })
          .from(wmsTables.consignmentWaybillHandovers)
          .where(eq(wmsTables.consignmentWaybillHandovers.shipmentId, theirs.shipmentId));
        await tx
          .insert(wmsTables.consignmentWaybillHandoverOrders)
          .values({ handoverId: h.id, salesOrderId: box.salesOrderId });

        const out = await reader(tx).forHolder(holderId, recent(), tx);
        expect(out.shipments.map((s) => [s.shipmentId, s.sameOrderHandovers])).toEqual([[box.shipmentId, []]]);
      });
    });

    /**
     * 같은 주문의 다른 상자를 만들어 출고하고 그 번호를 at 에 알린 기록을 남긴다(기록이 이 주문도 알린 것으로).
     * ownerId 를 주면 그 화주의 상자로 만들고 그 화주로 기록한다
     */
    async function sameOrderBoxRecordedAt(
      tx: DbTx,
      ctx: { warehouseId: string; holderId: string; salesOrderId: string },
      at: Date,
      ownerId = ctx.holderId,
    ) {
      const other = await seedBox(tx, ctx.warehouseId, ownerId, ownerId);
      const d = await dispatch(tx, other.shipmentId, { dispatchedAt: new Date(Date.now() - 3 * HOUR) });
      await manager(tx).record(
        { holderId: ownerId, dispatchAttemptIds: [d.attemptId], method: 'excel' },
        `k-${randomUUID()}`,
        actor,
        at,
      );
      const [h] = await tx
        .select({ id: wmsTables.consignmentWaybillHandovers.id })
        .from(wmsTables.consignmentWaybillHandovers)
        .where(eq(wmsTables.consignmentWaybillHandovers.shipmentId, other.shipmentId));
      await tx
        .insert(wmsTables.consignmentWaybillHandoverOrders)
        .values({ handoverId: h.id, salesOrderId: ctx.salesOrderId });
      return { shipmentId: other.shipmentId, trackingNo: d.trackingNo };
    }

    it('조회 응답: 같은 번호를 여러 번 기록해도 (상자, 출고)마다 한 줄만 읽고, 옛 번호만 알린 상자는 가장 늦은 옛 기록으로 정정 필요다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouseId, holderId } = await consignment(tx);
        const box = await seedBox(tx, warehouseId, holderId, holderId);
        const old = await dispatch(tx, box.shipmentId, { dispatchedAt: new Date(Date.now() - 2 * HOUR) });
        const actors = Array.from({ length: 6 }, () => ({ id: randomUUID(), roles: [] }));
        for (const [i, a] of actors.entries()) {
          const at = new Date(Date.UTC(2026, 0, 5, 3, i));
          await manager(tx).record(
            { holderId, dispatchAttemptIds: [old.attemptId], method: 'excel' },
            `k-${randomUUID()}`,
            a,
            at,
          );
        }
        await recallAndRedispatch(tx, box.shipmentId, old.attemptId);

        const own = (await new ConsignmentHandoverViewReader().forPage(tx, holderId, new Map([[box.shipmentId, []]])))
          .own;
        expect(own).toHaveLength(1);
        const out = await reader(tx).forHolder(holderId, recent(), tx);
        expect(out.shipments[0].handover).toEqual({
          state: 'correction_needed',
          lastOld: {
            dispatchAttemptId: old.attemptId,
            trackingNo: old.trackingNo,
            handedOverAt: new Date(Date.UTC(2026, 0, 5, 3, 5)),
            recordedBy: actors[5].id,
            method: 'excel',
            kind: 'handover',
          },
        });
      });
    });

    it('조회 응답: 같은 주문 다른 상자 기록은 상한까지 싣고, 넘으면 가장 늦은 것만 남기며 넘쳤다고 표시한다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouseId, holderId } = await consignment(tx);
        const box = await seedBox(tx, warehouseId, holderId, holderId);
        await dispatch(tx, box.shipmentId);
        const ctx = { warehouseId, holderId, salesOrderId: box.salesOrderId };
        const others: { shipmentId: string; trackingNo: string }[] = [];
        for (let i = 0; i < SAME_ORDER_HANDOVER_LIMIT; i++) {
          others.push(await sameOrderBoxRecordedAt(tx, ctx, new Date(Date.UTC(2026, 0, 5, 3, i))));
        }
        const mine = async () =>
          (await reader(tx).forHolder(holderId, recent(), tx)).shipments.find((s) => s.shipmentId === box.shipmentId);

        const atLimit = await mine();
        expect(atLimit?.sameOrderHandovers.map((h) => h.trackingNo)).toEqual(others.map((o) => o.trackingNo));
        expect(atLimit?.sameOrderHandoversTruncated).toBe(false);

        for (let i = 0; i < 2; i++) {
          others.push(await sameOrderBoxRecordedAt(tx, ctx, new Date(Date.UTC(2026, 0, 5, 4, i))));
        }
        const over = await mine();
        // 가장 오래된 두 상자가 빠지고 늦은 10건이 알린 시각 순으로 남는다
        expect(over?.sameOrderHandovers.map((h) => h.trackingNo)).toEqual(others.slice(2).map((o) => o.trackingNo));
        expect(over?.sameOrderHandoversTruncated).toBe(true);
      });
    });

    it('조회 응답: 이 상자 자신의 기록이 그 주문에서 가장 늦어도, 빠진 자리만큼 다른 상자 기록을 더 읽어 넘침을 놓치지 않는다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouseId, holderId } = await consignment(tx);
        const box = await seedBox(tx, warehouseId, holderId, holderId);
        const own = await dispatch(tx, box.shipmentId);
        const ctx = { warehouseId, holderId, salesOrderId: box.salesOrderId };
        const others: { shipmentId: string; trackingNo: string }[] = [];
        for (let i = 0; i <= SAME_ORDER_HANDOVER_LIMIT; i++) {
          others.push(await sameOrderBoxRecordedAt(tx, ctx, new Date(Date.UTC(2026, 0, 5, 3, i))));
        }
        // 이 상자 자신의 번호를 가장 늦게 알린다 — 주문 순위 1등이지만 이 상자의 «다른 상자» 목록에는 들지 않는다
        await manager(tx).record(
          { holderId, dispatchAttemptIds: [own.attemptId], method: 'excel' },
          `k-${randomUUID()}`,
          actor,
          new Date(Date.UTC(2026, 0, 5, 5, 0)),
        );

        const out = await reader(tx).forHolder(holderId, recent(), tx);
        const mine = out.shipments.find((s) => s.shipmentId === box.shipmentId);
        expect(mine?.sameOrderHandovers.map((h) => h.trackingNo)).toEqual(others.slice(1).map((o) => o.trackingNo));
        expect(mine?.sameOrderHandoversTruncated).toBe(true);
      });
    });

    it('조회 응답: 다른 화주 상자의 최근 기록이 상한을 채워도, 이 화주의 오래된 기록이 밀리지 않고 넘침도 이 화주 기록으로만 센다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouseId, holderId } = await consignment(tx);
        const { holderId: otherHolderId } = await seedHolder(tx);
        const box = await seedBox(tx, warehouseId, holderId, holderId);
        await dispatch(tx, box.shipmentId);
        const ctx = { warehouseId, holderId, salesOrderId: box.salesOrderId };
        const mineOld = await sameOrderBoxRecordedAt(tx, ctx, new Date(Date.UTC(2026, 0, 5, 1, 0)));
        const theirs: { shipmentId: string; trackingNo: string }[] = [];
        for (let i = 0; i <= SAME_ORDER_HANDOVER_LIMIT; i++) {
          theirs.push(await sameOrderBoxRecordedAt(tx, ctx, new Date(Date.UTC(2026, 0, 5, 3, i)), otherHolderId));
        }
        const view = async () =>
          (await reader(tx).forHolder(holderId, recent(), tx)).shipments.find((s) => s.shipmentId === box.shipmentId);
        const theirNos = new Set(theirs.map((t) => t.trackingNo));

        // 다른 화주 11건 + 이 화주 1건 → 이 화주 1건만, 넘침 없음
        const one = await view();
        expect(one?.sameOrderHandovers.map((h) => h.trackingNo)).toEqual([mineOld.trackingNo]);
        expect(one?.sameOrderHandoversTruncated).toBe(false);

        // 이 화주 기록이 11건이 되면 가장 늦은 10건과 넘침 — 다른 화주 기록은 끝까지 섞이지 않는다
        const mine = [mineOld];
        for (let i = 1; i <= SAME_ORDER_HANDOVER_LIMIT; i++) {
          mine.push(await sameOrderBoxRecordedAt(tx, ctx, new Date(Date.UTC(2026, 0, 5, 1, i))));
        }
        const eleven = await view();
        expect(eleven?.sameOrderHandovers.map((h) => h.trackingNo)).toEqual(mine.slice(1).map((m) => m.trackingNo));
        expect(eleven?.sameOrderHandoversTruncated).toBe(true);
        expect(eleven?.sameOrderHandovers.some((h) => theirNos.has(h.trackingNo))).toBe(false);
      });
    });
  });
});
