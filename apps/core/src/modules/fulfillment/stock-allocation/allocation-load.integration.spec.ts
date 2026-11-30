import { randomUUID } from 'crypto';
import { writeFileSync } from 'fs';
import { eq, sql } from 'drizzle-orm';
import { drizzle, PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as postgres from 'postgres';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { makeInboundService } from '../../inventory/inbound/services/__fixtures__/inbound-harness';
import { makeDb, makeDbService, onHand, wireLogistics, Wired } from '../services/__support__';
import * as reservationModule from '../services/shipment-reservation.service';
import { ShipmentReservationService } from '../services/shipment-reservation.service';
import { FulfillmentInvariantService } from '../services/fulfillment-invariant.service';
import * as inputsModule from './allocation-inputs.reader';
import { readAllocationInputs, readCurrentAllocation, readPinnedQty, StockKey } from './allocation-inputs.reader';
import { StockAllocationBusyError } from './allocation-locks';
import { StockAllocationSettler } from './allocation-settler';
import { StockAllocationJudge } from './stock-allocation.judge';
import { MetricsService } from '../../inventory/shared/services/metrics.service';
import { LoadKeys, purgeLoadData, seedLines, seedLoadKeys, seedOnHand, tableRowCounts } from './__support__/load-seed';
import { OpOutcome, SCENARIO_OPS, ScenarioOp, ScenarioOpName } from './__support__/scenario-ops';
import { assertAllocationHolds } from './__support__/scenario-invariants';
import { attempt, Attempt, describeError, loadBoxes, seedScenarioWorld } from './__support__/scenario-world';
import { intBetween, pickAny, pickOne, randomOf } from './__support__/seeded-random';

/**
 * 재고 배정 부하·동시성 측정 (설계 «재야 할 것», 계획 Task 16) — 통과 기준을 단언하고 잰 값을 표로 남긴다.
 *
 * | # | 무엇을 | 크기 | 기준 |
 * | L1 | 한 트랜잭션에 SKU 300종이 들어오는 입고(SKU 마다 +10, 판단용으로 +1·+3 도), SKU 마다 기다리는 줄 20개 | 줄 6,000 | 5초 안. 잠근 상자 수·걸음별 몫을 적는다 |
 * | L2 | 기다리는 줄 500개인 SKU 하나에 재고 +50 | 줄 500 | 1초 안. 잠근 상자 ≤ 받는 줄 수 + 10 |
 * | L3 | 같은 SKU 에서 순서가 맨 앞인 줄 하나를 보류로 | 줄 500 | 1초 안 |
 * | L4 | 입력 읽기(키 300 / 키 없음)·지금 배정 읽기의 EXPLAIN (ANALYZE, BUFFERS) | 수요 줄 20,000·예약 행 약 200,000 | 각 500ms 안, stock_reservations 순차 훑기 없음 |
 * | L5 | 연결 8개가 60초 동안 무작위 명령을 SKU 5종에 몰아 돌린다 | — | 5초 넘게 기다린 명령 0, 도메인 거절·BUSY·교착(40P01, HTTP 로는 409) 이 아닌 예외 0, 끝에 판정 차이 0·떠돌이 0·재고 일관, BUSY + 교착 ≤ 5% |
 * | L6 | 테넌트 DB 하나 통째로 맞추기 — 키마다 트랜잭션 하나 | 키 5,000 | 5분 안 |
 * | L7 | L1 과 같은 입고(SKU 300종, +10)인데 기다리는 줄이 없다 | 줄 0 | 기준 없음(보고만). 걸음별 몫·호출 수 |
 *
 * 커밋하는 대량 데이터를 쓴다 — `REQUIRE_ALLOC_LOAD=1` 이고 DB 이름에 `scratch` 가 든 `DATABASE_URL` 에서만 돈다(접속 뒤
 * current_database() 로 다시 확인한다). 만든 행은 `afterAll` 이 뿌리(창고·보관 주체·판매주문·배송 프로필)에서 외래 키를 거꾸로 따라 지우고,
 * 표마다 행 수가 처음과 다른 것을 로그로 남긴다(빈 목록이어야 한다). 시간은 «이 머신»의 값이다 — 보고에 머신·Postgres 설정을 함께 적는다.
 *
 * 실행: REQUIRE_ALLOC_LOAD=1 DATABASE_URL=postgresql://…/core_alloc_load_scratch \
 *   npx jest --runInBand --runTestsByPath apps/core/src/modules/fulfillment/stock-allocation/allocation-load.integration.spec.ts
 * `ALLOC_LOAD_REPORT=<파일>` 을 주면 잰 값을 JSON 으로 쓴다.
 */
const DATABASE_URL = process.env.DATABASE_URL;
function databaseName(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
  } catch {
    return '';
  }
}
const ENABLED =
  process.env.REQUIRE_ALLOC_LOAD === '1' && !!DATABASE_URL && databaseName(DATABASE_URL).includes('scratch');
const describeLoad = ENABLED ? describe : describe.skip;

