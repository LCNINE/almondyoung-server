import { createCheckpointsForTesting } from '@app/authorization';
import { outbox_events } from '@app/events';
import { ConflictError } from '@app/shared';
import { randomUUID } from 'crypto';
import { ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, inArray, SQL, sql } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { acquireStockAvailabilityLocks } from '../../inventory/shared/locks/stock-availability-lock';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { MetricsService } from '../../inventory/shared/services/metrics.service';
import { inRollbackTx, makeDb, makeDbService, wireLogistics, Wired } from '../services/__support__';
import { assembleBoxWithdrawal } from '../services/__support__/box-withdrawal-wiring';
import { overlap } from '../services/__support__/committed-overlap';
import { FulfillmentCommandService } from '../services/fulfillment-command.service';
import { FulfillmentInvariantService } from '../services/fulfillment-invariant.service';
import { FulfillmentWorkflowGate } from '../services/fulfillment-workflow-gate.service';
import { ShipmentPlanningService } from '../services/shipment-planning.service';
import * as reservationModule from '../services/shipment-reservation.service';
import { addOrder, addSku, addStock, Box, seedWorld, setDiscoveredAt, World } from './__support__/allocation-world';
import { StockKey } from './allocation-inputs.reader';
import { lockBoxesForStockChange, SETTLE_LOCK_ATTEMPTS, WidenLocks, withAllocationLocks } from './allocation-locks';
import { StockAllocationSettler } from './allocation-settler';
import { StockAllocationJudge } from './stock-allocation.judge';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

const BULK = { kind: 'bulk', runId: 'locks-spec' } as const;
/** 멈춰 서지 않는다 = 이 안에 끝난다. 교착은 Postgres 가 deadlock_timeout(기본 1초) 뒤에 끊는다 */
const DEADLINE_MS = 5_000;
const COMPLETE_RECIPIENT = {
  recipientName: 'Integration Tester',
  phone: '010-0000-0000',
  postalCode: '01234',
  roadAddress: 'Seoul test road 1',
  detailAddress: '101',
};

type Connection = ReturnType<typeof makeDb> & { pid: number };
type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

function valueOf<T>(settled: Settled<T>): T {
  if (!settled.ok) throw settled.error;
  return settled.value;
}

function errorOf<T>(settled: Settled<T>): unknown {
  if (settled.ok) throw new Error('거절될 줄 알았는데 끝났다');
  return settled.error;
}

function settledOf<T>(promise: Promise<T>): Promise<Settled<T>> {
  return promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
}

/** 열고 닫는 문 하나. */
function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

/** `DEADLINE_MS` 안에 끝나지 않으면 «멈춰 섰다»로 실패한다. */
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

function expectBusy(error: unknown): void {
  expect(error).toBeInstanceOf(ConflictError);
  expect((error as ConflictError).getErrorCode()).toBe('STOCK_ALLOCATION_BUSY');
  expect((error as ConflictError).getHttpStatus()).toBe(409);
}

/**
 * 재고 배정 잠금 절차(설계 §10)의 동시성 — 두 연결이 같은 상자·키를 다툰다.
 *
 * 다른 연결이 봐야 하므로 데이터를 커밋한다. 스펙마다 새 창고·SKU 를 만들고 `afterAll` 에서 그 창고에 딸린 행을 전부 지운다.
 * 겹침은 시간이 아니라 «상대가 Postgres 잠금에서 기다리는 것을 본 뒤» 푸는 문으로 만든다(`pg_blocking_pids`).
 */
