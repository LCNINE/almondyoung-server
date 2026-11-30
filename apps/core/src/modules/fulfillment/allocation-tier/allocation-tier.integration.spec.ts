import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { randomUUID } from 'crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as postgres from 'postgres';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { MetricsService } from '../../inventory/shared/services/metrics.service';
import { AllocationTierTargetDto, ChangeAllocationTierDto } from '../dto/allocation-tier.dto';
import {
  inRollbackTx,
  makeDb,
  makeDbService,
  receiveStock,
  seedMatching,
  seedSalesOrder,
  seedSku,
  wireLogistics,
  Wired,
} from '../services/__support__';
import { seedHandedOverOrder } from '../services/__support__/sellmate-handed-over-fixtures';
import {
  addOrder,
  addStock,
  Box,
  putInBatch,
  seedWorld,
  setDiscoveredAt,
  World,
} from '../stock-allocation/__support__/allocation-world';
import { StockAllocationJudge } from '../stock-allocation/stock-allocation.judge';
import { wireAllocationTier } from './__support__/allocation-tier-wiring';
import { AllocationTierReader } from './allocation-tier.reader';
import { AllocationTierManager } from './allocation-tier.manager';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

const REASON = { reason: '급함', reasonCode: 'promised_next_arrival' } as const;

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** 순위 명령 — 운영처럼 실패하면 그 트랜잭션째 되돌린다(savepoint). */
async function settledOf<T>(tx: DbTx, body: (savepoint: DbTx) => Promise<T>): Promise<Outcome<T>> {
  try {
    return { ok: true, value: await tx.transaction((savepoint) => body(savepoint as unknown as DbTx)) };
  } catch (error) {
    return { ok: false, error };
  }
}

function codeOf(outcome: Outcome<unknown>): string {
  if (outcome.ok) throw new Error('거절될 줄 알았는데 끝났다');
  if (!(outcome.error instanceof ConflictError)) throw outcome.error;
  expect(outcome.error.getHttpStatus()).toBe(409);
  return outcome.error.getErrorCode();
}

async function itemOf(tx: DbTx, box: Box): Promise<string> {
  const [line] = await tx
    .select({ itemId: wmsTables.shipmentLines.fulfillmentOrderItemId })
    .from(wmsTables.shipmentLines)
    .where(eq(wmsTables.shipmentLines.id, box.lineId));
  return line.itemId;
}

async function tierOf(tx: DbTx, itemId: string): Promise<string> {
  const [item] = await tx
    .select({ tier: wmsTables.fulfillmentOrderItems.allocationTier })
    .from(wmsTables.fulfillmentOrderItems)
    .where(eq(wmsTables.fulfillmentOrderItems.id, itemId));
  return item.tier;
}

