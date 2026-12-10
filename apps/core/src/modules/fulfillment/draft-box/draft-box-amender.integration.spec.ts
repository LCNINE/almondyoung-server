import { randomUUID } from 'crypto';
import { and, eq, sql } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { inRollbackTx, makeDb, makeDbService, wireLogistics, Wired } from '../services/__support__';
import { FulfillmentInvariantService } from '../services/fulfillment-invariant.service';
import { boxTarget } from './box-target';
import { DraftBoxAmender } from './draft-box-amender';
import { boxLinesOf, itemsOf, seedOrderWithDraftBox, seedStockedSku } from './__support__/draft-box-fixtures';
import { MetricsService } from '../../inventory/shared/services/metrics.service';
import { addOrder, addSku, Box, seedWorld, setTier, World } from '../stock-allocation/__support__/allocation-world';
import { StockAllocationJudge } from '../stock-allocation/stock-allocation.judge';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;
const actor = { id: randomUUID() };

describeIfDb('DraftBoxAmender (#1063 스펙 §6.3)', () => {
  jest.setTimeout(120_000);
  const { sql: client, db } = makeDb(DATABASE_URL as string);
  afterAll(async () => {
    await client.end();
  });

  function wire(): { logistics: Wired; amender: DraftBoxAmender } {
    const dbService = makeDbService(db);
    const logistics = wireLogistics(dbService);
    const invariant = new FulfillmentInvariantService();
    const amender = new DraftBoxAmender(
      dbService,
      logistics.shipmentReservations,
      invariant,
      new AuditService(dbService),
      logistics.allocationSettler,
    );
    return { logistics, amender };
  }

  const target = (lineId: string, units: number, items: Array<{ skuId: string; qtyPerUnit: number }>) =>
    boxTarget(new Map([[lineId, units]]), new Map([[lineId, items]]));

  async function foTotals(tx: DbTx, fulfillmentOrderId: string) {
    const [fo] = await tx
      .select({ totalItems: wmsTables.fulfillmentOrders.totalItems, totalQty: wmsTables.fulfillmentOrders.totalQty })
      .from(wmsTables.fulfillmentOrders)
      .where(eq(wmsTables.fulfillmentOrders.id, fulfillmentOrderId));
    return fo;
  }

  async function confirmedReservedQty(tx: DbTx, shipmentLineId: string): Promise<number> {
    const rows = await tx
      .select({ quantity: wmsTables.stockReservations.quantity })
      .from(wmsTables.stockReservations)
      .where(
        and(
          eq(wmsTables.stockReservations.shipmentLineId, shipmentLineId),
          eq(wmsTables.stockReservations.status, 'confirmed'),
        ),
      );
    return rows.reduce((total, row) => total + row.quantity, 0);
  }

  async function shipment(tx: DbTx, id: string) {
    const [row] = await tx.select().from(wmsTables.shipments).where(eq(wmsTables.shipments.id, id));
    return row;
  }

  it('같은 SKU 의 1개당 수량을 늘리면 줄·FO 항목이 늘고 차이만큼 예약되며 기록이 남는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { logistics, amender } = wire();
      const fx = await seedOrderWithDraftBox(tx, logistics, { lines: [{ quantity: 3, qtyPerUnits: [1] }] });
      const [a] = fx.skuIdsByLine[0];
      const before = await shipment(tx, fx.shipmentId);

      const result = await amender.amend(
        fx.shipmentId,
        target(fx.lineIds[0], 3, [{ skuId: a, qtyPerUnit: 2 }]),
        'it',
        actor,
        tx,
      );

      expect(result).toMatchObject({
        changed: true,
        manifestVersion: before.manifestVersion + 1,
        tombstoneShipmentId: null,
      });
      expect(await boxLinesOf(tx, fx.shipmentId)).toMatchObject([{ skuId: a, qty: 6, reservedQty: 6 }]);
      expect(await itemsOf(tx, fx.fulfillmentOrderId)).toMatchObject([{ skuId: a, qty: 6, canceledQty: 0 }]);
      const [fo] = await tx
        .select()
        .from(wmsTables.fulfillmentOrders)
        .where(eq(wmsTables.fulfillmentOrders.id, fx.fulfillmentOrderId));
      expect(fo).toMatchObject({ totalItems: 1, totalQty: 6 });
      const [op] = await tx
        .select()
        .from(wmsTables.shipmentOperations)
        .where(eq(wmsTables.shipmentOperations.id, result.operationId ?? ''));
      expect(op).toMatchObject({ type: 'amend', status: 'completed', operatorId: actor.id });
      expect((await shipment(tx, fx.shipmentId)).status).toBe('draft');
    });
  });

  it('SKU 교체: 옛 항목은 qty 0·canceledQty 0, 옛 줄은 묘비로, 새 항목·줄이 생겨 예약되고 배송 프로필을 다시 정한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { logistics, amender } = wire();
      const fx = await seedOrderWithDraftBox(tx, logistics, {
        lines: [{ quantity: 2, qtyPerUnits: [1] }],
        spareSkus: 1,
      });
      const [a] = fx.skuIdsByLine[0];
      const [b] = fx.spareSkuIds;
      const [profile] = await tx
        .insert(wmsTables.deliveryProfiles)
        .values({ name: `it-${randomUUID().slice(0, 8)}`, sourceType: 'in_house' })
        .returning();
      await tx.update(wmsTables.skus).set({ deliveryProfileId: profile.id }).where(eq(wmsTables.skus.id, b));

      const result = await amender.amend(
        fx.shipmentId,
        target(fx.lineIds[0], 2, [{ skuId: b, qtyPerUnit: 1 }]),
        'it',
        actor,
        tx,
      );

      expect(result.tombstoneShipmentId).not.toBeNull();
      expect(await boxLinesOf(tx, fx.shipmentId)).toMatchObject([{ skuId: b, qty: 2, reservedQty: 2 }]);
      const items = new Map((await itemsOf(tx, fx.fulfillmentOrderId)).map((item) => [item.skuId, item]));
      // canceledQty 가 0 이어야 출고 완료 판정(fullyShipped)이 이 FO 를 «취소 섞임»으로 보지 않는다
      expect(items.get(a)).toMatchObject({ qty: 0, canceledQty: 0 });
      expect(items.get(b)).toMatchObject({ qty: 2, canceledQty: 0 });
      expect((await shipment(tx, fx.shipmentId)).shippingProfileId).toBe(profile.id);
      expect((await shipment(tx, result.tombstoneShipmentId ?? '')).status).toBe('canceled');
      // qty 0 으로 대체된 옛 항목은 품목 수에 들지 않는다
      expect(await foTotals(tx, fx.fulfillmentOrderId)).toEqual({ totalItems: 1, totalQty: 2 });
    });
  });

  it('1개당 수량을 줄이면 줄·FO 항목 qty 가 줄고 그만큼 예약이 풀리며 묘비는 없다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { logistics, amender } = wire();
      const fx = await seedOrderWithDraftBox(tx, logistics, { lines: [{ quantity: 3, qtyPerUnits: [2] }] });
      const [a] = fx.skuIdsByLine[0];
      const [boxLine] = await boxLinesOf(tx, fx.shipmentId);
      expect(boxLine).toMatchObject({ skuId: a, qty: 6, reservedQty: 6 });

      const result = await amender.amend(
        fx.shipmentId,
        target(fx.lineIds[0], 3, [{ skuId: a, qtyPerUnit: 1 }]),
        'it',
        actor,
        tx,
      );

      expect(result).toMatchObject({ changed: true, tombstoneShipmentId: null });
      expect(await boxLinesOf(tx, fx.shipmentId)).toMatchObject([{ id: boxLine.id, skuId: a, qty: 3, reservedQty: 3 }]);
      expect(await itemsOf(tx, fx.fulfillmentOrderId)).toMatchObject([{ skuId: a, qty: 3, canceledQty: 0 }]);
      expect(await confirmedReservedQty(tx, boxLine.id)).toBe(3);
      expect(await foTotals(tx, fx.fulfillmentOrderId)).toEqual({ totalItems: 1, totalQty: 3 });
      await expect(
        new FulfillmentInvariantService().assertFulfillmentOrders([fx.fulfillmentOrderId], tx),
      ).resolves.toBeUndefined();
    });
  });

  it('A→B→A: 두 번째 교체는 qty 0 으로 남은 A 항목을 되살리고 항목을 새로 만들지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { logistics, amender } = wire();
      const fx = await seedOrderWithDraftBox(tx, logistics, {
        lines: [{ quantity: 2, qtyPerUnits: [1] }],
        spareSkus: 1,
      });
      const [a] = fx.skuIdsByLine[0];
      const [b] = fx.spareSkuIds;

      await amender.amend(fx.shipmentId, target(fx.lineIds[0], 2, [{ skuId: b, qtyPerUnit: 1 }]), 'it', actor, tx);
      const afterFirst = await itemsOf(tx, fx.fulfillmentOrderId);
      await amender.amend(fx.shipmentId, target(fx.lineIds[0], 2, [{ skuId: a, qtyPerUnit: 1 }]), 'it', actor, tx);

      const items = await itemsOf(tx, fx.fulfillmentOrderId);
      expect(items).toHaveLength(afterFirst.length);
      const bySku = new Map(items.map((item) => [item.skuId, item]));
      expect(bySku.get(a)).toMatchObject({ qty: 2, canceledQty: 0 });
      expect(bySku.get(b)).toMatchObject({ qty: 0, canceledQty: 0 });
      expect(await boxLinesOf(tx, fx.shipmentId)).toMatchObject([{ skuId: a, qty: 2, reservedQty: 2 }]);
      expect(await foTotals(tx, fx.fulfillmentOrderId)).toEqual({ totalItems: 1, totalQty: 2 });
      await expect(
        new FulfillmentInvariantService().assertFulfillmentOrders([fx.fulfillmentOrderId], tx),
      ).resolves.toBeUndefined();
    });
  });

  it('두 라인 상자에서 한 라인만 바꾸면 다른 라인의 줄은 그대로다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { logistics, amender } = wire();
      const fx = await seedOrderWithDraftBox(tx, logistics, {
        lines: [
          { quantity: 1, qtyPerUnits: [1] },
          { quantity: 2, qtyPerUnits: [1] },
        ],
        spareSkus: 1,
      });
      const other = fx.skuIdsByLine[1][0];

      await amender.amend(
        fx.shipmentId,
        target(fx.lineIds[0], 1, [{ skuId: fx.spareSkuIds[0], qtyPerUnit: 1 }]),
        'it',
        actor,
        tx,
      );

      const lines = await boxLinesOf(tx, fx.shipmentId);
      expect(lines.find((line) => line.salesOrderLineId === fx.lineIds[1])).toMatchObject({ skuId: other, qty: 2 });
    });
  });

  it('새 SKU 재고가 모자라면 가능한 만큼만 예약하고 상자는 draft 로 남는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { logistics, amender } = wire();
      const fx = await seedOrderWithDraftBox(tx, logistics, { lines: [{ quantity: 3, qtyPerUnits: [1] }] });
      const scarce = await seedStockedSku(tx, fx, 1);

      await amender.amend(fx.shipmentId, target(fx.lineIds[0], 3, [{ skuId: scarce, qtyPerUnit: 1 }]), 'it', actor, tx);

      expect(await boxLinesOf(tx, fx.shipmentId)).toMatchObject([{ skuId: scarce, qty: 3, reservedQty: 1 }]);
      expect((await shipment(tx, fx.shipmentId)).status).toBe('draft');
    });
  });

  it('차이가 없으면 아무것도 쓰지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { logistics, amender } = wire();
      const fx = await seedOrderWithDraftBox(tx, logistics, { lines: [{ quantity: 2, qtyPerUnits: [1] }] });
      const before = await shipment(tx, fx.shipmentId);

      const result = await amender.amend(
        fx.shipmentId,
        target(fx.lineIds[0], 2, [{ skuId: fx.skuIdsByLine[0][0], qtyPerUnit: 1 }]),
        'it',
        actor,
        tx,
      );

      expect(result).toEqual({
        changed: false,
        operationId: null,
        manifestVersion: before.manifestVersion,
        tombstoneShipmentId: null,
      });
      expect((await shipment(tx, fx.shipmentId)).manifestVersion).toBe(before.manifestVersion);
    });
  });

  it('draft 가 아닌 상자는 BOX_NOT_DRAFT', async () => {
    await inRollbackTx(db, async (tx) => {
      const { logistics, amender } = wire();
      const fx = await seedOrderWithDraftBox(tx, logistics, {
        lines: [{ quantity: 1, qtyPerUnits: [1] }],
        spareSkus: 1,
      });
      await tx.update(wmsTables.shipments).set({ status: 'planned' }).where(eq(wmsTables.shipments.id, fx.shipmentId));

      await expect(
        amender.amend(
          fx.shipmentId,
          target(fx.lineIds[0], 1, [{ skuId: fx.spareSkuIds[0], qtyPerUnit: 1 }]),
          'it',
          actor,
          tx,
        ),
      ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'BOX_NOT_DRAFT' }) });
    });
  });
  /** 줄을 바꾼 뒤 배정을 맞춘다 (재고 배정 설계 §3·§5) — 창고 하나·SKU 하나에 주문 둘을 얹는다 */
  describe('배정 맞추기', () => {
    const judgeOf = () =>
      new StockAllocationJudge(makeDbService(db), {
        setStockAllocationDrift: () => undefined,
      } as unknown as MetricsService);

    async function salesOrderLineOf(tx: DbTx, box: Box): Promise<string> {
      const [row] = await tx
        .select({ salesOrderLineId: wmsTables.fulfillmentOrderItems.salesOrderLineId })
        .from(wmsTables.shipmentLines)
        .innerJoin(
          wmsTables.fulfillmentOrderItems,
          eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
        )
        .where(eq(wmsTables.shipmentLines.id, box.lineId));
      if (!row?.salesOrderLineId) throw new Error(`box line ${box.lineId} has no sales order line`);
      return row.salesOrderLineId;
    }

    async function confirmedOf(tx: DbTx, shipmentId: string): Promise<number> {
      return (await boxLinesOf(tx, shipmentId)).reduce((total, line) => total + line.reservedQty, 0);
    }

    async function noDrift(tx: DbTx, world: World, skuIds: string[] = [world.skuId]) {
      const summary = await judgeOf().judgeIn(
        tx,
        skuIds.map((skuId) => ({ warehouseId: world.warehouseId, skuId })),
      );
      expect({ driftedLines: summary.driftedLines, strayReservations: summary.strayReservations }).toEqual({
        driftedLines: 0,
        strayReservations: 0,
      });
    }

    it('수량을 줄이면 놓은 재고가 같은 트랜잭션에서 다음 주문으로 간다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { logistics, amender } = wire();
        // 재고 4. 먼저 발견한 A 가 4 를 다 쥐고, 뒤의 B 는 하나도 못 받았다
        const world = await seedWorld(tx, 4);
        const a = await addOrder(tx, logistics, world, { qty: 4, discoveredAt: '2026-01-01T00:00:00Z' });
        const b = await addOrder(tx, logistics, world, { qty: 2, discoveredAt: '2026-01-02T00:00:00Z' });
        expect([await confirmedOf(tx, a.shipmentId), await confirmedOf(tx, b.shipmentId)]).toEqual([4, 0]);

        await amender.amend(
          a.shipmentId,
          target(await salesOrderLineOf(tx, a), 2, [{ skuId: world.skuId, qtyPerUnit: 1 }]),
          'it',
          actor,
          tx,
        );

        expect(await boxLinesOf(tx, a.shipmentId)).toMatchObject([{ qty: 2, reservedQty: 2 }]);
        expect(await boxLinesOf(tx, b.shipmentId)).toMatchObject([{ qty: 2, reservedQty: 2 }]);
        await noDrift(tx, world);
      });
    });

    it('수량을 늘리면 발견 순에 따라 받는다 — 뒤 주문이 쥔 재고도 가져온다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { logistics, amender } = wire();
        // 재고 4. A(01-01) 2, B(01-02) 2 — 둘 다 받았다
        const world = await seedWorld(tx, 4);
        const a = await addOrder(tx, logistics, world, { qty: 2, discoveredAt: '2026-01-01T00:00:00Z' });
        const b = await addOrder(tx, logistics, world, { qty: 2, discoveredAt: '2026-01-02T00:00:00Z' });

        // A 의 1개당 수량을 2 로 — A 는 4 가 필요하고, 먼저 발견했으니 B 의 2 를 가져온다
        await amender.amend(
          a.shipmentId,
          target(await salesOrderLineOf(tx, a), 2, [{ skuId: world.skuId, qtyPerUnit: 2 }]),
          'it',
          actor,
          tx,
        );

        expect(await boxLinesOf(tx, a.shipmentId)).toMatchObject([{ qty: 4, reservedQty: 4 }]);
        expect(await boxLinesOf(tx, b.shipmentId)).toMatchObject([{ qty: 2, reservedQty: 0 }]);
        await noDrift(tx, world);
      });
    });

    it('보류한 주문에서 SKU 를 바꾸면 새 항목도 보류다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { logistics, amender } = wire();
        const world = await seedWorld(tx, 2);
        const swapTo = await addSku(tx, world, 2);
        const held = await addOrder(tx, logistics, world, { qty: 2, discoveredAt: '2026-01-01T00:00:00Z' });
        await setTier(tx, held, 'hold');
        await logistics.allocationSettler.settle(
          [{ warehouseId: world.warehouseId, skuId: world.skuId }],
          { kind: 'tier-change', changeId: randomUUID() },
          tx,
        );

        await amender.amend(
          held.shipmentId,
          target(await salesOrderLineOf(tx, held), 2, [{ skuId: swapTo, qtyPerUnit: 1 }]),
          'it',
          actor,
          tx,
        );

        const items = await tx
          .select({
            skuId: wmsTables.fulfillmentOrderItems.skuId,
            tier: wmsTables.fulfillmentOrderItems.allocationTier,
          })
          .from(wmsTables.fulfillmentOrderItems)
          .where(eq(wmsTables.fulfillmentOrderItems.fulfillmentOrderId, held.fulfillmentOrderId));
        expect(items.find((item) => item.skuId === swapTo)?.tier).toBe('hold');
        // 보류라 새 SKU 재고를 잡지 않는다
        expect(await boxLinesOf(tx, held.shipmentId)).toMatchObject([{ skuId: swapTo, qty: 2, reservedQty: 0 }]);
        await noDrift(tx, world, [world.skuId, swapTo]);
      });
    });

    it('보류한 주문에 (교체가 아니라) SKU 를 더하면 새 항목도 보류다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { logistics, amender } = wire();
        const world = await seedWorld(tx, 2);
        const added = await addSku(tx, world, 2);
        const held = await addOrder(tx, logistics, world, { qty: 2, discoveredAt: '2026-01-01T00:00:00Z' });
        await setTier(tx, held, 'hold');
        await logistics.allocationSettler.settle(
          [{ warehouseId: world.warehouseId, skuId: world.skuId }],
          { kind: 'tier-change', changeId: randomUUID() },
          tx,
        );

        // 원래 SKU 는 그대로 두고 같은 주문 라인에 SKU 를 하나 더한다 — 줄어든 항목이 없으니 대신한 항목이 없다
        await amender.amend(
          held.shipmentId,
          target(await salesOrderLineOf(tx, held), 2, [
            { skuId: world.skuId, qtyPerUnit: 1 },
            { skuId: added, qtyPerUnit: 1 },
          ]),
          'it',
          actor,
          tx,
        );

        const items = await tx
          .select({
            skuId: wmsTables.fulfillmentOrderItems.skuId,
            tier: wmsTables.fulfillmentOrderItems.allocationTier,
          })
          .from(wmsTables.fulfillmentOrderItems)
          .where(eq(wmsTables.fulfillmentOrderItems.fulfillmentOrderId, held.fulfillmentOrderId));
        expect(items.map((item) => [item.skuId === added ? 'added' : 'original', item.tier]).sort()).toEqual([
          ['added', 'hold'],
          ['original', 'hold'],
        ]);
        // 보류라 더한 SKU 의 재고도 잡지 않는다
        expect((await boxLinesOf(tx, held.shipmentId)).map((line) => line.reservedQty)).toEqual([0, 0]);
        await noDrift(tx, world, [world.skuId, added]);
      });
    });

    /** 그 출고주문의 살아 있는 항목(qty − 취소 > 0)을 모두 그 순위로 — 순위 명령이 바꾸는 집합과 같다 */
    async function setLiveTier(tx: DbTx, fulfillmentOrderId: string, tier: 'hold' | 'priority') {
      const items = wmsTables.fulfillmentOrderItems;
      await tx
        .update(items)
        .set({ allocationTier: tier })
        .where(and(eq(items.fulfillmentOrderId, fulfillmentOrderId), sql`${items.qty} - ${items.canceledQty} > 0`));
    }

    async function tierBySku(tx: DbTx, fulfillmentOrderId: string): Promise<Map<string, string>> {
      const rows = await tx
        .select({ skuId: wmsTables.fulfillmentOrderItems.skuId, tier: wmsTables.fulfillmentOrderItems.allocationTier })
        .from(wmsTables.fulfillmentOrderItems)
        .where(eq(wmsTables.fulfillmentOrderItems.fulfillmentOrderId, fulfillmentOrderId));
      return new Map(rows.map((row) => [row.skuId, row.tier]));
    }

    it('교체 → 보류 → 되돌림: 되살아난 항목도 보류이고 재고를 잡지 않는다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { logistics, amender } = wire();
        const world = await seedWorld(tx, 2);
        const swapTo = await addSku(tx, world, 2);
        const order = await addOrder(tx, logistics, world, { qty: 2, discoveredAt: '2026-01-01T00:00:00Z' });
        const lineId = await salesOrderLineOf(tx, order);

        // A→B: A 항목은 qty 0 으로 죽는다. 그 뒤 주문을 보류 — 순위 명령은 살아 있는 B 항목만 바꾼다
        await amender.amend(order.shipmentId, target(lineId, 2, [{ skuId: swapTo, qtyPerUnit: 1 }]), 'it', actor, tx);
        await setLiveTier(tx, order.fulfillmentOrderId, 'hold');
        await logistics.allocationSettler.settle(
          [{ warehouseId: world.warehouseId, skuId: swapTo }],
          { kind: 'tier-change', changeId: randomUUID() },
          tx,
        );
        expect((await tierBySku(tx, order.fulfillmentOrderId)).get(world.skuId)).toBe('normal');

        // B→A: 죽어 있던 A 항목이 되살아난다 — 옛 순위(보통)가 아니라 대신한 B 의 순위(보류)를 받는다
        await amender.amend(
          order.shipmentId,
          target(lineId, 2, [{ skuId: world.skuId, qtyPerUnit: 1 }]),
          'it',
          actor,
          tx,
        );

        const tiers = await tierBySku(tx, order.fulfillmentOrderId);
        expect([tiers.get(world.skuId), tiers.get(swapTo)]).toEqual(['hold', 'hold']);
        expect(await boxLinesOf(tx, order.shipmentId)).toMatchObject([{ skuId: world.skuId, qty: 2, reservedQty: 0 }]);
        await noDrift(tx, world, [world.skuId, swapTo]);
      });
    });

    it('교체 → 우선 → 되돌림: 되살아난 항목도 우선이라 먼저 발견한 주문의 재고를 가져온다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { logistics, amender } = wire();
        // A 재고 2. 먼저 발견한 other 가 2 를 쥐었다
        const world = await seedWorld(tx, 2);
        const swapTo = await addSku(tx, world, 2);
        const other = await addOrder(tx, logistics, world, { qty: 2, discoveredAt: '2026-01-01T00:00:00Z' });
        const order = await addOrder(tx, logistics, world, { qty: 2, discoveredAt: '2026-01-02T00:00:00Z' });
        const lineId = await salesOrderLineOf(tx, order);

        await amender.amend(order.shipmentId, target(lineId, 2, [{ skuId: swapTo, qtyPerUnit: 1 }]), 'it', actor, tx);
        await setLiveTier(tx, order.fulfillmentOrderId, 'priority');
        await logistics.allocationSettler.settle(
          [{ warehouseId: world.warehouseId, skuId: swapTo }],
          { kind: 'tier-change', changeId: randomUUID() },
          tx,
        );

        await amender.amend(
          order.shipmentId,
          target(lineId, 2, [{ skuId: world.skuId, qtyPerUnit: 1 }]),
          'it',
          actor,
          tx,
        );

        expect((await tierBySku(tx, order.fulfillmentOrderId)).get(world.skuId)).toBe('priority');
        // 보통으로 되살아났다면 뒤에 발견한 이 주문은 하나도 못 받는다
        expect(await boxLinesOf(tx, order.shipmentId)).toMatchObject([{ skuId: world.skuId, qty: 2, reservedQty: 2 }]);
        expect(await boxLinesOf(tx, other.shipmentId)).toMatchObject([{ qty: 2, reservedQty: 0 }]);
        await noDrift(tx, world, [world.skuId, swapTo]);
      });
    });
  });
});