const L5_CONNECTIONS = 8;
const L5_SECONDS = 60;

interface Measured {
  id: string;
  what: string;
  size: string;
  limit: string;
  measured: string;
  pass: boolean;
  detail?: unknown;
}

/** 맞추기의 잠금 절차가 잠근 출고주문 항목 — 그 묶음 잠금 함수의 반환값을 모은다(운영 코드에 계측을 넣지 않는다) */
function watchLockedItems() {
  const locked = new Set<string>();
  const original = reservationModule.lockShipmentConnectedComponentGraph;
  const spy = jest
    .spyOn(reservationModule, 'lockShipmentConnectedComponentGraph')
    .mockImplementation(async (tx: DbTx, seeds: readonly string[]) => {
      const started = process.hrtime.bigint();
      const ids = await original(tx, seeds);
      lockMs += elapsedMs(started);
      lockCalls += 1;
      for (const id of ids) locked.add(id);
      return ids;
    });
  let lockMs = 0;
  let lockCalls = 0;
  return {
    locked,
    lockShare: (): Share => ({ calls: lockCalls, ms: lockMs }),
    restore: () => spy.mockRestore(),
  };
}

/** 몫을 잴 걸음 — 부르는 횟수와 누적 시간(겹치는 걸음은 따로 센다: 뒤처리 = 투영 + 불변식) */
type Share = { calls: number; ms: number };

/**
 * L1 의 프로파일 — 맞추기 안의 걸음마다 누적 시간을 잰다. 프로토타입·모듈 내보내기를 감싸 시간만 더한다(운영 코드에 계측 없음).
 * 감싼 비용(호출마다 수 마이크로초)이 잰 시간에 든다.
 */
function watchShares() {
  const shares: Record<string, Share> = {};
  const spies: jest.SpyInstance[] = [];
  const timed = <T extends object>(target: T, method: keyof T & string, label: string) => {
    const original = target[method] as unknown as (...args: unknown[]) => Promise<unknown>;
    spies.push(
      jest.spyOn(target, method as never).mockImplementation(async function (this: unknown, ...args: unknown[]) {
        const started = process.hrtime.bigint();
        try {
          const value: unknown = await original.apply(this, args);
          return value;
        } finally {
          const share = (shares[label] ??= { calls: 0, ms: 0 });
          share.calls += 1;
          share.ms += elapsedMs(started);
        }
      } as never),
    );
  };
  timed(StockAllocationSettler.prototype, 'settle', '맞추기 전체(settle)');
  timed(ShipmentReservationService.prototype, 'syncReservationProjection', '뒤처리 — 투영(syncReservationProjection)');
  // Task 3 부터 맞추기는 복수형을 부른다 — 단수형만 재면 투영 몫이 보고서에서 사라진다. recomputeMany 는 안에서 syncReservationProjections 를 부르므로 겹쳐 잰다
  timed(
    ShipmentReservationService.prototype,
    'syncReservationProjections',
    '뒤처리 — 투영 여러 상자(syncReservationProjections)',
  );
  timed(ShipmentReservationService.prototype, 'recomputeMany', '뒤처리 — 다시 계산 여러 상자(recomputeMany)');
  timed(FulfillmentInvariantService.prototype, 'assertFulfillmentOrders', '뒤처리 — 불변식(assertFulfillmentOrders)');
  timed(ShipmentReservationService.prototype, 'bumpReservationVersions', '버전(bumpReservationVersions)');
  timed(inputsModule, 'readAllocationInputs', '입력 읽기(readAllocationInputs)');
  timed(inputsModule, 'readCurrentAllocation', '지금 배정 읽기(readCurrentAllocation)');
  return {
    shares,
    restore: () => {
      for (const spy of spies) spy.mockRestore();
    },
  };
}

/** 멱등 키를 만들고 지울 목록에 적는다 */
function keyFor(keys: string[]): string {
  const key = randomUUID();
  keys.push(key);
  return key;
}

const elapsedMs = (started: bigint) => Number(process.hrtime.bigint() - started) / 1e6;