describeIfDb('재고 배정 잠금 절차 — 동시성 (DB integration)', () => {
  jest.setTimeout(60_000);
  let observer: ReturnType<typeof makeDb>;
  let wired: Wired;
  let settler: StockAllocationSettler;
  let judge: StockAllocationJudge;
  let planning: ShipmentPlanningService;
  const actor = { id: randomUUID(), roles: ['master'] };
  const worlds: World[] = [];
  const profileIds: string[] = [];

  beforeAll(() => {
    observer = makeDb(DATABASE_URL as string);
    // 서비스는 늘 넘겨받은 트랜잭션으로 쓴다 — 어느 연결의 트랜잭션이든 그 연결에서 돈다
    const dbService = makeDbService(observer.db);
    wired = wireLogistics(dbService, 'v2');
    settler = wired.allocationSettler;
    judge = new StockAllocationJudge(dbService, { setStockAllocationDrift: jest.fn() } as unknown as MetricsService);
    planning = new ShipmentPlanningService(
      dbService,
      new FulfillmentCommandService(dbService),
      wired.shipmentReservations,
      new FulfillmentInvariantService(),
      new AuditService(dbService),
      new FulfillmentWorkflowGate(new ConfigService({ FULFILLMENT_WORKFLOW_MODE: 'v2' })),
      assembleBoxWithdrawal(dbService),
      createCheckpointsForTesting(),
      wired.allocationSettler,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    try {
      await observer.db.transaction(async (tx) => {
        for (const world of worlds) await removeWorld(tx as unknown as DbTx, world);
        for (const id of profileIds) await tx.execute(sql`DELETE FROM delivery_profiles WHERE id = ${id}::uuid`);
        await tx.execute(sql`DELETE FROM audit_logs WHERE user_id = ${actor.id}`);
      });
    } finally {
      await observer.sql.end();
    }
  });

  async function connect(): Promise<Connection> {
    const connection = makeDb(DATABASE_URL as string);
    const [{ pid }] = await connection.sql<{ pid: number }[]>`select pg_backend_pid()::int as pid`;
    return { ...connection, pid };
  }

  /** 잠금을 오래 기다리는 트랜잭션은 끝내 끊긴다 — 스펙이 실패해도 연결이 남지 않게. */
  function inTx<T>(connection: Connection, fn: (tx: DbTx) => Promise<T>): Promise<T> {
    return connection.db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as DbTx;
      await tx.execute(sql`SET LOCAL lock_timeout = '15s'`);
      return fn(tx);
    });
  }

  async function waitUntilBlocked(pid: number): Promise<void> {
    const deadline = Date.now() + DEADLINE_MS;
    while (Date.now() < deadline) {
      const [{ blocked }] = await observer.sql<
        { blocked: boolean }[]
      >`select cardinality(pg_blocking_pids(${pid}::int)) > 0 as blocked`;
      if (blocked) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`연결 ${pid} 가 잠금에서 기다리지 않았다`);
  }

  /** 커밋되는 준비 — 만든 창고는 afterAll 이 지운다. */
  function seed<T>(fn: (tx: DbTx) => Promise<T>): Promise<T> {
    return observer.db.transaction((tx) => fn(tx as unknown as DbTx));
  }

  async function newWorld(tx: DbTx, onHand: number): Promise<World> {
    const world = await seedWorld(tx, onHand);
    worlds.push(world);
    return world;
  }

  async function setOnHand(tx: DbTx, world: World, qty: number, skuId = world.skuId): Promise<void> {
    await tx
      .update(wmsTables.stockLedgers)
      .set({ qty })
      .where(
        and(
          eq(wmsTables.stockLedgers.skuId, skuId),
          eq(wmsTables.stockLedgers.locationId, world.locationId),
          eq(wmsTables.stockLedgers.stockState, 'ON_HAND'),
        ),
      );
  }

  async function itemOf(box: Box): Promise<string> {
    const [line] = await observer.db
      .select({ itemId: wmsTables.shipmentLines.fulfillmentOrderItemId })
      .from(wmsTables.shipmentLines)
      .where(eq(wmsTables.shipmentLines.id, box.lineId));
    return line.itemId;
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

  async function shipmentOf(box: Box) {
    const [shipment] = await observer.db
      .select()
      .from(wmsTables.shipments)
      .where(eq(wmsTables.shipments.id, box.shipmentId));
    return shipment;
  }

  async function driftOf(keys: readonly StockKey[]) {
    return observer.db.transaction((tx) => judge.judgeIn(tx as unknown as DbTx, keys));
  }

  /** plan 이 받아 주는 상자 — 받는 분·배송 프로필·쇼핑몰 품목 번호를 채운다. 프로필 id 를 돌려준다. */
  async function makePlannable(tx: DbTx, world: World, box: Box): Promise<string> {
    const [profile] = await tx
      .insert(wmsTables.deliveryProfiles)
      .values({
        name: `alloc-locks-${randomUUID()}`,
        sourceType: 'in_house',
        supportedFulfillmentModes: ['in_house'],
        senderSnapshot: { name: 'Sender' },
        originAddressSnapshot: { address: 'Origin' },
        returnAddressSnapshot: { address: 'Return' },
        carrierAccountRef: 'carrier-account-1',
      })
      .returning();
    profileIds.push(profile.id);
    await tx.update(wmsTables.skus).set({ deliveryProfileId: profile.id }).where(eq(wmsTables.skus.id, world.skuId));
    await tx
      .update(wmsTables.shipments)
      .set({ recipientSnapshot: COMPLETE_RECIPIENT })
      .where(eq(wmsTables.shipments.id, box.shipmentId));
    await tx
      .update(wmsTables.salesOrderLines)
      .set({ channelOrderItemId: `item-${randomUUID()}`, channelProductId: `product-${randomUUID()}` })
      .where(eq(wmsTables.salesOrderLines.salesOrderId, box.salesOrderId));
    return profile.id;
  }

  /** 재고 3 을 쥔 plan 가능한 상자 X. 원장이 1 로 줄어 맞추기가 X 의 재고를 3 → 1 로 뺄 참이다. */
  async function boxAboutToLoseStock() {
    return seed(async (tx) => {
      const world = await newWorld(tx, 3);
      const box = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-01T00:00:00Z' });
      const profileId = await makePlannable(tx, world, box);
      await setOnHand(tx, world, 1);
      return { world, box, profileId };
    });
  }

  it('맞추기가 상자의 재고를 빼는 동안 그 상자의 plan 은 기다렸다가 SHIPMENT_NOT_FULLY_RESERVED 로 거절된다', async () => {
    const { world, box, profileId } = await boxAboutToLoseStock();
    const before = await shipmentOf(box);

    const { first, second } = await withinDeadline(
      overlap(
        observer,
        (tx) => settler.settle([world], BULK, tx),
        (tx) =>
          planning.plan(
            box.shipmentId,
            {
              shippingProfileId: profileId,
              expectedManifestVersion: before.manifestVersion,
              // 맞추기가 올릴 버전을 들고 온다 — 버전 검사가 아니라 «전량 예약» 검사가 거절하는지 보려고
              expectedReservationVersion: before.reservationVersion + 1,
            },
            `alloc-locks-plan-${randomUUID()}`,
            actor,
            tx,
          ),
      ),
    );

    expect(first.changed).toEqual([expect.objectContaining({ lineId: box.lineId, fromQty: 3, toQty: 1 })]);
    const error = errorOf(second);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'SHIPMENT_NOT_FULLY_RESERVED' });
    expect((await shipmentOf(box)).status).toBe('draft');
    expect(await confirmedOf(box)).toBe(1);
  });

  it('plan 이 먼저 끝나면 맞추기는 그 상자를 고정분으로 보고 건드리지 않는다', async () => {
    const { world, box, profileId } = await boxAboutToLoseStock();
    const before = await shipmentOf(box);

    const { second } = await withinDeadline(
      overlap(
        observer,
        (tx) =>
          planning.plan(
            box.shipmentId,
            {
              shippingProfileId: profileId,
              expectedManifestVersion: before.manifestVersion,
              expectedReservationVersion: before.reservationVersion,
            },
            `alloc-locks-plan-${randomUUID()}`,
            actor,
            tx,
          ),
        (tx) => settler.settle([world], BULK, tx),
      ),
    );

    expect(second).toEqual({ ok: true, value: { changed: [], releasedStrays: 0 } });
    expect((await shipmentOf(box)).status).toBe('planned');
    expect(await confirmedOf(box)).toBe(3);
  });

  it('같은 키를 두 연결이 동시에 맞춰도 결과가 같고 판정 차이가 0 이다', async () => {
    const { world, a, b } = await seed(async (tx) => {
      // 재고 5. A(3, 01-02) 가 3 을, B(4, 01-01) 가 2 를 쥐고 있다 — 함수는 A 1, B 4 를 준다
      const world = await newWorld(tx, 5);
      const a = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-02T00:00:00Z' });
      const b = await addOrder(tx, wired, world, { qty: 4, discoveredAt: '2026-01-03T00:00:00Z' });
      // 만든 뒤 발견 시각을 앞당겨 저장된 배정과 함수 결과를 어긋나게 한다
      await setDiscoveredAt(tx, b.salesOrderId, '2026-01-01T00:00:00Z');
      return { world, a, b };
    });

    const { first, second } = await withinDeadline(
      overlap(
        observer,
        (tx) => settler.settle([world], BULK, tx),
        (tx) => settler.settle([world], BULK, tx),
      ),
    );

    expect(first.changed.map((line) => [line.lineId, line.toQty]).sort()).toEqual(
      [
        [a.lineId, 1],
        [b.lineId, 4],
      ].sort(),
    );
    // 뒤의 것은 잠금 아래에서 다시 계산해 이미 맞은 것을 본다
    expect(second).toEqual({ ok: true, value: { changed: [], releasedStrays: 0 } });
    expect([await confirmedOf(a), await confirmedOf(b)]).toEqual([1, 4]);
    expect(await driftOf([world])).toMatchObject({ driftedLines: 0, strayReservations: 0 });
  });

  it('어림한 뒤 잠그기 전에 새 수요 줄이 끼어들면 넓혀서 다시 한다', async () => {
    // 재고 3 을 쥔 X(01-02). 원장이 2 로 줄어 어림은 «X 만 바뀐다»다
    const { world, x } = await seed(async (tx) => {
      const world = await newWorld(tx, 3);
      const x = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-02T00:00:00Z' });
      await setOnHand(tx, world, 2);
      return { world, x };
    });
    const xItem = await itemOf(x);
    const blocker = await connect();
    const settling = await connect();
    const holdX = gate();
    const releaseX = gate();
    try {
      // 다른 명령이 X 를 쥐고 있어 맞추기는 어림한 뒤 X 를 잠그려다 기다린다
      const blocking = inTx(blocker, async (tx) => {
        await reservationModule.lockShipmentConnectedComponentGraph(tx, [xItem]);
        holdX.open();
        await releaseX.promise;
      });
      await holdX.promise;
      const lockGraph = jest.spyOn(reservationModule, 'lockShipmentConnectedComponentGraph');
      const result = settledOf(inTx(settling, (tx) => settler.settle([world], BULK, tx)));
      await waitUntilBlocked(settling.pid);

      // 그 사이 먼저 발견한 주문 Z 의 수요 줄이 커밋된다 — 예약은 못 받았다. 상자를 열 때의 맞추기는 이번 한 번 건너뛴다:
      // 그 맞추기도 X 를 잠그러 가서 blocker 뒤에 서므로, 맞추기 없이 끼어든 수요 줄로 넓히기만 본다
      jest.spyOn(settler, 'settle').mockResolvedValueOnce({ changed: [], releasedStrays: 0 });
      const z = await seed((tx) => addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-01T00:00:00Z' }));
      const zItem = await itemOf(z);
      expect(await confirmedOf(z)).toBe(0);
      releaseX.open();
      await blocking;
      const settled = await withinDeadline(result);

      expect(valueOf(settled).changed).toEqual([
        expect.objectContaining({ lineId: x.lineId, fromQty: 3, toQty: 0 }),
        expect.objectContaining({ lineId: z.lineId, fromQty: 0, toQty: 2 }),
      ]);
      // 처음엔 X 만 잠갔고, Z 가 필요하다는 것을 잠금 아래에서 알고 X·Z 로 넓혀 다시 잠갔다
      // (실패 출력에 트랜잭션 객체가 실리지 않게 씨앗만 본다)
      expect(lockGraph.mock.calls.map(([, seeds]) => seeds)).toEqual([[xItem], [xItem, zItem].sort()]);
      expect([await confirmedOf(x), await confirmedOf(z)]).toEqual([0, 2]);
      expect(await driftOf([world])).toMatchObject({ driftedLines: 0, strayReservations: 0 });
    } finally {
      releaseX.open();
      await Promise.all([blocker.sql.end(), settling.sql.end()]);
    }
  });

  it('SETTLE_LOCK_ATTEMPTS 번 넓혀도 안 되면 STOCK_ALLOCATION_BUSY 409 다', async () => {
    await inRollbackTx(observer.db, async (tx) => {
      const world = await seedWorld(tx, 1);
      const box = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-01T00:00:00Z' });
      const [line] = await tx
        .select({ itemId: wmsTables.shipmentLines.fulfillmentOrderItemId })
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.id, box.lineId));
      // 시도마다 잠긴 항목을 적고, 매번 그 항목이 더 필요하다고 답한다
      const lockedPerAttempt: string[][] = [];
      const body = (locked: ReadonlySet<string>): Promise<never> => {
        lockedPerAttempt.push([...locked]);
        return Promise.reject(new WidenLocks([line.itemId]));
      };

      const outcome = await settledOf(withAllocationLocks(tx, [world], () => Promise.resolve([]), body));

      expectBusy(errorOf(outcome));
      // savepoint 를 되돌린 뒤 바깥 트랜잭션은 멀쩡하다
      await expect(
        tx
          .select({ one: sql<number>`1` })
          .from(wmsTables.shipmentLines)
          .limit(1),
      ).resolves.toBeDefined();
      expect(lockedPerAttempt).toHaveLength(SETTLE_LOCK_ATTEMPTS);
      // 첫 시도는 잠근 항목이 없고, 넓힌 뒤로는 그 항목이 잠근 집합에 든다
      expect(lockedPerAttempt[0]).toEqual([]);
      for (const locked of lockedPerAttempt.slice(1)) expect(locked).toContain(line.itemId);
    });
  });

  it('두 SKU 를 반대 순서로 다투는 두 명령은 멈춰 서지 않는다 — 둘 다 끝나거나 한쪽이 STOCK_ALLOCATION_BUSY 다', async () => {
    // 두 키 모두 «A(3, 01-02) 가 3, B(4, 01-01) 가 2» — 맞추면 두 상자씩 바뀐다
    const { first, second } = await seed(async (tx) => {
      const world = await newWorld(tx, 5);
      const otherSkuId = await addSku(tx, world, 5);
      for (const skuId of [world.skuId, otherSkuId]) {
        await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-02T00:00:00Z', skuId });
        await addOrder(tx, wired, world, { qty: 4, discoveredAt: '2026-01-01T00:00:00Z', skuId });
      }
      const first: StockKey = { warehouseId: world.warehouseId, skuId: world.skuId };
      const second: StockKey = { warehouseId: world.warehouseId, skuId: otherSkuId };
      return { first, second };
    });
    const one = await connect();
    const two = await connect();
    const oneDidFirst = gate();
    const twoDidFirst = gate();
    try {
      // 각자 한 키를 맞춰 그 상자들을 쥔 채, 상대가 쥔 키를 맞추러 간다
      const runOne = settledOf(
        inTx(one, async (tx) => {
          await settler.settle([first], BULK, tx);
          oneDidFirst.open();
          await twoDidFirst.promise;
          return settler.settle([second], BULK, tx);
        }),
      );
      const runTwo = settledOf(
        inTx(two, async (tx) => {
          await settler.settle([second], BULK, tx);
          twoDidFirst.open();
          await oneDidFirst.promise;
          return settler.settle([first], BULK, tx);
        }),
      );

      const outcomes = await withinDeadline(Promise.all([runOne, runTwo]));

      expect(outcomes.filter((outcome) => outcome.ok).length).toBeGreaterThanOrEqual(1);
      for (const outcome of outcomes) if (!outcome.ok) expectBusy(outcome.error);
      expect(await driftOf([first, second])).toMatchObject({ driftedLines: 0, strayReservations: 0 });
    } finally {
      oneDidFirst.open();
      twoDidFirst.open();
      await Promise.all([one.sql.end(), two.sql.end()]);
    }
  });

  it('입고 명령이 lockBoxesForStockChange 를 먼저 지나면 그 상자를 쥔 명령과 교착하지 않는다', async () => {
    // 재고 0. X(3) 는 아무것도 못 받았다 — 입고 3 이 들어오면 X 가 3 을 받는다
    const { world, x } = await seed(async (tx) => {
      const world = await newWorld(tx, 0);
      const x = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-01T00:00:00Z' });
      await addStock(tx, world, 0);
      return { world, x };
    });
    const xItem = await itemOf(x);
    const holder = await connect();
    const receiving = await connect();
    const holding = gate();
    const goOn = gate();
    try {
      // 상자를 쥔 명령 — X 를 잠근 채 기다렸다가 같은 키를 맞춘다((SKU, 창고) 잠금을 잡는다)
      const runHolder = settledOf(
        inTx(holder, async (tx) => {
          await reservationModule.lockShipmentConnectedComponentGraph(tx, [xItem]);
          holding.open();
          await goOn.promise;
          return settler.settle([world], BULK, tx);
        }),
      );
      await holding.promise;
      // 입고 명령 — 바뀔 상자를 먼저 잠그고, (SKU, 창고) 잠금 → 원장 → 맞추기
      const runReceiving = settledOf(
        inTx(receiving, async (tx) => {
          await lockBoxesForStockChange(tx, [{ ...world, delta: 3 }]);
          await acquireStockAvailabilityLocks(tx, [world]);
          await setOnHand(tx, world, 3);
          return settler.settle([world], { kind: 'ledger', eventId: randomUUID() }, tx);
        }),
      );
      // 입고 명령이 X 에서 기다리는 것을 본 뒤에 상자를 쥔 명령을 움직인다
      await waitUntilBlocked(receiving.pid);
      goOn.open();

      const [held, received] = await withinDeadline(Promise.all([runHolder, runReceiving]));

      expect(held).toEqual({ ok: true, value: { changed: [], releasedStrays: 0 } });
      expect(valueOf(received).changed).toEqual([expect.objectContaining({ lineId: x.lineId, fromQty: 0, toQty: 3 })]);
      expect(await confirmedOf(x)).toBe(3);
      expect(await driftOf([world])).toMatchObject({ driftedLines: 0, strayReservations: 0 });
    } finally {
      goOn.open();
      await Promise.all([holder.sql.end(), receiving.sql.end()]);
    }
  });
});