async function confirmedOf(tx: DbTx, box: Box): Promise<number> {
  const rows = await tx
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

/** 그 창고의 예약 행 전부(바뀌지 않았는지 견줄 모양) */
async function reservationRowsOf(tx: DbTx, world: World) {
  return tx
    .select({
      id: wmsTables.stockReservations.id,
      status: wmsTables.stockReservations.status,
      quantity: wmsTables.stockReservations.quantity,
      stateReason: wmsTables.stockReservations.stateReason,
      updatedAt: wmsTables.stockReservations.updatedAt,
    })
    .from(wmsTables.stockReservations)
    .where(eq(wmsTables.stockReservations.warehouseId, world.warehouseId))
    .orderBy(wmsTables.stockReservations.id);
}

async function changesByKey(tx: DbTx, idempotencyKey: string) {
  return tx
    .select()
    .from(wmsTables.allocationTierChanges)
    .where(eq(wmsTables.allocationTierChanges.idempotencyKey, idempotencyKey));
}

describeIfDb('순위 명령 — 미리보기·적용·기록 (DB integration)', () => {
  jest.setTimeout(60_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let wired: Wired;
  let reader: AllocationTierReader;
  let manager: AllocationTierManager;
  let judge: StockAllocationJudge;
  const actor = { id: randomUUID(), roles: ['master'] };

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
    const dbService = makeDbService(db);
    wired = wireLogistics(dbService, 'v2');
    ({ reader, manager } = wireAllocationTier(dbService, wired.allocationSettler, wired.workflowGate));
    judge = new StockAllocationJudge(dbService, { setStockAllocationDrift: jest.fn() } as unknown as MetricsService);
  });

  afterAll(async () => {
    await client.end();
  });

  const preview = (tx: DbTx, target: AllocationTierTargetDto) => reader.preview(target, tx);
  const change = (tx: DbTx, dto: ChangeAllocationTierDto, key = `tier-${randomUUID()}`) =>
    settledOf(tx, (savepoint) => manager.change(dto, key, actor, savepoint));

  /** 재고 4. A(3, 먼저 발견) 가 3, B(4) 가 1 을 쥐고 있다 */
  async function twoOrders(tx: DbTx) {
    const world = await seedWorld(tx, 4);
    const a = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-01T00:00:00Z' });
    const b = await addOrder(tx, wired, world, { qty: 4, discoveredAt: '2026-01-02T00:00:00Z' });
    return { world, a, b };
  }

  /** 두 SKU 를 두 주문 라인으로 담은 주문 하나(세트가 아니다) — 상자 하나에 줄 둘 */
  async function twoSkuOrder(
    tx: DbTx,
    world: World,
    args: { secondSkuId: string; qty: number; secondQty: number; discoveredAt: string },
  ) {
    const first = { variantId: randomUUID(), quantity: args.qty };
    const second = { variantId: randomUUID(), quantity: args.secondQty };
    const { salesOrderId } = await seedSalesOrder(tx, { lines: [first, second] });
    await setDiscoveredAt(tx, salesOrderId, args.discoveredAt);
    await seedMatching(tx, { variantId: first.variantId, skuId: world.skuId });
    await seedMatching(tx, { variantId: second.variantId, skuId: args.secondSkuId });
    await wired.fulfillments.create({ salesOrderId, warehouseId: world.warehouseId }, tx);
    const items = await tx
      .select({
        id: wmsTables.fulfillmentOrderItems.id,
        skuId: wmsTables.fulfillmentOrderItems.skuId,
        fulfillmentOrderId: wmsTables.fulfillmentOrderItems.fulfillmentOrderId,
      })
      .from(wmsTables.fulfillmentOrderItems)
      .where(eq(wmsTables.fulfillmentOrderItems.salesOrderId, salesOrderId));
    const firstItem = items.find((item) => item.skuId === world.skuId);
    const secondItem = items.find((item) => item.skuId === args.secondSkuId);
    if (!firstItem || !secondItem) throw new Error('두 SKU 주문의 항목이 없다');
    return { salesOrderId, fulfillmentOrderId: firstItem.fulfillmentOrderId, firstItem, secondItem };
  }

  it('미리 본 대로 적용된다 — 기록·항목·예약이 한 트랜잭션에 남는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { world, a, b } = await twoOrders(tx);
      const bItem = await itemOf(tx, b);
      const target = { fulfillmentOrderId: b.fulfillmentOrderId, tier: 'priority' as const };

      const seen = await preview(tx, target);
      expect(seen.blocked).toBeNull();
      expect(seen.nothingToChange).toBe(false);
      expect(seen.gains).toEqual([
        expect.objectContaining({ fromQty: 1, toQty: 4, readyBefore: false, readyAfter: true }),
      ]);
      expect(seen.losses).toEqual([
        expect.objectContaining({ fromQty: 3, toQty: 0, readyBefore: true, readyAfter: false }),
      ]);

      const key = `tier-${randomUUID()}`;
      const applied = await change(tx, { ...target, ...REASON, previewToken: seen.token }, key);
      if (!applied.ok) throw applied.error;
      const result = applied.value;

      expect(result.gains).toEqual(seen.gains);
      expect(result.losses).toEqual(seen.losses);
      expect(result.changedItems).toBe(1);
      const [record] = await changesByKey(tx, key);
      expect(record).toMatchObject({
        id: result.changeId,
        actorId: actor.id,
        reason: '다음 입고 때 먼저 보내기로 함',
        reasonCode: 'promised_next_arrival',
        previewToken: seen.token,
      });
      const changeId = record.id;
      expect(
        await tx
          .select()
          .from(wmsTables.allocationTierChangeItems)
          .where(eq(wmsTables.allocationTierChangeItems.changeId, changeId)),
      ).toEqual([{ changeId, fulfillmentOrderItemId: bItem, fromTier: 'normal', toTier: 'priority' }]);
      const effects = await tx
        .select()
        .from(wmsTables.allocationTierChangeEffects)
        .where(eq(wmsTables.allocationTierChangeEffects.changeId, changeId));
      expect(effects.map((effect) => [effect.shipmentLineId, effect.fromQty, effect.toQty]).sort()).toEqual(
        [
          [a.lineId, 3, 0],
          [b.lineId, 1, 4],
        ].sort(),
      );
      expect(await tierOf(tx, bItem)).toBe('priority');
      expect([await confirmedOf(tx, a), await confirmedOf(tx, b)]).toEqual([0, 4]);
      const released = await tx
        .select({ stateReason: wmsTables.stockReservations.stateReason })
        .from(wmsTables.stockReservations)
        .where(
          and(
            eq(wmsTables.stockReservations.shipmentLineId, a.lineId),
            eq(wmsTables.stockReservations.status, 'released'),
          ),
        );
      expect(released).toEqual([{ stateReason: `alloc:tier-change:${changeId}` }]);
      expect(await judge.judgeIn(tx, [world])).toMatchObject({ driftedLines: 0, strayReservations: 0 });
    });
  });

  it('미리 본 뒤 입고가 끼어들면 409 ALLOCATION_TIER_PREVIEW_STALE 이고 아무것도 안 바뀐다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { world, a, b } = await twoOrders(tx);
      const bItem = await itemOf(tx, b);
      const target = { fulfillmentOrderId: b.fulfillmentOrderId, tier: 'priority' as const };
      const seen = await preview(tx, target);
      // 입고 2 — A 3, B 3 이 된다. 미리 본 «B 1 → 4, A 3 → 0» 은 더 이상 맞지 않는다
      await receiveStock(wired.command, tx, { ...world, quantity: 2 });
      const before = await reservationRowsOf(tx, world);

      const key = `tier-${randomUUID()}`;
      const outcome = await change(tx, { ...target, ...REASON, previewToken: seen.token }, key);

      expect(codeOf(outcome)).toBe('ALLOCATION_TIER_PREVIEW_STALE');
      expect(await tierOf(tx, bItem)).toBe('normal');
      expect(await changesByKey(tx, key)).toEqual([]);
      expect(await reservationRowsOf(tx, world)).toEqual(before);
      expect([await confirmedOf(tx, a), await confirmedOf(tx, b)]).toEqual([3, 3]);
    });
  });

  it('같은 Idempotency-Key 로 다시 보내면 첫 응답을 그대로 받고 기록은 하나다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { world, b } = await twoOrders(tx);
      const target = { fulfillmentOrderId: b.fulfillmentOrderId, tier: 'priority' as const };
      const seen = await preview(tx, target);
      const dto = { ...target, ...REASON, previewToken: seen.token };
      const key = `tier-${randomUUID()}`;

      const first = await change(tx, dto, key);
      const afterFirst = await reservationRowsOf(tx, world);
      const second = await change(tx, dto, key);

      if (!first.ok) throw first.error;
      expect(second).toEqual({ ok: true, value: first.value });
      expect(await changesByKey(tx, key)).toHaveLength(1);
      expect(await reservationRowsOf(tx, world)).toEqual(afterFirst);
    });
  });

  it('성공한 뒤 주문이 전량 취소돼도 같은 Idempotency-Key 재전송은 첫 응답 그대로다 — 새 키는 404', async () => {
    await inRollbackTx(db, async (tx) => {
      const { b } = await twoOrders(tx);
      const bItem = await itemOf(tx, b);
      const target = { fulfillmentOrderId: b.fulfillmentOrderId, tier: 'priority' as const };
      const seen = await preview(tx, target);
      const dto = { ...target, ...REASON, previewToken: seen.token };
      const key = `tier-${randomUUID()}`;
      const first = await change(tx, dto, key);
      if (!first.ok) throw first.error;

      // 주문이 전량 취소된 모습 — 대상이 될 살아 있는 항목이 없다(읽기만 보므로 항목만 고친다)
      await tx
        .update(wmsTables.fulfillmentOrderItems)
        .set({ canceledQty: 4 })
        .where(eq(wmsTables.fulfillmentOrderItems.id, bItem));

      expect(await change(tx, dto, key)).toEqual({ ok: true, value: first.value });
      const fresh = await change(tx, dto);
      expect(fresh.ok ? null : fresh.error).toBeInstanceOf(NotFoundError);
      expect(fresh.ok ? null : fresh.error).toMatchObject({ message: '바꿀 수 있는 항목이 없습니다' });
      expect(await changesByKey(tx, key)).toHaveLength(1);
    });
  });

  it('상자가 전부 작업 중이면 순위와 기록만 남고 예약 행은 한 줄도 안 바뀐다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { world, b } = await twoOrders(tx);
      const bItem = await itemOf(tx, b);
      await putInBatch(tx, world, b.shipmentId);
      const before = await reservationRowsOf(tx, world);
      const target = { fulfillmentOrderId: b.fulfillmentOrderId, tier: 'priority' as const };

      const seen = await preview(tx, target);
      expect(seen).toMatchObject({ gains: [], losses: [], blocked: null });
      expect(seen.unaffected).toEqual([expect.objectContaining({ reason: 'in_progress' })]);
      const key = `tier-${randomUUID()}`;
      const applied = await change(tx, { ...target, ...REASON, previewToken: seen.token }, key);

      if (!applied.ok) throw applied.error;
      expect(applied.value).toMatchObject({ changedItems: 1, gains: [], losses: [] });
      const [record] = await changesByKey(tx, key);
      expect(record.id).toBe(applied.value.changeId);
      expect(await tierOf(tx, bItem)).toBe('priority');
      expect(
        await tx
          .select()
          .from(wmsTables.allocationTierChangeEffects)
          .where(eq(wmsTables.allocationTierChangeEffects.changeId, record.id)),
      ).toEqual([]);
      expect(await reservationRowsOf(tx, world)).toEqual(before);
    });
  });

  it('주문 라인을 주면 세트의 항목 전부가 같은 순위가 된다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 0);
      const { skuId: secondSku } = await seedSku(tx, world.holderId);
      await addStock(tx, world, 1, secondSku);
      // 세트 하나(두 SKU) 를 담은 주문 라인 — 출고주문 항목 둘이 같은 주문 라인을 가리킨다
      const variantId = randomUUID();
      const { salesOrderId } = await seedSalesOrder(tx, { lines: [{ variantId, quantity: 1 }] });
      await setDiscoveredAt(tx, salesOrderId, '2026-01-02T00:00:00Z');
      const { matchingId } = await seedMatching(tx, { variantId, skuId: world.skuId });
      await tx
        .insert(wmsTables.productVariantSkuLinks)
        .values({ productMatchingId: matchingId, skuId: secondSku, quantity: 1 });
      await wired.fulfillments.create({ salesOrderId, warehouseId: world.warehouseId }, tx);
      const items = await tx
        .select({ id: wmsTables.fulfillmentOrderItems.id, skuId: wmsTables.fulfillmentOrderItems.skuId })
        .from(wmsTables.fulfillmentOrderItems)
        .where(eq(wmsTables.fulfillmentOrderItems.salesOrderId, salesOrderId));
      expect(items).toHaveLength(2);
      const first = items.find((item) => item.skuId === world.skuId);
      if (!first) throw new Error('세트의 첫 SKU 항목이 없다');

      const target = { fulfillmentOrderItemIds: [first.id], tier: 'low' as const };
      const seen = await preview(tx, target);
      const applied = await change(tx, { ...target, ...REASON, previewToken: seen.token });

      if (!applied.ok) throw applied.error;
      expect(applied.value.changedItems).toBe(2);
      const tiers = await tx
        .select({ tier: wmsTables.fulfillmentOrderItems.allocationTier })
        .from(wmsTables.fulfillmentOrderItems)
        .where(
          inArray(
            wmsTables.fulfillmentOrderItems.id,
            items.map((item) => item.id),
          ),
        );
      expect(tiers).toEqual([{ tier: 'low' }, { tier: 'low' }]);
    });
  });

  it('셀메이트에 넘긴 주문은 409 ALLOCATION_TIER_BLOCKED 다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { world, b } = await twoOrders(tx);
      await seedHandedOverOrder(tx, b.salesOrderId);
      const before = await reservationRowsOf(tx, world);
      const target = { fulfillmentOrderId: b.fulfillmentOrderId, tier: 'hold' as const };

      const seen = await preview(tx, target);
      expect(seen.blocked).toBe('handed_over');
      const key = `tier-${randomUUID()}`;
      const outcome = await change(tx, { ...target, ...REASON, previewToken: seen.token }, key);

      expect(codeOf(outcome)).toBe('ALLOCATION_TIER_BLOCKED');
      expect(await tierOf(tx, await itemOf(tx, b))).toBe('normal');
      expect(await changesByKey(tx, key)).toEqual([]);
      expect(await reservationRowsOf(tx, world)).toEqual(before);
    });
  });

  it('이미 그 순위인 주문은 changedItems 0 이고 기록을 남기지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { world, b } = await twoOrders(tx);
      // 저장된 배정을 함수와 어긋나게 둔다 — 미리보기가 그 어긋남을 «얻고 잃음»으로 보이면 적용(맞추지 않음)과 갈린다
      await setDiscoveredAt(tx, b.salesOrderId, '2025-12-31T00:00:00Z');
      expect((await judge.judgeIn(tx, [world])).driftedLines).toBeGreaterThan(0);
      const target = { fulfillmentOrderId: b.fulfillmentOrderId, tier: 'normal' as const };
      const seen = await preview(tx, target);
      expect(seen).toMatchObject({ nothingToChange: true, gains: [], losses: [] });

      const key = `tier-${randomUUID()}`;
      const applied = await change(tx, { ...target, ...REASON, previewToken: seen.token }, key);

      expect(applied).toEqual({ ok: true, value: { changeId: null, changedItems: 0, gains: [], losses: [] } });
      expect(await changesByKey(tx, key)).toEqual([]);
    });
  });

  it('보류한 주문을 보통으로 되돌리면 발견 순 제자리에서 다시 받는다', async () => {
    await inRollbackTx(db, async (tx) => {
      // 재고 1 — 먼저 발견한 A 가 쥐고 B 는 기다린다
      const world = await seedWorld(tx, 1);
      const a = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-01T00:00:00Z' });
      const b = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-02T00:00:00Z' });
      const setTierOfA = async (tier: 'hold' | 'normal') => {
        const target = { fulfillmentOrderId: a.fulfillmentOrderId, tier };
        const seen = await preview(tx, target);
        const applied = await change(tx, { ...target, reason: '되돌림', reasonCode: 'undo', previewToken: seen.token });
        if (!applied.ok) throw applied.error;
      };

      await setTierOfA('hold');
      expect([await confirmedOf(tx, a), await confirmedOf(tx, b)]).toEqual([0, 1]);

      await setTierOfA('normal');
      expect([await confirmedOf(tx, a), await confirmedOf(tx, b)]).toEqual([1, 0]);
      expect(await judge.judgeIn(tx, [world])).toMatchObject({ driftedLines: 0, strayReservations: 0 });
    });
  });
  it('미리 본 뒤 다른 SKU 가 입고돼 잃는 주문의 ready 만 뒤집히면 409 ALLOCATION_TIER_PREVIEW_STALE 이고 아무것도 안 바뀐다', async () => {
    await inRollbackTx(db, async (tx) => {
      // 재고 4. A(먼저 발견) 는 SKU1 3 + SKU2 1 을 담았고 SKU2 재고가 없어 못 나간다. B(SKU1 4) 는 1 을 쥐었다
      const world = await seedWorld(tx, 4);
      const { skuId: secondSkuId } = await seedSku(tx, world.holderId);
      await twoSkuOrder(tx, world, {
        secondSkuId,
        qty: 3,
        secondQty: 1,
        discoveredAt: '2026-01-01T00:00:00Z',
      });
      const b = await addOrder(tx, wired, world, { qty: 4, discoveredAt: '2026-01-02T00:00:00Z' });
      const target = { fulfillmentOrderId: b.fulfillmentOrderId, tier: 'priority' as const };
      const seen = await preview(tx, target);
      // «A 는 어차피 못 나가던 주문» 을 보고 누른다
      expect(seen.losses).toEqual([expect.objectContaining({ fromQty: 3, toQty: 0, readyBefore: false })]);

      // SKU2 가 1 들어와 A 가 나갈 수 있게 됐다 — SKU1 의 줄별 from→to 는 그대로다
      await receiveStock(wired.command, tx, { ...world, skuId: secondSkuId, quantity: 1 });
      const again = await preview(tx, target);
      expect(again.losses).toEqual([expect.objectContaining({ fromQty: 3, toQty: 0, readyBefore: true })]);
      expect(again.gains.map((line) => [line.fromQty, line.toQty])).toEqual(
        seen.gains.map((line) => [line.fromQty, line.toQty]),
      );
      const before = await reservationRowsOf(tx, world);

      const key = `tier-${randomUUID()}`;
      const outcome = await change(tx, { ...target, ...REASON, previewToken: seen.token }, key);

      expect(codeOf(outcome)).toBe('ALLOCATION_TIER_PREVIEW_STALE');
      expect(await tierOf(tx, await itemOf(tx, b))).toBe('normal');
      expect(await changesByKey(tx, key)).toEqual([]);
      expect(await reservationRowsOf(tx, world)).toEqual(before);
    });
  });

  it('fulfillmentOrderId 와 fulfillmentOrderItemIds 를 둘 다 주거나 둘 다 빼면 400 이다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { b } = await twoOrders(tx);
      const bItem = await itemOf(tx, b);
      const both = { fulfillmentOrderId: b.fulfillmentOrderId, fulfillmentOrderItemIds: [bItem], tier: 'low' as const };

      await expect(preview(tx, both)).rejects.toBeInstanceOf(BadRequestError);
      await expect(preview(tx, { tier: 'low' })).rejects.toBeInstanceOf(BadRequestError);
      const applied = await change(tx, { ...both, ...REASON, previewToken: 'x' });
      expect(applied.ok ? null : applied.error).toBeInstanceOf(BadRequestError);
    });
  });

  it('없는 출고주문·항목 id 는 404 다', async () => {
    await inRollbackTx(db, async (tx) => {
      await expect(preview(tx, { fulfillmentOrderId: randomUUID(), tier: 'low' })).rejects.toBeInstanceOf(
        NotFoundError,
      );
      await expect(preview(tx, { fulfillmentOrderItemIds: [randomUUID()], tier: 'low' })).rejects.toBeInstanceOf(
        NotFoundError,
      );
    });
  });

  it('항목 id 로 준 것 가운데 살아 있지 않은 항목은 빼고, 남는 것이 없으면 404 다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { a, b } = await twoOrders(tx);
      const aItem = await itemOf(tx, a);
      const bItem = await itemOf(tx, b);
      // A 의 항목이 전량 취소된 모습(읽기만 하는 미리보기라 상자는 그대로 둔다)
      await tx
        .update(wmsTables.fulfillmentOrderItems)
        .set({ canceledQty: 3 })
        .where(eq(wmsTables.fulfillmentOrderItems.id, aItem));

      await expect(preview(tx, { fulfillmentOrderItemIds: [aItem], tier: 'low' })).rejects.toBeInstanceOf(
        NotFoundError,
      );
      const mixed = await preview(tx, { fulfillmentOrderItemIds: [aItem, bItem], tier: 'low' });
      const bOnly = await preview(tx, { fulfillmentOrderItemIds: [bItem], tier: 'low' });
      expect(mixed.token).toBe(bOnly.token);
      expect(mixed.orderNos).toEqual(bOnly.orderNos);
    });
  });

  it('일부 항목만 이미 그 순위면 기록의 항목에는 바뀌는 항목만 적힌다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const { skuId: secondSkuId } = await seedSku(tx, world.holderId);
      const order = await twoSkuOrder(tx, world, {
        secondSkuId,
        qty: 1,
        secondQty: 1,
        discoveredAt: '2026-01-01T00:00:00Z',
      });
      const first = { fulfillmentOrderItemIds: [order.firstItem.id], tier: 'low' as const };
      const seenFirst = await preview(tx, first);
      const firstApplied = await change(tx, { ...first, ...REASON, previewToken: seenFirst.token });
      if (!firstApplied.ok) throw firstApplied.error;
      expect(firstApplied.value.changedItems).toBe(1);

      const whole = { fulfillmentOrderId: order.fulfillmentOrderId, tier: 'low' as const };
      const seen = await preview(tx, whole);
      expect(seen.nothingToChange).toBe(false);
      const key = `tier-${randomUUID()}`;
      const applied = await change(tx, { ...whole, ...REASON, previewToken: seen.token }, key);

      if (!applied.ok) throw applied.error;
      expect(applied.value.changedItems).toBe(1);
      const [record] = await changesByKey(tx, key);
      expect(
        await tx
          .select({
            itemId: wmsTables.allocationTierChangeItems.fulfillmentOrderItemId,
            fromTier: wmsTables.allocationTierChangeItems.fromTier,
            toTier: wmsTables.allocationTierChangeItems.toTier,
          })
          .from(wmsTables.allocationTierChangeItems)
          .where(eq(wmsTables.allocationTierChangeItems.changeId, record.id)),
      ).toEqual([{ itemId: order.secondItem.id, fromTier: 'normal', toTier: 'low' }]);
    });
  });

  it('항목 id 로 줄 때 세트 확장은 다른 출고주문의 항목을 끌어오지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { a, b } = await twoOrders(tx);
      const aItem = await itemOf(tx, a);
      const bItem = await itemOf(tx, b);
      // 다른 출고주문의 항목이 같은 주문 라인 참조를 가진 모습
      const [{ salesOrderLineId }] = await tx
        .select({ salesOrderLineId: wmsTables.fulfillmentOrderItems.salesOrderLineId })
        .from(wmsTables.fulfillmentOrderItems)
        .where(eq(wmsTables.fulfillmentOrderItems.id, aItem));
      await tx
        .update(wmsTables.fulfillmentOrderItems)
        .set({ salesOrderLineId })
        .where(eq(wmsTables.fulfillmentOrderItems.id, bItem));
      const target = { fulfillmentOrderItemIds: [aItem], tier: 'low' as const };
      const seen = await preview(tx, target);

      const applied = await change(tx, { ...target, ...REASON, previewToken: seen.token });

      if (!applied.ok) throw applied.error;
      expect(applied.value.changedItems).toBe(1);
      expect([await tierOf(tx, aItem), await tierOf(tx, bItem)]).toEqual(['low', 'normal']);
    });
  });

  it('감사 기록이 남는다 — action 과 metadata 의 changeId·items', async () => {
    await inRollbackTx(db, async (tx) => {
      const { b } = await twoOrders(tx);
      const bItem = await itemOf(tx, b);
      const target = { fulfillmentOrderId: b.fulfillmentOrderId, tier: 'priority' as const };
      const seen = await preview(tx, target);
      const applied = await change(tx, { ...target, ...REASON, previewToken: seen.token });
      if (!applied.ok) throw applied.error;

      const logs = await tx
        .select({ action: wmsTables.auditLogs.action, metadata: wmsTables.auditLogs.metadata })
        .from(wmsTables.auditLogs)
        .where(and(eq(wmsTables.auditLogs.userId, actor.id), eq(wmsTables.auditLogs.action, 'allocation.tier_change')));
      const mine = logs.filter(
        (log) => (log.metadata as { changeId?: string } | null)?.changeId === applied.value.changeId,
      );
      expect(mine).toHaveLength(1);
      expect(mine[0].metadata).toMatchObject({
        changeId: applied.value.changeId,
        items: [{ fulfillmentOrderItemId: bItem, fromTier: 'normal', toTier: 'priority' }],
        gains: applied.value.gains,
        losses: applied.value.losses,
      });
    });
  });
});