describeLoad('재고 배정 부하·동시성 측정 (스크래치 DB 전용)', () => {
  jest.setTimeout(1_800_000);
  let main: ReturnType<typeof makeDb>;
  let wired: Wired;
  let settler: StockAllocationSettler;
  let judge: StockAllocationJudge;
  const results: Measured[] = [];
  const roots = {
    warehouses: [] as string[],
    holders: [] as string[],
    sales_orders: [] as string[],
    delivery_profiles: [] as string[],
    actorIds: [] as string[],
    idempotencyKeys: [] as string[],
  };
  let countsBefore: Map<string, number>;

  const commit = <T>(fn: (tx: DbTx) => Promise<T>) => main.db.transaction((tx) => fn(tx as unknown as DbTx));
  const keyOf = (keys: LoadKeys, skuId: string): StockKey => ({ warehouseId: keys.warehouseId, skuId });

  async function newKeys(count: number): Promise<LoadKeys> {
    const keys = await commit((tx) => seedLoadKeys(tx, count));
    roots.warehouses.push(keys.warehouseId);
    roots.holders.push(keys.holderId);
    return keys;
  }

  async function boxesOf(itemIds: ReadonlySet<string>): Promise<number> {
    if (itemIds.size === 0) return 0;
    const [{ n }] = (await main.db.execute(sql`
      SELECT count(DISTINCT shipment_id)::int AS n FROM shipment_lines
       WHERE fulfillment_order_item_id = ANY(${`{${[...itemIds].join(',')}}`}::uuid[])
    `)) as unknown as Array<{ n: number }>;
    return n;
  }

  async function confirmedOn(lineIds: readonly string[]): Promise<Map<string, number>> {
    const rows = (await main.db.execute(sql`
      SELECT shipment_line_id AS line_id, SUM(quantity)::int AS qty FROM stock_reservations
       WHERE status = 'confirmed' AND shipment_line_id = ANY(${`{${lineIds.join(',')}}`}::uuid[])
       GROUP BY shipment_line_id
    `)) as unknown as Array<{ line_id: string; qty: number }>;
    return new Map(rows.map((row) => [row.line_id, row.qty]));
  }

  async function driftOf(keys: readonly StockKey[]) {
    return commit((tx) => judge.judgeIn(tx, keys));
  }

  beforeAll(async () => {
    main = makeDb(DATABASE_URL as string);
    const [{ name }] = await main.sql<{ name: string }[]>`select current_database() as name`;
    if (!name.includes('scratch')) throw new Error(`스크래치 DB 가 아니다: ${name}`);
    const dbService = makeDbService(main.db);
    wired = wireLogistics(dbService, 'v2');
    settler = wired.allocationSettler;
    judge = new StockAllocationJudge(dbService, {
      setStockAllocationDrift: () => undefined,
    } as unknown as MetricsService);
    countsBefore = await commit((tx) => tableRowCounts(tx));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    try {
      const report = results.map((row) => ({ ...row }));
      console.log(
        [
          '| # | 무엇을 | 크기 | 기준 | 잰 값 | 통과 |',
          '|---|---|---|---|---|---|',
          ...report.map(
            (row) =>
              `| ${row.id} | ${row.what} | ${row.size} | ${row.limit} | ${row.measured} | ${row.pass ? '✓' : '✗'} |`,
          ),
          '',
          JSON.stringify(
            report.map(({ id, detail }) => ({ id, detail })),
            null,
            2,
          ),
        ].join('\n'),
      );
      if (process.env.ALLOC_LOAD_REPORT) writeFileSync(process.env.ALLOC_LOAD_REPORT, JSON.stringify(report, null, 2));
      if (main) {
        await commit((tx) => purgeLoadData(tx, roots));
        const after = await commit((tx) => tableRowCounts(tx));
        const leftovers = [...after].filter(([table, n]) => n !== (countsBefore.get(table) ?? 0));
        console.log(
          `지운 뒤 행 수가 처음과 다른 표: ${JSON.stringify(leftovers.map(([t, n]) => [t, countsBefore.get(t), n]))}`,
        );
      }
    } finally {
      await main?.sql.end();
    }
  });

  /**
   * L1 — 같은 SKU 300종 입고에서 «배정이 바뀌는 상자 수»만 바꿔 잰다(SKU 마다 +1·+3·+10 → 상자 300·900·3,000).
   * 기준(5초)의 대상은 +10 이고, 앞의 둘은 비용이 바뀌는 상자 수에 비례하는지 보는 판단용 숫자다(같은 기준으로 표시).
   */
  it.each([1, 3, 10])(
    'L1 — 한 트랜잭션에 SKU 300종 입고(SKU 마다 +%i), SKU 마다 기다리는 줄 20개 (5초 안)',
    async (perSku) => {
      const keys = await newKeys(300);
      const lines = await commit((tx) =>
        seedLines(tx, keys, keys.skuIds, { linesPerSku: 20, discoveredFrom: new Date('2026-01-01T00:00:00Z') }),
      );
      await main.sql`ANALYZE`;
      const watch = watchLockedItems();
      const profile = watchShares();

      const started = process.hrtime.bigint();
      await makeInboundService(main.db).simpleInbound({
        warehouseId: keys.warehouseId,
        items: keys.skuIds.map((skuId) => ({ skuId, quantity: perSku })),
        idempotencyKey: keyFor(roots.idempotencyKeys),
      });
      const ms = elapsedMs(started);
      profile.restore();
      watch.restore();

      const confirmed = await confirmedOn(lines.map((line) => line.lineId));
      const lockedBoxes = await boxesOf(watch.locked);
      const drift = await driftOf(keys.skuIds.map((skuId) => keyOf(keys, skuId)));
      const shares = { ...profile.shares, '묶음 잠금(lockShipmentConnectedComponentGraph)': watch.lockShare() };
      results.push({
        id: perSku === 10 ? 'L1' : `L1(+${perSku})`,
        what: `한 트랜잭션에 SKU 300종 입고(SKU 마다 +${perSku}), SKU 마다 기다리는 줄 20개`,
        size: `줄 ${lines.length}, 받는 상자 ${300 * perSku}`,
        limit: '5초 안',
        measured: `${ms.toFixed(0)}ms(상자당 ${(ms / (300 * perSku)).toFixed(1)}ms), 잠근 상자 ${lockedBoxes}`,
        pass: ms < 5000,
        detail: {
          ms,
          lockedBoxes,
          lockedItems: watch.locked.size,
          receivedLines: confirmed.size,
          drift,
          shares: Object.fromEntries(
            Object.entries(shares).map(([label, share]) => [label, { calls: share.calls, ms: Math.round(share.ms) }]),
          ),
        },
      });

      expect(confirmed.size).toBe(300 * perSku);
      expect(drift).toMatchObject({ driftedLines: 0, strayReservations: 0 });
      expect(ms).toBeLessThan(5000);
    },
  );

  let l2: { keys: LoadKeys; lines: Awaited<ReturnType<typeof seedLines>> };

  it('L2 — 기다리는 줄 500개인 SKU 하나에 재고 +50 (1초 안, 잠근 상자 ≤ 60)', async () => {
    const keys = await newKeys(1);
    const lines = await commit((tx) =>
      seedLines(tx, keys, keys.skuIds, { linesPerSku: 500, discoveredFrom: new Date('2026-01-01T00:00:00Z') }),
    );
    l2 = { keys, lines };
    await main.sql`ANALYZE`;
    const watch = watchLockedItems();

    const started = process.hrtime.bigint();
    await makeInboundService(main.db).simpleInbound({
      warehouseId: keys.warehouseId,
      items: [{ skuId: keys.skuIds[0], quantity: 50 }],
      idempotencyKey: keyFor(roots.idempotencyKeys),
    });
    const ms = elapsedMs(started);
    watch.restore();

    const confirmed = await confirmedOn(lines.map((line) => line.lineId));
    const lockedBoxes = await boxesOf(watch.locked);
    results.push({
      id: 'L2',
      what: '기다리는 줄 500개인 SKU 하나에 재고 +50',
      size: '줄 500',
      limit: '1초 안, 잠근 상자 ≤ 60',
      measured: `${ms.toFixed(0)}ms, 잠근 상자 ${lockedBoxes}`,
      pass: ms < 1000 && lockedBoxes <= 60,
      detail: { ms, lockedBoxes, receivedLines: confirmed.size },
    });

    // 발견 순으로 앞 50 줄이 받는다
    expect([...confirmed.keys()].sort()).toEqual(
      lines
        .slice(0, 50)
        .map((line) => line.lineId)
        .sort(),
    );
    expect(lockedBoxes).toBeLessThanOrEqual(60);
    expect(ms).toBeLessThan(1000);
  });

  it('L3 — 같은 SKU 에서 순서가 맨 앞인 줄 하나를 보류로 (1초 안)', async () => {
    const { keys, lines } = l2;
    const [first] = lines;
    const watch = watchLockedItems();

    const started = process.hrtime.bigint();
    await commit(async (tx) => {
      await tx
        .update(wmsTables.fulfillmentOrderItems)
        .set({ allocationTier: 'hold' })
        .where(eq(wmsTables.fulfillmentOrderItems.id, first.itemId));
      await settler.settle([keyOf(keys, keys.skuIds[0])], { kind: 'tier-change', changeId: randomUUID() }, tx);
    });
    const ms = elapsedMs(started);
    watch.restore();

    const confirmed = await confirmedOn(lines.map((line) => line.lineId));
    const lockedBoxes = await boxesOf(watch.locked);
    results.push({
      id: 'L3',
      what: '같은 SKU 에서 순서가 맨 앞인 줄 하나를 보류로(순위 쓰기 + 맞추기)',
      size: '줄 500',
      limit: '1초 안',
      measured: `${ms.toFixed(0)}ms, 잠근 상자 ${lockedBoxes}`,
      pass: ms < 1000,
      detail: { ms, lockedBoxes },
    });

    // 맨 앞 줄이 놓고 51번째 줄이 받는다
    expect(confirmed.has(first.lineId)).toBe(false);
    expect(confirmed.get(lines[50].lineId)).toBe(1);
    expect(confirmed.size).toBe(50);
    expect(ms).toBeLessThan(1000);
  });

  it('L4 — 입력 읽기·지금 배정 읽기의 EXPLAIN (각 500ms 안, stock_reservations 순차 훑기 없음)', async () => {
    const keys = await newKeys(1000);
    const from = new Date('2026-01-01T00:00:00Z');
    await commit(async (tx) => {
      // 수요 줄 20,000 — 키마다 앞 10 줄은 받았고 뒤 10 줄은 기다린다
      await seedLines(tx, keys, keys.skuIds, {
        linesPerSku: 10,
        discoveredFrom: from,
        reservations: { confirmed: true },
      });
      await seedLines(tx, keys, keys.skuIds, { linesPerSku: 10, discoveredFrom: new Date('2026-01-02T00:00:00Z') });
      // 작업 중(planned) 2,000 — 고정분
      await seedLines(tx, keys, keys.skuIds, {
        linesPerSku: 2,
        status: 'planned',
        discoveredFrom: from,
        reservations: { confirmed: true },
      });
      // 출고된 상자 95,000 — 줄마다 놓은 예약 2 행(출고 소모·옛 해제의 흔적) = 190,000
      await seedLines(tx, keys, keys.skuIds, {
        linesPerSku: 95,
        status: 'shipped',
        discoveredFrom: new Date('2025-06-01T00:00:00Z'),
        reservations: { released: 2 },
      });
      await seedOnHand(tx, keys, keys.skuIds, 12);
    });
    await main.sql`ANALYZE`;
    const [{ reservations, released, demand }] = await main.sql<
      { reservations: number; released: number; demand: number }[]
    >`
      SELECT (SELECT count(*)::int FROM stock_reservations) AS reservations,
             (SELECT count(*)::int FROM stock_reservations WHERE status = 'released') AS released,
             (SELECT count(*)::int FROM shipment_lines l JOIN shipments s ON s.id = l.shipment_id WHERE s.status = 'draft') AS demand`;

    const captured: Array<{ query: string; params: unknown[] }> = [];
    const capturing = drizzle(main.sql, {
      schema: wmsSchema,
      logger: { logQuery: (query, params) => captured.push({ query, params }) },
    });
    const explain = async (name: string, read: (tx: DbTx) => Promise<unknown>) => {
      captured.length = 0;
      const started = process.hrtime.bigint();
      await capturing.transaction((tx) => read(tx as unknown as DbTx).then(() => undefined));
      const wallMs = elapsedMs(started);
      const queries = captured.filter((entry) => !/^(begin|commit|rollback)/i.test(entry.query.trim()));
      const plans: Array<{ executionMs: number; seqScans: string[]; firstLine: string }> = [];
      // 잡은 문장을 한 트랜잭션에서 차례로 다시 낸다 — 읽기는 EXPLAIN ANALYZE 로, `SET LOCAL`(키 없는 읽기의 jit 끄기)은 그대로
      // 실행해 뒤 읽기의 계획에 먹게 한다
      await main.sql.begin(async (session) => {
        for (const { query, params } of queries) {
          if (/^set\s/i.test(query.trim())) {
            await session.unsafe(query, params as never[]);
            continue;
          }
          const [row] = await session.unsafe(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query}`, params as never[]);
          const plan = (row as Record<string, Array<{ Plan: PlanNode; 'Execution Time': number }>>)['QUERY PLAN'][0];
          plans.push({
            executionMs: plan['Execution Time'],
            seqScans: seqScansOf(plan.Plan),
            firstLine: query.replace(/\s+/g, ' ').trim().slice(0, 80),
          });
        }
      });
      const executionMs = plans.reduce((total, plan) => total + plan.executionMs, 0);
      const seqOnReservations = plans
        .flatMap((plan) => plan.seqScans)
        .filter((table) => table === 'stock_reservations');
      return { name, wallMs, executionMs, queries: plans.length, seqOnReservations: seqOnReservations.length, plans };
    };

    const keys300 = keys.skuIds.slice(0, 300).map((skuId) => keyOf(keys, skuId));
    const measured = [
      await explain('readAllocationInputs(키 300)', (tx) => readAllocationInputs(tx, keys300)),
      await explain('readAllocationInputs(키 없음)', (tx) => readAllocationInputs(tx)),
      await explain('readCurrentAllocation(키 300)', (tx) => readCurrentAllocation(tx, keys300)),
      await explain('readCurrentAllocation(키 없음)', (tx) => readCurrentAllocation(tx)),
    ];
    for (const entry of measured) {
      results.push({
        id: 'L4',
        what: entry.name,
        size: `수요 줄 ${demand}·예약 행 ${reservations}(released ${released})`,
        limit: '500ms 안, stock_reservations 순차 훑기 없음',
        measured: `실행 ${entry.executionMs.toFixed(1)}ms(쿼리 ${entry.queries}개, 호출 ${entry.wallMs.toFixed(0)}ms), 순차 훑기 ${entry.seqOnReservations}`,
        pass: entry.executionMs < 500 && entry.seqOnReservations === 0,
        detail: entry.plans,
      });
    }

    expect(demand).toBeGreaterThanOrEqual(20_000);
    expect(reservations).toBeGreaterThanOrEqual(200_000);
    for (const entry of measured) {
      expect({ name: entry.name, seqOnReservations: entry.seqOnReservations }).toEqual({
        name: entry.name,
        seqOnReservations: 0,
      });
      expect({ name: entry.name, fast: entry.executionMs < 500 }).toEqual({ name: entry.name, fast: true });
    }
  });

  it('L6 — 키 5,000 을 키마다 트랜잭션 하나로 맞춘다 (5분 안)', async () => {
    const keys = await newKeys(5000);
    await commit(async (tx) => {
      // 첫 맞추기 꼴 — 재고 1 이 있는데 예약이 없다. 키마다 앞 줄 하나가 받는다
      await seedLines(tx, keys, keys.skuIds, { linesPerSku: 2, discoveredFrom: new Date('2026-01-01T00:00:00Z') });
      await seedOnHand(tx, keys, keys.skuIds, 1);
    });
    await main.sql`ANALYZE`;
    const runId = randomUUID();
    const watch = watchLockedItems();
    const profile = watchShares();

    const started = process.hrtime.bigint();
    let changed = 0;
    for (const skuId of keys.skuIds) {
      const result = await commit((tx) => settler.settle([keyOf(keys, skuId)], { kind: 'bulk', runId }, tx));
      changed += result.changed.length;
    }
    const ms = elapsedMs(started);
    profile.restore();
    watch.restore();
    const shares = { ...profile.shares, '묶음 잠금(lockShipmentConnectedComponentGraph)': watch.lockShare() };

    // 키 5,000 을 목록으로 넘기면 판정 쿼리의 (창고, SKU) IN 목록이 수십 초 걸린다 — 키 없이 DB 전체를 잰다(앞 측정의 세계도 맞아 있어야 한다)
    const drift = await commit((tx) => judge.judgeIn(tx));
    results.push({
      id: 'L6',
      what: '테넌트 DB 하나 통째로 맞추기 — 키마다 트랜잭션 하나(settleAll 본체 꼴)',
      size: '키 5,000(키마다 줄 2, 재고 1)',
      limit: '5분 안',
      measured: `${(ms / 1000).toFixed(1)}초(키당 ${(ms / keys.skuIds.length).toFixed(1)}ms), 바뀐 줄 ${changed}`,
      pass: ms < 300_000,
      detail: {
        ms,
        changed,
        drift,
        shares: Object.fromEntries(
          Object.entries(shares).map(([label, share]) => [label, { calls: share.calls, ms: Math.round(share.ms) }]),
        ),
      },
    });

    expect(changed).toBe(5000);
    expect(drift).toMatchObject({ driftedLines: 0, strayReservations: 0 });
    expect(ms).toBeLessThan(300_000);
  });

  /**
   * L7 — L1 과 같은 입고인데 기다리는 줄이 없다(바꿀 것이 없는 원장 명령). 기준 없는 보고 케이스 — 원장 경로가 «바꿀 것이 없을 때»
   * 쓰는 비용(키마다 맞추기의 어림·잠금 아래 읽기)을 걸음별 몫과 호출 수로 남긴다.
   */
  it('L7 — 기다리는 줄이 없는 SKU 300종을 한 트랜잭션에 입고 (보고만)', async () => {
    const keys = await newKeys(300);
    await main.sql`ANALYZE`;
    const watch = watchLockedItems();
    const profile = watchShares();

    const started = process.hrtime.bigint();
    await makeInboundService(main.db).simpleInbound({
      warehouseId: keys.warehouseId,
      items: keys.skuIds.map((skuId) => ({ skuId, quantity: 10 })),
      idempotencyKey: keyFor(roots.idempotencyKeys),
    });
    const ms = elapsedMs(started);
    profile.restore();
    watch.restore();

    const drift = await driftOf(keys.skuIds.map((skuId) => keyOf(keys, skuId)));
    const shares = { ...profile.shares, '묶음 잠금(lockShipmentConnectedComponentGraph)': watch.lockShare() };
    results.push({
      id: 'L7',
      what: '기다리는 줄이 없는 SKU 300종을 한 트랜잭션에 입고(SKU 마다 +10)',
      size: '줄 0, 받는 SKU 300',
      limit: '기준 없음(보고)',
      measured: `${ms.toFixed(0)}ms(SKU당 ${(ms / 300).toFixed(1)}ms)`,
      pass: true,
      detail: {
        ms,
        drift,
        shares: Object.fromEntries(
          Object.entries(shares).map(([label, share]) => [label, { calls: share.calls, ms: Math.round(share.ms) }]),
        ),
      },
    });

    expect(drift).toMatchObject({ driftedLines: 0, strayReservations: 0 });
  });

  it('L5 — 연결 8개가 60초 동안 무작위 명령을 SKU 5종에 몰아 돌린다', async () => {
    const pool = postgres(DATABASE_URL as string, { max: L5_CONNECTIONS + 1 });
    const poolDb: PostgresJsDatabase<typeof wmsSchema> = drizzle(pool, { schema: wmsSchema });
    try {
      const world = await poolDb.transaction((tx) =>
        seedScenarioWorld(tx as unknown as DbTx, randomOf(5_000), { skuCount: 5, stock: [6, 14], orders: [24, 30] }),
      );
      roots.warehouses.push(world.warehouseId);
      roots.holders.push(world.holderId);
      roots.delivery_profiles.push(world.profileId);
      roots.actorIds.push(world.actor.id);

      const ops = L5_OPS;
      const tally = new Map<string, Record<Kind, number>>();
      const durations: Array<{ op: string; ms: number; kind: Kind }> = [];
      const errorSamples: string[] = [];
      const deadline = Date.now() + L5_SECONDS * 1000;

      const worker = async (index: number) => {
        const random = randomOf(7_000 + index);
        while (Date.now() < deadline) {
          const op = pickAny(ops, random);
          const started = process.hrtime.bigint();
          let kind: Kind;
          try {
            const outcome = await poolDb.transaction(async (rawTx) => {
              const tx = rawTx as unknown as DbTx;
              // 멈춰 선 명령이 측정을 끝없이 붙잡지 않게 — 걸리면 500 으로 센다
              await tx.execute(sql`SET LOCAL lock_timeout = '20s'`);
              return op.run(tx, world, random);
            });
            kind = !outcome.ran ? 'notRun' : outcome.rejection !== undefined ? 'rejected' : 'applied';
          } catch (error) {
            if (isBusy(error)) kind = error.busyReason === 'lock-attempts' ? 'busyLockAttempts' : 'busy';
            // 교착 피해자 — HTTP 로는 전역 필터가 409 DEADLOCK_RETRY 로 답한다(다시 시도하면 되는 요청)
            else if (pgCodeOf(error) === DEADLOCK_DETECTED) kind = 'deadlock';
            else {
              kind = 'error';
              if (errorSamples.length < 20)
                errorSamples.push(`${op.name} [${pgCodeOf(error) ?? '-'}]: ${describeError(error)}`);
            }
          }
          const ms = elapsedMs(started);
          durations.push({ op: op.name, ms, kind });
          const entry = tally.get(op.name) ?? {
            applied: 0,
            rejected: 0,
            notRun: 0,
            busy: 0,
            busyLockAttempts: 0,
            deadlock: 0,
            error: 0,
          };
          entry[kind] += 1;
          tally.set(op.name, entry);
        }
      };
      await Promise.all(Array.from({ length: L5_CONNECTIONS }, (_, index) => worker(index)));

      // 세계의 판매주문은 order 동작이 늘린다 — 지울 뿌리
      roots.sales_orders.push(...world.orders.map((order) => order.salesOrderId));

      let finalCheck = 'ok';
      try {
        await poolDb.transaction((tx) => assertAllocationHolds(tx as unknown as DbTx, world, new Map(), 'L5 끝'));
      } catch (error) {
        finalCheck = describeError(error);
      }
      const total = durations.length;
      const busyDeadlock = durations.filter((entry) => entry.kind === 'busy').length;
      const busyLockAttempts = durations.filter((entry) => entry.kind === 'busyLockAttempts').length;
      const busy = busyDeadlock + busyLockAttempts;
      const deadlocks = durations.filter((entry) => entry.kind === 'deadlock').length;
      const errors = durations.filter((entry) => entry.kind === 'error').length;
      const slow = durations.filter((entry) => entry.ms > 5000);
      const longest = durations.reduce((max, entry) => (entry.ms > max.ms ? entry : max), durations[0]);
      const retryRate = (busy + deadlocks) / total;
      const percent = (count: number) => `${((count / total) * 100).toFixed(2)}%`;
      results.push({
        id: 'L5',
        what: `연결 ${L5_CONNECTIONS}개 × ${L5_SECONDS}초, SKU 5종, 명령 ${ops.map((op) => op.name).join('·')}`,
        size: `명령 ${total}`,
        limit:
          '5초 넘는 명령 0, 도메인 거절·BUSY·교착이 아닌 예외 0, 끝 판정 차이 0·떠돌이 0·재고 일관, BUSY + 교착 ≤ 5%',
        measured: `5초 넘는 명령 ${slow.length}, 그 밖의 예외 ${errors}, BUSY ${busy}(${percent(busy)}; 교착 ${busyDeadlock}·횟수 ${busyLockAttempts}) + 교착 ${deadlocks}(${percent(deadlocks)}) = ${(retryRate * 100).toFixed(2)}%, 가장 긴 명령 ${longest.op} ${longest.ms.toFixed(0)}ms, 끝 판정 ${finalCheck === 'ok' ? '통과' : '실패'}`,
        pass: slow.length === 0 && errors === 0 && finalCheck === 'ok' && retryRate <= 0.05,
        detail: {
          tally: Object.fromEntries(tally),
          busy,
          busyByReason: { deadlock: busyDeadlock, 'lock-attempts': busyLockAttempts },
          deadlocks,
          errorSamples,
          slowest: [...durations].sort((a, b) => b.ms - a.ms).slice(0, 10),
          finalCheck,
          p50: percentile(durations, 0.5),
          p95: percentile(durations, 0.95),
          p99: percentile(durations, 0.99),
        },
      });

      expect(finalCheck).toBe('ok');
      expect(errorSamples).toEqual([]);
      expect(slow.map((entry) => `${entry.op} ${entry.ms.toFixed(0)}ms`)).toEqual([]);
      expect(retryRate).toBeLessThanOrEqual(0.05);
    } finally {
      await pool.end();
    }
  });
});

type Kind = 'applied' | 'rejected' | 'notRun' | 'busy' | 'busyLockAttempts' | 'deadlock' | 'error';

interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  Plans?: PlanNode[];
}

function seqScansOf(node: PlanNode): string[] {
  const own = node['Node Type'] === 'Seq Scan' && node['Relation Name'] ? [node['Relation Name']] : [];
  return [...own, ...(node.Plans ?? []).flatMap(seqScansOf)];
}

function percentile(entries: ReadonlyArray<{ ms: number }>, p: number): number {
  const sorted = entries.map((entry) => entry.ms).sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0);
}

const DEADLOCK_DETECTED = '40P01';

/** 드라이버 오류 코드 — drizzle 이 드라이버 오류를 `cause` 로 감싼다 */
function pgCodeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const cause = 'cause' in error ? error.cause : undefined;
  if (typeof cause === 'object' && cause !== null && 'code' in cause) return String(cause.code);
  return 'code' in error ? String(error.code) : undefined;
}

/** 잠금을 다투다 진 명령 — 409 STOCK_ALLOCATION_BUSY */
function isBusy(error: unknown): error is StockAllocationBusyError {
  return error instanceof StockAllocationBusyError;
}

function outcomeOf(result: Attempt<unknown>): OpOutcome {
  return result.ok
    ? { ran: true, touchedShipmentIds: [] }
    : { ran: true, touchedShipmentIds: [], rejection: result.rejection };
}

const reused = (name: ScenarioOpName): ScenarioOp => {
  const op = SCENARIO_OPS.find((candidate) => candidate.name === name);
  if (!op) throw new Error(`시나리오 동작 ${name} 이 없다`);
  return op;
};

/**
 * L5 의 명령 — 주문·분할·plan·취소는 시나리오 검사의 동작을 그대로 쓴다(대상은 걸음마다 DB 에서 다시 고른다).
 * 입고·차감·순위는 기대(«거절될 까닭이 없다»·«이 갈래는 적용돼야 한다»)를 단언하지 않는 꼴로 다시 쓴다 — 여러 연결이 같은 SKU 를
 * 다투면 읽은 사실이 곧 낡아서, 한 연결의 기대가 동시성에서는 틀린다. 거절은 거절로 센다.
 */
const L5_OPS: ScenarioOp[] = [
  reused('order'),
  {
    name: 'receive',
    async run(tx, world, random) {
      const skuId = pickAny(world.skuIds, random);
      const quantity = intBetween(random, 1, 6);
      const result = await attempt(tx, (sp) =>
        world.services.on(sp).logistics.command.receive(
          {
            skuId,
            toWarehouseId: world.warehouseId,
            toLocationId: world.locationId,
            quantity,
            reason: 'load-receive',
            idempotencyKey: `load-receive-${randomUUID()}`,
          },
          sp,
        ),
      );
      return outcomeOf(result);
    },
  },
  {
    name: 'deduct',
    async run(tx, world, random) {
      const skuId = pickAny(world.skuIds, random);
      const room =
        (await onHand(tx, skuId, world.warehouseId)) -
        (await readPinnedQty(tx, { warehouseId: world.warehouseId, skuId }));
      if (room <= 0) return { ran: false, touchedShipmentIds: [] };
      const quantity = intBetween(random, 1, Math.min(3, room));
      const result = await attempt(tx, (sp) =>
        world.services.on(sp).logistics.command.adjustDown(
          {
            skuId,
            warehouseId: world.warehouseId,
            quantity,
            reason: 'load-deduct',
            idempotencyKey: `load-deduct-${randomUUID()}`,
          },
          sp,
        ),
      );
      return outcomeOf(result);
    },
  },
  {
    name: 'tier',
    async run(tx, world, random) {
      const line = pickOne(
        (await loadBoxes(tx, world)).flatMap((box) => box.lines),
        random,
      );
      if (!line) return { ran: false, touchedShipmentIds: [] };
      const next = pickAny(
        (['priority', 'normal', 'low', 'hold'] as const).filter((tier) => tier !== line.tier),
        random,
      );
      const result = await attempt(tx, async (sp) => {
        await sp
          .update(wmsTables.fulfillmentOrderItems)
          .set({ allocationTier: next })
          .where(eq(wmsTables.fulfillmentOrderItems.id, line.itemId));
        await world.services
          .on(sp)
          .settler.settle(
            [{ warehouseId: world.warehouseId, skuId: line.skuId }],
            { kind: 'tier-change', changeId: randomUUID() },
            sp,
          );
      });
      return outcomeOf(result);
    },
  },
  reused('split'),
  reused('plan'),
  reused('cancel-line'),
];