/** 커밋한 세계 하나를 지운다 — 그 창고의 상자·주문·명령 기록·이벤트와 그 SKU 의 원장·매칭까지. */
async function removeWorld(tx: DbTx, world: World): Promise<void> {
  const ids = async (query: SQL): Promise<string[]> =>
    ((await tx.execute(query)) as unknown as Array<{ id: string }>).map((row) => row.id);
  const list = (values: readonly string[]) =>
    sql.join(
      values.map((value) => sql`${value}::uuid`),
      sql`, `,
    );

  const skuIds =
    await ids(sql`SELECT DISTINCT sku_id AS id FROM stock_ledgers WHERE warehouse_id = ${world.warehouseId}::uuid
    UNION SELECT DISTINCT sku_id FROM shipment_lines l JOIN shipments s ON s.id = l.shipment_id WHERE s.warehouse_id = ${world.warehouseId}::uuid`);
  const shipmentIds = await ids(sql`SELECT id FROM shipments WHERE warehouse_id = ${world.warehouseId}::uuid`);
  const fulfillmentOrderIds = await ids(
    sql`SELECT id FROM fulfillment_orders WHERE warehouse_id = ${world.warehouseId}::uuid`,
  );
  const salesOrderIds = fulfillmentOrderIds.length
    ? await ids(sql`SELECT DISTINCT sales_order_id AS id FROM fulfillment_orders
        WHERE id IN (${list(fulfillmentOrderIds)}) AND sales_order_id IS NOT NULL`)
    : [];
  const aggregateIds = [...shipmentIds, ...fulfillmentOrderIds, ...salesOrderIds, ...skuIds];

  if (aggregateIds.length) await tx.delete(outbox_events).where(inArray(outbox_events.aggregateId, aggregateIds));
  if (shipmentIds.length) {
    await tx.execute(sql`DELETE FROM fulfillment_command_requests WHERE resource_id IN (${list(shipmentIds)})`);
    const operationIds = await ids(
      sql`SELECT DISTINCT operation_id AS id FROM shipment_operation_members WHERE shipment_id IN (${list(shipmentIds)})`,
    );
    await tx.execute(sql`DELETE FROM shipment_operation_members WHERE shipment_id IN (${list(shipmentIds)})`);
    if (operationIds.length) await tx.execute(sql`DELETE FROM shipment_operations WHERE id IN (${list(operationIds)})`);
  }
  await tx.execute(sql`DELETE FROM stock_reservations WHERE warehouse_id = ${world.warehouseId}::uuid`);
  if (shipmentIds.length) {
    await tx.execute(sql`DELETE FROM shipment_lines WHERE shipment_id IN (${list(shipmentIds)})`);
    await tx.execute(sql`DELETE FROM shipments WHERE id IN (${list(shipmentIds)})`);
  }
  if (fulfillmentOrderIds.length) {
    await tx.execute(
      sql`DELETE FROM fulfillment_order_items WHERE fulfillment_order_id IN (${list(fulfillmentOrderIds)})`,
    );
    await tx.execute(sql`DELETE FROM fulfillment_orders WHERE id IN (${list(fulfillmentOrderIds)})`);
  }
  if (salesOrderIds.length) {
    await tx.execute(sql`DELETE FROM sales_order_line_state_marks WHERE sales_order_id IN (${list(salesOrderIds)})`);
    await tx.execute(sql`DELETE FROM sales_order_lines WHERE sales_order_id IN (${list(salesOrderIds)})`);
    await tx.execute(sql`DELETE FROM sales_orders WHERE id IN (${list(salesOrderIds)})`);
  }
  if (skuIds.length) {
    const matchingIds = await ids(
      sql`SELECT DISTINCT product_matching_id AS id FROM product_variant_sku_links WHERE sku_id IN (${list(skuIds)})`,
    );
    await tx.execute(sql`DELETE FROM product_variant_sku_links WHERE sku_id IN (${list(skuIds)})`);
    if (matchingIds.length) await tx.execute(sql`DELETE FROM product_matchings WHERE id IN (${list(matchingIds)})`);
    await tx.execute(sql`DELETE FROM stock_ledgers WHERE sku_id IN (${list(skuIds)})`);
    await tx.execute(sql`DELETE FROM skus WHERE id IN (${list(skuIds)})`);
  }
  await tx.execute(sql`DELETE FROM holders WHERE id = ${world.holderId}::uuid`);
  await tx.execute(sql`DELETE FROM locations WHERE warehouse_id = ${world.warehouseId}::uuid`);
  await tx.execute(sql`DELETE FROM warehouses WHERE id = ${world.warehouseId}::uuid`);
}
