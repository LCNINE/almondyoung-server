import { Logger } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import * as postgres from 'postgres';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { MetricsService } from '../../inventory/shared/services/metrics.service';
import { availableFromView, inRollbackTx, makeDb, makeDbService, wireLogistics, Wired } from '../services/__support__';
import { addOrder, addSku, Box, seedWorld, setDiscoveredAt, setTier, World } from './__support__/allocation-world';
import { FulfillmentInvariantService } from '../services/fulfillment-invariant.service';
import { acquireStockAvailabilityLocks } from '../../inventory/shared/locks/stock-availability-lock';
import * as inputsModule from './allocation-inputs.reader';
import { StockAllocationSettler } from './allocation-settler';
import { StockKey } from './allocation-inputs.reader';
import { StockAllocationJudge } from './stock-allocation.judge';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

const BULK = { kind: 'bulk', runId: 'spec' } as const;

/** 그 키의 줄마다 확정 예약 합. 확정 예약이 없는 줄은 빠진다. */
async function confirmedByLine(tx: DbTx, key: StockKey): Promise<Record<string, number>> {
  const rows = await tx
    .select({ lineId: wmsTables.stockReservations.shipmentLineId, quantity: wmsTables.stockReservations.quantity })
    .from(wmsTables.stockReservations)
    .where(
      and(
        eq(wmsTables.stockReservations.skuId, key.skuId),
        eq(wmsTables.stockReservations.warehouseId, key.warehouseId),
        eq(wmsTables.stockReservations.status, 'confirmed'),
      ),
    );
  const result: Record<string, number> = {};
  for (const row of rows) result[row.lineId] = (result[row.lineId] ?? 0) + row.quantity;
  return result;
}

async function reservationRows(tx: DbTx, lineId: string) {
  return tx.select().from(wmsTables.stockReservations).where(eq(wmsTables.stockReservations.shipmentLineId, lineId));
}

async function versionsOf(tx: DbTx, boxes: readonly Box[]): Promise<Record<string, number>> {
  const rows = await tx
    .select({ id: wmsTables.shipments.id, version: wmsTables.shipments.reservationVersion })
    .from(wmsTables.shipments)
    .where(
      inArray(
        wmsTables.shipments.id,
        boxes.map((box) => box.shipmentId),
      ),
    );
  return Object.fromEntries(rows.map((row) => [row.id, row.version]));
}

async function reservedQtyOf(tx: DbTx, lineId: string): Promise<number> {
  const [line] = await tx
    .select({ reservedQty: wmsTables.shipmentLines.reservedQty })
    .from(wmsTables.shipmentLines)
    .where(eq(wmsTables.shipmentLines.id, lineId));
  return line.reservedQty;
}

async function setOnHand(tx: DbTx, world: World, qty: number): Promise<void> {
  await tx
    .update(wmsTables.stockLedgers)
    .set({ qty })
    .where(
      and(
        eq(wmsTables.stockLedgers.skuId, world.skuId),
        eq(wmsTables.stockLedgers.locationId, world.locationId),
        eq(wmsTables.stockLedgers.stockState, 'ON_HAND'),
      ),
    );
}

/** 상자를 취소된 모습으로 만든다 — 상자는 canceled, 그 항목은 전량 취소. 예약 행은 그대로 둔다(떠돌이). */
async function cancelLeavingReservation(tx: DbTx, box: Box): Promise<void> {
  await tx.update(wmsTables.shipments).set({ status: 'canceled' }).where(eq(wmsTables.shipments.id, box.shipmentId));
  const [line] = await tx
    .select({ itemId: wmsTables.shipmentLines.fulfillmentOrderItemId, qty: wmsTables.shipmentLines.qty })
    .from(wmsTables.shipmentLines)
    .where(eq(wmsTables.shipmentLines.id, box.lineId));
  await tx
    .update(wmsTables.fulfillmentOrderItems)
    .set({ canceledQty: line.qty })
    .where(eq(wmsTables.fulfillmentOrderItems.id, line.itemId));
}

