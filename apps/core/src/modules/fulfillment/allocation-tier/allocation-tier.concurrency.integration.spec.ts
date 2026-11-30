import { ConflictError } from '@app/shared';
import { randomUUID } from 'crypto';
import { and, eq, sql } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { MetricsService } from '../../inventory/shared/services/metrics.service';
import { makeDb, makeDbService, wireLogistics, Wired } from '../services/__support__';
import { overlap } from '../services/__support__/committed-overlap';
import { addOrder, Box, seedWorld, World } from '../stock-allocation/__support__/allocation-world';
import { removeWorld } from '../stock-allocation/__support__/remove-world';
import { StockAllocationJudge } from '../stock-allocation/stock-allocation.judge';
import { wireAllocationTier } from './__support__/allocation-tier-wiring';
import { AllocationTierManager } from './allocation-tier.manager';
import { AllocationTierReader } from './allocation-tier.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

/** 멈춰 서지 않는다 = 이 안에 끝난다. 교착은 Postgres 가 deadlock_timeout(기본 1초) 뒤에 끊는다 */
const DEADLINE_MS = 10_000;

async function withinDeadline<T>(promise: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const stuck = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`멈춰 섰다 — ${DEADLINE_MS}ms 안에 끝나지 않았다`)), DEADLINE_MS);
  });
  try {
    return await Promise.race([promise, stuck]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 순위 명령의 동시성 — 두 연결이 같은 품절 SKU 를 다투는 두 주문을 같은 시점의 미리보기로 «동시에» 우선으로 올린다.
 * 다른 연결이 봐야 하므로 데이터를 커밋한다. `afterAll` 이 만든 창고에 딸린 행(순위 변경 기록 포함)을 지운다.
 */
describeIfDb('순위 명령 — 동시성 (DB integration)', () => {
  jest.setTimeout(60_000);
  let observer: ReturnType<typeof makeDb>;
  let wired: Wired;
  let reader: AllocationTierReader;
  let manager: AllocationTierManager;
  let judge: StockAllocationJudge;
  const actor = { id: randomUUID(), roles: ['master'] };
  const worlds: World[] = [];

  beforeAll(() => {
    observer = makeDb(DATABASE_URL as string);
    // 서비스는 늘 넘겨받은 트랜잭션으로 쓴다 — 어느 연결의 트랜잭션이든 그 연결에서 돈다
    const dbService = makeDbService(observer.db);
    wired = wireLogistics(dbService, 'v2');
    ({ reader, manager } = wireAllocationTier(dbService, wired.allocationSettler, wired.workflowGate));
    judge = new StockAllocationJudge(dbService, { setStockAllocationDrift: jest.fn() } as unknown as MetricsService);
  });

  afterAll(async () => {
    try {
      await observer.db.transaction(async (tx) => {
        for (const world of worlds) await removeWorld(tx as unknown as DbTx, world);
        await tx.execute(sql`DELETE FROM audit_logs WHERE user_id = ${actor.id}`);
      });
    } finally {
      await observer.sql.end();
    }
  });

  function seed<T>(fn: (tx: DbTx) => Promise<T>): Promise<T> {
    return observer.db.transaction((tx) => fn(tx as unknown as DbTx));
  }

  async function confirmedOf(box: Box): Promise<number> {
    const rows = await observer.db
      .select({ quantity: wmsTables.stockReservations.quantity })
      .from(wmsTables.stockReservations)
      .where(
        and(
          eq(wmsTables.stockReservations.shipmentLineId, box.lineId),
          eq(wmsTables.stockReservations.status, 'confirmed'),
        ),
      );
    return rows.reduce((sum, row) => sum + row.quantity, 0);
  }

  it('같은 품절 SKU 를 다투는 두 주문을 두 연결이 동시에 우선으로 올리면 하나만 적용되고 다른 하나는 409 다', async () => {
    // 재고 1 — 먼저 발견한 X 가 쥐고 A·B 는 기다린다. 둘 다 «우선으로 올리면 X 의 1 을 받는다»를 미리 봤다
    const { world, x, a, b } = await seed(async (tx) => {
      const world = await seedWorld(tx, 1);
      worlds.push(world);
      const x = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-01T00:00:00Z' });
      const a = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-02T00:00:00Z' });
      const b = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-03T00:00:00Z' });
      return { world, x, a, b };
    });
    const targetA = { fulfillmentOrderId: a.fulfillmentOrderId, tier: 'priority' as const };
    const targetB = { fulfillmentOrderId: b.fulfillmentOrderId, tier: 'priority' as const };
    const seenA = await observer.db.transaction((tx) => reader.preview(targetA, tx as unknown as DbTx));
    const seenB = await observer.db.transaction((tx) => reader.preview(targetB, tx as unknown as DbTx));
    expect([seenA.gains.length, seenA.losses.length, seenB.gains.length, seenB.losses.length]).toEqual([1, 1, 1, 1]);
    const reason = { reason: '급함', reasonCode: 'promised_next_arrival' };

    // A 가 먼저 잠그고 커밋 전에 멈춘다. B 는 같은 상자(X)·키를 잠그려다 A 뒤에서 기다리는 것을 확인한 뒤 A 를 커밋시킨다
    const { first, second } = await withinDeadline(
      overlap(
        observer,
        (tx) => manager.change({ ...targetA, ...reason, previewToken: seenA.token }, `tier-${randomUUID()}`, actor, tx),
        (tx) => manager.change({ ...targetB, ...reason, previewToken: seenB.token }, `tier-${randomUUID()}`, actor, tx),
      ),
    );

    expect(first).toMatchObject({ changedItems: 1 });
    if (second.ok) throw new Error('뒤의 것은 낡은 미리보기로 적용됐다');
    expect(second.error).toBeInstanceOf(ConflictError);
    expect(['ALLOCATION_TIER_PREVIEW_STALE', 'STOCK_ALLOCATION_BUSY']).toContain(
      (second.error as ConflictError).getErrorCode(),
    );
    expect([await confirmedOf(x), await confirmedOf(a), await confirmedOf(b)]).toEqual([0, 1, 0]);
    expect(await observer.db.transaction((tx) => judge.judgeIn(tx as unknown as DbTx, [world]))).toMatchObject({
      driftedLines: 0,
      strayReservations: 0,
    });
  });
});