describeIfDb('재고 배정 맞추기 (DB integration)', () => {
  jest.setTimeout(120_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let wired: Wired;
  let judge: StockAllocationJudge;
  let settler: StockAllocationSettler;

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
    const dbService = makeDbService(db);
    wired = wireLogistics(dbService, 'v2');
    judge = new StockAllocationJudge(dbService, { setStockAllocationDrift: jest.fn() } as unknown as MetricsService);
    settler = wired.allocationSettler;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await client.end();
  });

  it('먼저 발견한 주문이 못 받고 있으면 뒤 주문의 재고를 옮긴다', async () => {
    await inRollbackTx(db, async (tx) => {
      // 재고 5. A(3, 01-02 발견) 가 3 을, B(4, 01-01 발견) 가 2 를 쥐고 있다
      const world = await seedWorld(tx, 5);
      const a = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-02T00:00:00Z' });
      const b = await addOrder(tx, wired, world, { qty: 4, discoveredAt: '2026-01-03T00:00:00Z' });
      // 만든 뒤 발견 시각을 앞당겨 저장된 배정과 함수 결과를 어긋나게 한다
      await setDiscoveredAt(tx, b.salesOrderId, '2026-01-01T00:00:00Z');
      expect(await confirmedByLine(tx, world)).toEqual({ [a.lineId]: 3, [b.lineId]: 2 });

      const result = await settler.settle([world], BULK, tx);

      expect(await confirmedByLine(tx, world)).toEqual({ [a.lineId]: 1, [b.lineId]: 4 });
      expect(result.changed.map((line) => line.lineId).sort()).toEqual([a.lineId, b.lineId].sort());
      expect(result.changed).toEqual([
        // 줄이는 줄이 먼저다
        {
          lineId: a.lineId,
          shipmentId: a.shipmentId,
          skuId: world.skuId,
          warehouseId: world.warehouseId,
          fromQty: 3,
          toQty: 1,
        },
        {
          lineId: b.lineId,
          shipmentId: b.shipmentId,
          skuId: world.skuId,
          warehouseId: world.warehouseId,
          fromQty: 2,
          toQty: 4,
        },
      ]);
      expect(result.releasedStrays).toBe(0);
      expect((await judge.judgeIn(tx, [world])).driftedLines).toBe(0);
    });
  });

  it('줄 사이에 옮기기만 한 키는 판매 가능 수량을 다시 계산하지 않는다 — 확정 합이 그대로다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-02T00:00:00Z' });
      const later = await addOrder(tx, wired, world, { qty: 4, discoveredAt: '2026-01-03T00:00:00Z' });
      // 만든 뒤 발견 시각을 앞당겨 저장된 배정과 함수 결과를 어긋나게 한다
      await setDiscoveredAt(tx, later.salesOrderId, '2026-01-01T00:00:00Z');
      const sellable = jest.spyOn(wired.unified, 'recalculateSellableForSku');

      const result = await settler.settle([world], BULK, tx);

      // 3+2 → 1+4: 합 5 그대로. 실패 출력에 트랜잭션 객체가 실리지 않게 SKU 만 본다
      expect(result.changed).toHaveLength(2);
      expect(sellable.mock.calls.map(([skuId]) => skuId)).toEqual([]);
    });
  });

  it('확정 행이 없는 줄에 몫이 생기면 새 행을 만든다 — 요청 시각은 쓰지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const a = await addOrder(tx, wired, world, { qty: 5, discoveredAt: '2026-01-02T00:00:00Z' });
      const b = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-03T00:00:00Z' });
      // 만든 뒤 발견 시각을 앞당겨 저장된 배정과 함수 결과를 어긋나게 한다
      await setDiscoveredAt(tx, b.salesOrderId, '2026-01-01T00:00:00Z');
      expect(await reservationRows(tx, b.lineId)).toEqual([]);

      await settler.settle([world], BULK, tx);

      expect(await confirmedByLine(tx, world)).toEqual({ [a.lineId]: 2, [b.lineId]: 3 });
      expect(await reservationRows(tx, b.lineId)).toEqual([
        expect.objectContaining({
          targetType: 'SHIPMENT_LINE',
          targetId: b.lineId,
          shipmentLineId: b.lineId,
          skuId: world.skuId,
          warehouseId: world.warehouseId,
          quantity: 3,
          status: 'confirmed',
          reason: 'stock-allocation',
          requestedAt: null,
        }),
      ]);
    });
  });

  it('보류로 바꾸면 쥔 재고를 놓고 판매 가능 수량이 는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const a = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-01T00:00:00Z' });
      expect(await availableFromView(tx, world.skuId, world.warehouseId)).toBe(2);
      await setTier(tx, a, 'hold');
      const sellable = jest.spyOn(wired.unified, 'recalculateSellableForSku');

      const result = await settler.settle([world], BULK, tx);

      expect(await confirmedByLine(tx, world)).toEqual({});
      expect(result.changed).toEqual([expect.objectContaining({ lineId: a.lineId, fromQty: 3, toQty: 0 })]);
      expect(await availableFromView(tx, world.skuId, world.warehouseId)).toBe(5);
      expect(sellable).toHaveBeenCalledWith(world.skuId, expect.anything());
      expect(
        (await reservationRows(tx, a.lineId)).map((row) => ({
          status: row.status,
          stateReason: row.stateReason,
          invalidated: row.invalidatedAt !== null,
        })),
      ).toEqual([{ status: 'released', stateReason: 'alloc:bulk:spec', invalidated: true }]);
    });
  });

  it('부르는 쪽이 판매 가능 수량을 다시 계산하면 건너뛴다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const a = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-01T00:00:00Z' });
      await setTier(tx, a, 'hold');
      const sellable = jest.spyOn(wired.unified, 'recalculateSellableForSku');

      const result = await settler.settle([world], { kind: 'ledger', eventId: 'e1' }, tx, { sellableByCaller: true });

      expect(result.changed).toHaveLength(1);
      expect(sellable).not.toHaveBeenCalled();
    });
  });

  it('이미 맞으면 한 행도 쓰지 않고 reservation_version 도 그대로다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const a = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-01T00:00:00Z' });
      const b = await addOrder(tx, wired, world, { qty: 4, discoveredAt: '2026-01-02T00:00:00Z' });
      const rowsBefore = [...(await reservationRows(tx, a.lineId)), ...(await reservationRows(tx, b.lineId))];
      const versionsBefore = await versionsOf(tx, [a, b]);
      const sellable = jest.spyOn(wired.unified, 'recalculateSellableForSku');
      const bump = jest.spyOn(wired.shipmentReservations, 'bumpReservationVersions');
      const recompute = jest.spyOn(wired.shipmentReservations, 'recompute');

      const result = await settler.settle([world], BULK, tx);

      expect(result).toEqual({ changed: [], releasedStrays: 0 });
      expect([...(await reservationRows(tx, a.lineId)), ...(await reservationRows(tx, b.lineId))]).toEqual(rowsBefore);
      expect(await versionsOf(tx, [a, b])).toEqual(versionsBefore);
      expect(sellable).not.toHaveBeenCalled();
      expect(bump).not.toHaveBeenCalled();
      expect(recompute).not.toHaveBeenCalled();
    });
  });

  it('바뀐 상자의 reservation_version 이 오르고 reserved_qty 가 확정 합과 같다 — 안 바뀐 상자는 그대로다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const a = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-02T00:00:00Z' });
      const b = await addOrder(tx, wired, world, { qty: 4, discoveredAt: '2026-01-03T00:00:00Z' });
      // 재고가 바닥나 처음에도 맞추고 난 뒤에도 0 인 상자
      const c = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-04T00:00:00Z' });
      // 상자를 열 때마다 맞추므로 어긋남은 따로 만든다 — B 를 먼저 발견한 것으로 고친다(맞추기 없이)
      await tx
        .update(wmsTables.salesOrders)
        .set({ createdAt: new Date('2026-01-01T00:00:00Z') })
        .where(eq(wmsTables.salesOrders.id, b.salesOrderId));
      const before = await versionsOf(tx, [a, b, c]);

      await settler.settle([world], BULK, tx);

      expect(await versionsOf(tx, [a, b, c])).toEqual({
        [a.shipmentId]: before[a.shipmentId] + 1,
        [b.shipmentId]: before[b.shipmentId] + 1,
        [c.shipmentId]: before[c.shipmentId],
      });
      expect(await reservedQtyOf(tx, a.lineId)).toBe(1);
      expect(await reservedQtyOf(tx, b.lineId)).toBe(4);
      expect(await reservedQtyOf(tx, c.lineId)).toBe(0);
    });
  });

  it('한 줄에 확정 행이 여럿이면 가장 오래된 행 하나로 합친다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const a = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-01T00:00:00Z' });
      const [original] = await reservationRows(tx, a.lineId);
      await tx
        .update(wmsTables.stockReservations)
        .set({ quantity: 2 })
        .where(eq(wmsTables.stockReservations.id, original.id));
      await tx.insert(wmsTables.stockReservations).values({
        targetType: original.targetType,
        targetId: original.targetId,
        shipmentLineId: original.shipmentLineId,
        skuId: original.skuId,
        warehouseId: original.warehouseId,
        quantity: 1,
        status: 'confirmed',
        reason: original.reason,
        createdAt: new Date(original.createdAt.getTime() + 60_000),
      });

      const versionBefore = (await versionsOf(tx, [a]))[a.shipmentId];
      const bump = jest.spyOn(wired.shipmentReservations, 'bumpReservationVersions');

      const result = await settler.settle([world], BULK, tx);

      const rows = await reservationRows(tx, a.lineId);
      expect(rows.filter((row) => row.status === 'confirmed')).toEqual([
        expect.objectContaining({ id: original.id, quantity: 3 }),
      ]);
      expect(rows.filter((row) => row.status === 'released')).toEqual([
        expect.objectContaining({ quantity: 1, stateReason: 'alloc:bulk:spec' }),
      ]);
      // 수량은 그대로다 — 배정이 바뀐 것이 아니다
      expect(result.changed).toEqual([]);
      expect(await reservedQtyOf(tx, a.lineId)).toBe(3);
      expect((await versionsOf(tx, [a]))[a.shipmentId]).toBe(versionBefore);
      expect(bump.mock.calls.map(([ids]) => ids)).toEqual([]);
    });
  });

  it('떠돌이 예약을 푼다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const box = await addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-01T00:00:00Z' });
      await cancelLeavingReservation(tx, box);
      const sellable = jest.spyOn(wired.unified, 'recalculateSellableForSku');

      const result = await settler.settle([world], BULK, tx);

      expect(result).toEqual({ changed: [], releasedStrays: 1 });
      expect(await reservationRows(tx, box.lineId)).toEqual([
        expect.objectContaining({ status: 'released', stateReason: 'alloc:bulk:spec' }),
      ]);
      expect(await reservedQtyOf(tx, box.lineId)).toBe(0);
      expect(sellable).toHaveBeenCalledWith(world.skuId, expect.anything());
      expect((await judge.judgeIn(tx, [world])).strayReservations).toBe(0);
    });
  });

  it('출고주문 불변식이 깨진 상자의 떠돌이도 던지지 않고 풀고, 풀린 재고는 같은 SKU 의 draft 줄이 받는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 3);
      const stray = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-01T00:00:00Z' });
      // 기다리는 줄을 먼저 연다 — 상자를 열 때도 맞추므로, 떠돌이가 생긴 뒤에 열면 그때 이미 풀린다
      const waiting = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-02T00:00:00Z' });
      // 상자만 canceled — 항목 취소 수량은 그대로라 그 출고주문의 불변식(ACTIVE_LINE_QUANTITY)이 깨져 있다
      await tx
        .update(wmsTables.shipments)
        .set({ status: 'canceled' })
        .where(eq(wmsTables.shipments.id, stray.shipmentId));
      expect(await confirmedByLine(tx, world)).toEqual({ [stray.lineId]: 3 });
      const strayVersion = (await versionsOf(tx, [stray]))[stray.shipmentId];
      const sellable = jest.spyOn(wired.unified, 'recalculateSellableForSku');

      const result = await settler.settle([world], BULK, tx);

      expect(result).toEqual({
        changed: [expect.objectContaining({ lineId: waiting.lineId, fromQty: 0, toQty: 3 })],
        releasedStrays: 1,
      });
      expect(await confirmedByLine(tx, world)).toEqual({ [waiting.lineId]: 3 });
      expect(await reservedQtyOf(tx, stray.lineId)).toBe(0);
      expect(await reservedQtyOf(tx, waiting.lineId)).toBe(3);
      // 살아 있지 않은 상자의 버전은 올리지 않는다
      expect((await versionsOf(tx, [stray]))[stray.shipmentId]).toBe(strayVersion);
      // 떠돌이가 놓은 3 을 draft 줄이 그대로 받았다 — 확정 합이 그대로라 판매 가능 수량은 다시 계산하지 않는다
      expect(sellable.mock.calls.map(([skuId]) => skuId)).toEqual([]);
    });
  });

  it('나눌 재고가 음수면 던지지 않고 draft 줄을 전부 0 으로 한다 — 고정분은 그대로다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const planned = await addOrder(tx, wired, world, { qty: 4, discoveredAt: '2026-01-01T00:00:00Z' });
      await tx
        .update(wmsTables.shipments)
        .set({ status: 'planned' })
        .where(eq(wmsTables.shipments.id, planned.shipmentId));
      const draft = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-02T00:00:00Z' });
      expect(await confirmedByLine(tx, world)).toEqual({ [planned.lineId]: 4, [draft.lineId]: 1 });
      await setOnHand(tx, world, 2);

      const result = await settler.settle([world], BULK, tx);

      expect(await confirmedByLine(tx, world)).toEqual({ [planned.lineId]: 4 });
      expect(result.changed).toEqual([expect.objectContaining({ lineId: draft.lineId, fromQty: 1, toQty: 0 })]);
    });
  });

  it('한 맞추기에서 상자 셋이 바뀌면 불변식 검사는 한 번이다 — 인자에 세 상자의 출고주문 전부', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 6);
      const a = await addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-02T00:00:00Z' });
      const b = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-03T00:00:00Z' });
      const c = await addOrder(tx, wired, world, { qty: 4, discoveredAt: '2026-01-04T00:00:00Z' });
      // 뒤 둘을 앞당겨 순서를 뒤집는다 — 셋 모두 몫이 바뀐다
      await setDiscoveredAt(tx, c.salesOrderId, '2026-01-01T00:00:00Z');
      await setDiscoveredAt(tx, b.salesOrderId, '2026-01-01T12:00:00Z');
      const assertSpy = jest.spyOn(FulfillmentInvariantService.prototype, 'assertFulfillmentOrders');

      const result = await settler.settle([world], BULK, tx);

      expect(result.changed.map((line) => line.shipmentId).sort()).toEqual(
        [a.shipmentId, b.shipmentId, c.shipmentId].sort(),
      );
      expect(assertSpy).toHaveBeenCalledTimes(1);
      const [foIds] = assertSpy.mock.calls[0];
      expect([...foIds].sort()).toEqual([a, b, c].map((box) => box.fulfillmentOrderId).sort());
      expect(foIds).toHaveLength(3);
    });
  });

  it('상자 둘이 바뀌고 그중 하나의 출고주문 불변식이 깨져 있으면 두 상자·키·위반 내용을 한 줄로 남기고 그대로 409 로 끝난다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const a = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-02T00:00:00Z' });
      const b = await addOrder(tx, wired, world, { qty: 4, discoveredAt: '2026-01-03T00:00:00Z' });
      await setDiscoveredAt(tx, b.salesOrderId, '2026-01-01T00:00:00Z');
      // 셀메이트 출고 반영(mark-core-shipped)처럼 — 항목은 출고로 채우고 상자는 draft 로 둔다(ACTIVE_LINE_QUANTITY 가 깨진다)
      const [line] = await tx
        .select({ itemId: wmsTables.shipmentLines.fulfillmentOrderItemId })
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.id, a.lineId));
      await tx
        .update(wmsTables.fulfillmentOrderItems)
        .set({ shippedQty: 3, status: 'shipped' })
        .where(eq(wmsTables.fulfillmentOrderItems.id, line.itemId));
      const before = await confirmedByLine(tx, world);
      const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

      await expect(settler.settle([world], BULK, tx)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'FULFILLMENT_INVARIANT_VIOLATION' }),
      });

      const messages = logged.mock.calls.map(([message]) => String(message));
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain(a.shipmentId);
      expect(messages[0]).toContain(b.shipmentId);
      expect(messages[0]).toContain(`${world.warehouseId}:${world.skuId}`);
      expect(messages[0]).toContain('FULFILLMENT_INVARIANT_VIOLATION');
      expect(messages[0]).toContain('ACTIVE_LINE_QUANTITY');
      // 바깥 트랜잭션은 그대로다 — 예약도 바뀌지 않았다
      expect(await confirmedByLine(tx, world)).toEqual(before);
    });
  });

  it('수요 줄도 떠돌이도 없는 키는 쓰기 없이 끝난다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const sellable = jest.spyOn(wired.unified, 'recalculateSellableForSku');
      const bump = jest.spyOn(wired.shipmentReservations, 'bumpReservationVersions');

      expect(await settler.settle([world], BULK, tx)).toEqual({ changed: [], releasedStrays: 0 });
      expect(sellable).not.toHaveBeenCalled();
      expect(bump).not.toHaveBeenCalled();
    });
  });

  it('키가 비면 아무것도 하지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      expect(await settler.settle([], BULK, tx)).toEqual({ changed: [], releasedStrays: 0 });
    });
  });

  it('여러 키를 한 번에 맞춘다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const otherSkuId = await addSku(tx, world, 2);
      const other = { warehouseId: world.warehouseId, skuId: otherSkuId };
      const a = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-02T00:00:00Z' });
      const b = await addOrder(tx, wired, world, { qty: 4, discoveredAt: '2026-01-03T00:00:00Z' });
      // 만든 뒤 발견 시각을 앞당겨 저장된 배정과 함수 결과를 어긋나게 한다
      await setDiscoveredAt(tx, b.salesOrderId, '2026-01-01T00:00:00Z');
      const c = await addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-02T00:00:00Z', skuId: otherSkuId });
      const d = await addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-03T00:00:00Z', skuId: otherSkuId });
      await setDiscoveredAt(tx, d.salesOrderId, '2026-01-01T00:00:00Z');

      const result = await settler.settle([world, other], BULK, tx);

      expect(await confirmedByLine(tx, world)).toEqual({ [a.lineId]: 1, [b.lineId]: 4 });
      expect(await confirmedByLine(tx, other)).toEqual({ [d.lineId]: 2 });
      expect(result.changed.map((line) => line.lineId).sort()).toEqual([a.lineId, b.lineId, c.lineId, d.lineId].sort());
      expect(await judge.judgeIn(tx, [world, other])).toMatchObject({ driftedLines: 0, strayReservations: 0 });
    });
  });

  describe('keyLocksHeldByCaller (원장 경로)', () => {
    const LEDGER = { kind: 'ledger', eventId: 'e1' } as const;

    it('keyLocksHeldByCaller 인데 키 잠금이 없으면 던진다', async () => {
      await inRollbackTx(db, async (tx) => {
        const world = await seedWorld(tx, 5);
        await expect(
          settler.settle([world], LEDGER, tx, { sellableByCaller: true, keyLocksHeldByCaller: true }),
        ).rejects.toThrow(`stock availability lock not held: ${world.skuId}:${world.warehouseId}`);
      });
    });

    it('키 잠금을 쥐고 바꿀 것이 없으면 savepoint 를 열지 않고 입력을 한 번만 읽는다', async () => {
      await inRollbackTx(db, async (tx) => {
        const world = await seedWorld(tx, 5);
        await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-01T00:00:00Z' });
        await acquireStockAvailabilityLocks(tx, [world]);
        const savepoint = jest.spyOn(tx, 'transaction');
        const readInputs = jest.spyOn(inputsModule, 'readAllocationInputs');

        const result = await settler.settle([world], LEDGER, tx, {
          sellableByCaller: true,
          keyLocksHeldByCaller: true,
        });

        expect(result).toEqual({ changed: [], releasedStrays: 0 });
        expect(savepoint).not.toHaveBeenCalled();
        expect(readInputs).toHaveBeenCalledTimes(1);
      });
    });

    it('한 번의 읽기 안에서 문장 사이가 찢겨 빈 계획이 나오면 빈 출구로 끝내지 않고 잠금 아래 다시 계산한다', async () => {
      await inRollbackTx(db, async (tx) => {
        const world = await seedWorld(tx, 5);
        const a = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-01T00:00:00Z' });
        // 실물이 0 이 됐다 — a 는 쥔 3 을 내놓아야 한다
        await setOnHand(tx, world, 0);
        await acquireStockAvailabilityLocks(tx, [world]);
        // 찢긴 읽기를 흉내 낸다: 수요 줄·합계 문장은 a 를 수요 줄로 봤는데, 지금 배정 문장에서만 a 가 빠졌다
        // (그 사이 키 잠금 없이 고정분이 됐다면 그렇게 보인다). 어림 계획은 «a 가 0 → 0, 확정 행 1» 로 비어 버린다.
        const realCurrent = inputsModule.readCurrentAllocation;
        jest.spyOn(inputsModule, 'readCurrentAllocation').mockImplementationOnce(async (trx, keys) => {
          const current = await realCurrent(trx, keys);
          current.delete(a.lineId);
          return current;
        });
        const savepoint = jest.spyOn(tx, 'transaction');

        const result = await settler.settle([world], LEDGER, tx, {
          sellableByCaller: true,
          keyLocksHeldByCaller: true,
        });

        expect(savepoint).toHaveBeenCalled();
        expect(result.changed).toEqual([expect.objectContaining({ lineId: a.lineId, fromQty: 3, toQty: 0 })]);
        expect(await confirmedByLine(tx, world)).toEqual({});
      });
    });

    it('떠돌이만 있는 계획이면(바꿀 줄 0) 빈 출구로 끝내지 않고 떠돌이를 푼다', async () => {
      await inRollbackTx(db, async (tx) => {
        const world = await seedWorld(tx, 5);
        const box = await addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-01T00:00:00Z' });
        await cancelLeavingReservation(tx, box);
        await acquireStockAvailabilityLocks(tx, [world]);

        const result = await settler.settle([world], LEDGER, tx, {
          sellableByCaller: true,
          keyLocksHeldByCaller: true,
        });

        expect(result).toEqual({ changed: [], releasedStrays: 1 });
        expect(await reservationRows(tx, box.lineId)).toEqual([
          expect.objectContaining({ status: 'released', stateReason: 'alloc:ledger:e1' }),
        ]);
      });
    });

    it('키 잠금을 쥐고 바꿀 것이 있으면 입력 읽기는 두 번(어림·잠금 아래)이고 결과는 옵션 없이 한 것과 같다', async () => {
      const run = async (options: { sellableByCaller?: boolean; keyLocksHeldByCaller?: true }) => {
        let reads = 0;
        let outcome: { changed: unknown; confirmed: Record<string, number> } | undefined;
        await inRollbackTx(db, async (tx) => {
          const world = await seedWorld(tx, 5);
          const a = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-02T00:00:00Z' });
          const b = await addOrder(tx, wired, world, { qty: 4, discoveredAt: '2026-01-03T00:00:00Z' });
          await setDiscoveredAt(tx, b.salesOrderId, '2026-01-01T00:00:00Z');
          await acquireStockAvailabilityLocks(tx, [world]);
          const readInputs = jest.spyOn(inputsModule, 'readAllocationInputs');
          const result = await settler.settle([world], LEDGER, tx, options);
          reads = readInputs.mock.calls.length;
          readInputs.mockRestore();
          const confirmed = await confirmedByLine(tx, world);
          // 줄 id 는 실행마다 다르다 — 순서대로 a, b 로 바꿔 견준다
          outcome = {
            changed: result.changed.map(({ lineId, fromQty, toQty }) => ({
              line: lineId === a.lineId ? 'a' : 'b',
              fromQty,
              toQty,
            })),
            confirmed: { a: confirmed[a.lineId], b: confirmed[b.lineId] },
          };
        });
        return { reads, outcome };
      };

      const plain = await run({ sellableByCaller: true });
      const held = await run({ sellableByCaller: true, keyLocksHeldByCaller: true });

      expect(plain.reads).toBe(2);
      expect(held.reads).toBe(2);
      expect(held.outcome).toEqual(plain.outcome);
      expect(held.outcome?.confirmed).toEqual({ a: 1, b: 4 });
    });
  });
});
