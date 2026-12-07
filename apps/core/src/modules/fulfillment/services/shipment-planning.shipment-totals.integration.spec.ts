import { createCheckpointsForTesting } from '@app/authorization';
import { NotFoundError } from '@app/shared';
import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { eq } from 'drizzle-orm';
import * as postgres from 'postgres';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import {
  consolidationBase,
  ConsolidationSource,
  consolidationSources,
  createConsolidationSource,
  inRollbackTx,
  makeConsolidationService,
  makeDb,
  makeDbService,
  receiveStock,
  seedMatching,
  seedSalesOrder,
  seedSku,
  wireLogistics,
  Wired,
} from './__support__';
import { AllocationTierManager } from '../allocation-tier/allocation-tier.manager';
import { AllocationTierReader } from '../allocation-tier/allocation-tier.reader';
import { changeTierOf, wireAllocationTier } from '../allocation-tier/__support__/allocation-tier-wiring';
import { addOrder, addStock, seedWorld } from '../stock-allocation/__support__/allocation-world';
import { assembleBoxWithdrawal } from './__support__/box-withdrawal-wiring';
import { ConsolidationService } from './consolidation.service';
import { FulfillmentCommandService } from './fulfillment-command.service';
import { FulfillmentInvariantService } from './fulfillment-invariant.service';
import { FulfillmentWorkflowGate } from './fulfillment-workflow-gate.service';
import { ShipmentPlanningService } from './shipment-planning.service';
import { StockHoldCurrentReader } from '../stock-hold/stock-hold-current.reader';
import { StockHoldReasonReader } from '../stock-hold/stock-hold-reason.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('ShipmentPlanningService.getFulfillmentShipments (DB integration)', () => {
  jest.setTimeout(120_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let wired: Wired;
  let planning: ShipmentPlanningService;
  let consolidation: ConsolidationService;
  let tiers: { reader: AllocationTierReader; manager: AllocationTierManager };
  const actor = { id: randomUUID(), roles: ['logistics_manager'] };

  beforeAll(() => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');

    ({ sql: client, db } = makeDb(DATABASE_URL));
    const dbService = makeDbService(db);

    wired = wireLogistics(dbService, 'v2');
    consolidation = makeConsolidationService(dbService, wired);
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
    tiers = wireAllocationTier(dbService, wired.allocationSettler, wired.workflowGate);
  });

  afterAll(async () => {
    await client.end();
  });

  async function mergedBox(tx: DbTx, a: ConsolidationSource, b: ConsolidationSource) {
    const result = await consolidation.consolidate(
      {
        sources: consolidationSources(a, b),
        recipientSourceShipmentId: a.shipment.id,
        reason: 'shipment totals',
      },
      `shipment-totals-${randomUUID()}`,
      actor,
      tx,
    );

    if (!result.targetShipmentId) throw new Error('consolidation produced no target shipment');

    return result.targetShipmentId;
  }

  async function addLinesOfOrder(tx: DbTx, source: ConsolidationSource, shipmentId: string, count: number) {
    const [item] = await tx
      .select()
      .from(wmsTables.fulfillmentOrderItems)
      .where(eq(wmsTables.fulfillmentOrderItems.id, source.fulfillmentOrderItemId));

    for (let index = 0; index < count; index += 1) {
      const [extraItem] = await tx
        .insert(wmsTables.fulfillmentOrderItems)
        .values({
          fulfillmentOrderId: item.fulfillmentOrderId,
          salesOrderId: item.salesOrderId,
          salesOrderLineId: item.salesOrderLineId,
          skuId: item.skuId,
          qty: 1,
          reservedQty: 1,
          status: item.status,
        })
        .returning();

      await tx.insert(wmsTables.shipmentLines).values({
        shipmentId,
        fulfillmentOrderItemId: extraItem.id,
        skuId: item.skuId,
        qty: 1,
        reservedQty: 1,
        inspectedQty: 0,
      });
    }
  }

  async function linesOf(tx: DbTx, shipmentId: string) {
    return tx.select().from(wmsTables.shipmentLines).where(eq(wmsTables.shipmentLines.shipmentId, shipmentId));
  }

  it('합쳐진 상자는 어느 출고주문으로 물어도 상자 전체 수량과 줄 수를 돌려준다', async () => {
    await inRollbackTx(db, async (tx) => {
      const base = await consolidationBase(tx);
      const customerId = randomUUID();
      const a = await createConsolidationSource(tx, wired, base, { quantity: 1, customerId });
      const b = await createConsolidationSource(tx, wired, base, { quantity: 1, customerId });
      const boxId = await mergedBox(tx, a, b);

      await addLinesOfOrder(tx, a, boxId, 3);

      const boxLines = await linesOf(tx, boxId);
      expect(boxLines).toHaveLength(5);

      const forA = await planning.getFulfillmentShipments(a.fulfillmentOrderId, tx);
      const forB = await planning.getFulfillmentShipments(b.fulfillmentOrderId, tx);
      const activeA = forA.find((shipment) => shipment.id === boxId);
      const activeB = forB.find((shipment) => shipment.id === boxId);

      expect(activeA).toMatchObject({ id: boxId, totalQty: 5, reservedQty: 5, inspectedQty: 0 });
      expect(activeB).toMatchObject({ id: boxId, totalQty: 5, reservedQty: 5, inspectedQty: 0 });
    });
  });

  it('합쳐진 상자는 줄 가운데 순위가 우선인 항목이 하나라도 있으면 우선 상자로 돌려준다', async () => {
    await inRollbackTx(db, async (tx) => {
      const base = await consolidationBase(tx);
      const customerId = randomUUID();
      const a = await createConsolidationSource(tx, wired, base, { quantity: 1, customerId });
      const b = await createConsolidationSource(tx, wired, base, { quantity: 1, customerId });
      const boxId = await mergedBox(tx, a, b);
      const box = async () =>
        (await planning.getFulfillmentShipments(a.fulfillmentOrderId, tx)).find((shipment) => shipment.id === boxId);

      expect(await box()).toMatchObject({ stockGiven: null, allocationTier: 'normal' });

      await tx
        .update(wmsTables.fulfillmentOrderItems)
        .set({ allocationTier: 'priority' })
        .where(eq(wmsTables.fulfillmentOrderItems.fulfillmentOrderId, b.fulfillmentOrderId));
      expect(await box()).toMatchObject({ stockGiven: null, allocationTier: 'mixed' });
    });
  });

  it('합쳐진 상자의 fulfillmentOrderIds 는 담긴 출고주문 둘이다(정렬)', async () => {
    await inRollbackTx(db, async (tx) => {
      const base = await consolidationBase(tx);
      const customerId = randomUUID();
      const a = await createConsolidationSource(tx, wired, base, { quantity: 1, customerId });
      const b = await createConsolidationSource(tx, wired, base, { quantity: 1, customerId });
      const boxId = await mergedBox(tx, a, b);

      const merged = (await planning.getFulfillmentShipments(b.fulfillmentOrderId, tx)).find(
        (shipment) => shipment.id === boxId,
      );

      expect(merged?.fulfillmentOrderIds).toEqual([a.fulfillmentOrderId, b.fulfillmentOrderId].sort());
    });
  });

  it('보류한 주문의 상자는 allocationTier 가 hold 다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 1);
      const box = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-01T00:00:00Z' });

      await changeTierOf(tiers, tx, { fulfillmentOrderId: box.fulfillmentOrderId, tier: 'hold' });

      expect(await planning.getFulfillmentShipments(box.fulfillmentOrderId, tx)).toEqual([
        expect.objectContaining({
          id: box.shipmentId,
          allocationTier: 'hold',
          fulfillmentOrderIds: [box.fulfillmentOrderId],
          reservedQty: 0,
        }),
      ]);
    });
  });

  it('CS 상자 목록은 수동 hold와 제외·날짜 보류를 구분한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 1);
      const box = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-01T00:00:00Z' });
      const until = new Date('2099-03-01T15:00:00.000Z');

      await tx
        .update(wmsTables.fulfillmentOrderItems)
        .set({ allocationTier: 'hold' })
        .where(eq(wmsTables.fulfillmentOrderItems.fulfillmentOrderId, box.fulfillmentOrderId));
      expect((await planning.getFulfillmentShipments(box.fulfillmentOrderId, tx))[0].stockHold).toBeUndefined();

      await tx
        .update(wmsTables.fulfillmentOrderItems)
        .set({
          allocationExcludePreviousTier: 'normal',
          allocationExcludeReason: '제외',
          allocationExcludedAt: new Date(),
        })
        .where(eq(wmsTables.fulfillmentOrderItems.fulfillmentOrderId, box.fulfillmentOrderId));
      await tx
        .update(wmsTables.fulfillmentOrders)
        .set({ shipHoldUntil: until, shipHoldReason: '대기', shipHoldSetAt: new Date() })
        .where(eq(wmsTables.fulfillmentOrders.id, box.fulfillmentOrderId));

      expect((await planning.getFulfillmentShipments(box.fulfillmentOrderId, tx))[0].stockHold).toMatchObject({
        excluded: { reason: null },
        shipHold: { reason: null, until: until.toISOString() },
      });
    });
  });

  it('합포장 상자의 다른 출고주문 사유를 요약과 현재 상태 GET에 내보내지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const base = await consolidationBase(tx);
      const customerId = randomUUID();
      const a = await createConsolidationSource(tx, wired, base, { quantity: 1, customerId });
      const b = await createConsolidationSource(tx, wired, base, { quantity: 1, customerId });
      const boxId = await mergedBox(tx, a, b);
      const at = new Date('2026-12-02T00:00:00.000Z');
      const until = new Date('2099-03-01T15:00:00.000Z');
      const privateReason = '테스트 전용 010-0000-0000';

      await tx
        .update(wmsTables.fulfillmentOrderItems)
        .set({
          allocationTier: 'hold',
          allocationExcludePreviousTier: 'normal',
          allocationExcludeReason: privateReason,
          allocationExcludedAt: at,
        })
        .where(eq(wmsTables.fulfillmentOrderItems.fulfillmentOrderId, b.fulfillmentOrderId));
      await tx
        .update(wmsTables.fulfillmentOrders)
        .set({ shipHoldUntil: until, shipHoldReason: privateReason, shipHoldSetAt: at })
        .where(eq(wmsTables.fulfillmentOrders.id, b.fulfillmentOrderId));

      const summary = (await planning.getFulfillmentShipments(a.fulfillmentOrderId, tx)).find(
        (shipment) => shipment.id === boxId,
      );
      const current = await new StockHoldCurrentReader(makeDbService(db)).load(boxId, tx);

      expect(summary?.stockHold).toMatchObject({
        excluded: { reason: null, at: at.toISOString() },
        shipHold: { reason: null, at: at.toISOString(), until: until.toISOString() },
      });
      expect(current.items.find((item) => item.fulfillmentOrderId === b.fulfillmentOrderId)).toMatchObject({
        excluded: true,
        excludedReason: null,
        excludedAt: at.toISOString(),
      });
      expect(current.orders.find((order) => order.id === b.fulfillmentOrderId)).toMatchObject({
        holdReason: null,
        holdUntil: until.toISOString(),
        holdSetAt: at.toISOString(),
      });
      expect(JSON.stringify({ summary, current })).not.toContain(privateReason);
    });
  });

  it('전용 조회는 합포장 상자의 선택한 출고주문 사유만 반환하고 필수 감사 실패를 닫는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const base = await consolidationBase(tx);
      const customerId = randomUUID();
      const a = await createConsolidationSource(tx, wired, base, { quantity: 1, customerId });
      const b = await createConsolidationSource(tx, wired, base, { quantity: 1, customerId });
      const outside = await createConsolidationSource(tx, wired, base, { quantity: 1, customerId });
      const boxId = await mergedBox(tx, a, b);
      const at = new Date('2026-12-02T00:00:00.000Z');
      const until = new Date('2099-03-01T15:00:00.000Z');
      const privateReason = '테스트 전용 비공개 사유';

      await tx
        .update(wmsTables.fulfillmentOrderItems)
        .set({
          allocationTier: 'hold',
          allocationExcludePreviousTier: 'normal',
          allocationExcludeReason: privateReason,
          allocationExcludedAt: at,
        })
        .where(eq(wmsTables.fulfillmentOrderItems.fulfillmentOrderId, b.fulfillmentOrderId));
      await tx
        .update(wmsTables.fulfillmentOrders)
        .set({ shipHoldUntil: until, shipHoldReason: privateReason, shipHoldSetAt: at })
        .where(eq(wmsTables.fulfillmentOrders.id, b.fulfillmentOrderId));

      const audit = jest.fn().mockResolvedValue(undefined);
      const reader = new StockHoldReasonReader(makeDbService(db), { logUserActionRequired: audit } as never);
      const aReason = await reader.load(boxId, a.fulfillmentOrderId, actor.id, tx);
      const bReason = await reader.load(boxId, b.fulfillmentOrderId, actor.id, tx);

      expect(JSON.stringify(aReason)).not.toContain(privateReason);
      expect(bReason).toMatchObject({
        shipmentId: boxId,
        fulfillmentOrderId: b.fulfillmentOrderId,
        items: [{ excludedReason: privateReason, excludedAt: at.toISOString() }],
        order: { holdReason: privateReason, holdUntil: until.toISOString(), holdSetAt: at.toISOString() },
      });
      expect(JSON.stringify(audit.mock.calls.map((call) => call.slice(0, 5)))).not.toContain(privateReason);
      expect(audit).toHaveBeenCalledWith(
        'stock_hold.reason_read',
        'fulfillment',
        'stock_hold.reason_read',
        { userId: actor.id },
        { shipmentId: boxId, fulfillmentOrderId: b.fulfillmentOrderId },
        tx,
      );

      await expect(reader.load(boxId, outside.fulfillmentOrderId, actor.id, tx)).rejects.toBeInstanceOf(NotFoundError);
      audit.mockRejectedValueOnce(new Error(privateReason));
      await expect(reader.load(boxId, b.fulfillmentOrderId, actor.id, tx)).rejects.toMatchObject({
        status: 503,
        message: 'Reason access audit unavailable',
      });
    });
  });

  it('세트의 한 항목만 순위가 다르면 mixed 다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 1);
      const { skuId: secondSku } = await seedSku(tx, world.holderId);
      await addStock(tx, world, 1, secondSku);
      // 세트 하나(두 SKU) 를 담은 주문 라인 — 출고주문 항목 둘이 한 상자에 줄 둘로 든다
      const variantId = randomUUID();
      const { salesOrderId } = await seedSalesOrder(tx, { lines: [{ variantId, quantity: 1 }] });
      const { matchingId } = await seedMatching(tx, { variantId, skuId: world.skuId });
      await tx
        .insert(wmsTables.productVariantSkuLinks)
        .values({ productMatchingId: matchingId, skuId: secondSku, quantity: 1 });
      await wired.fulfillments.create({ salesOrderId, warehouseId: world.warehouseId }, tx);
      const items = await tx
        .select({
          id: wmsTables.fulfillmentOrderItems.id,
          skuId: wmsTables.fulfillmentOrderItems.skuId,
          fulfillmentOrderId: wmsTables.fulfillmentOrderItems.fulfillmentOrderId,
        })
        .from(wmsTables.fulfillmentOrderItems)
        .where(eq(wmsTables.fulfillmentOrderItems.salesOrderId, salesOrderId));
      expect(items).toHaveLength(2);
      const summary = async () => (await planning.getFulfillmentShipments(items[0].fulfillmentOrderId, tx))[0];
      expect(await summary()).toMatchObject({ allocationTier: 'normal' });

      // 순위 명령은 세트를 한 덩어리로 바꾼다 — 항목 하나만 다른 모습은 행을 직접 고쳐 만든다
      const second = items.find((item) => item.skuId === secondSku);
      if (!second) throw new Error('세트의 둘째 SKU 항목이 없다');
      await tx
        .update(wmsTables.fulfillmentOrderItems)
        .set({ allocationTier: 'low' })
        .where(eq(wmsTables.fulfillmentOrderItems.id, second.id));

      expect(await summary()).toMatchObject({ allocationTier: 'mixed' });
    });
  });

  it('순위 변경으로 재고를 잃은 상자는 stockGiven 에 받은 주문 번호가 실린다', async () => {
    await inRollbackTx(db, async (tx) => {
      // 재고 4. A(3, 먼저 발견) 가 3, B(4) 가 1 을 쥐고 있다
      const world = await seedWorld(tx, 4);
      const a = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-01T00:00:00Z' });
      const b = await addOrder(tx, wired, world, { qty: 4, discoveredAt: '2026-01-02T00:00:00Z' });
      await tx
        .update(wmsTables.salesOrders)
        .set({ displayOrderNo: 'ORDER-B' })
        .where(eq(wmsTables.salesOrders.id, b.salesOrderId));
      const summaryOf = async (box: typeof a) =>
        (await planning.getFulfillmentShipments(box.fulfillmentOrderId, tx)).find(
          (shipment) => shipment.id === box.shipmentId,
        );
      expect(await summaryOf(a)).toMatchObject({ reservedQty: 3, stockGiven: null });

      const result = await changeTierOf(tiers, tx, { fulfillmentOrderId: b.fulfillmentOrderId, tier: 'priority' });
      if (!result.changeId) throw new Error('순위가 바뀌지 않았다');
      const [change] = await tx
        .select({ createdAt: wmsTables.allocationTierChanges.createdAt })
        .from(wmsTables.allocationTierChanges)
        .where(eq(wmsTables.allocationTierChanges.id, result.changeId));

      expect(await summaryOf(a)).toMatchObject({
        reservedQty: 0,
        allocationTier: 'normal',
        stockGiven: { at: change.createdAt, orderNos: ['ORDER-B'] },
      });
      // 받은 쪽은 내준 기록이 없다
      expect(await summaryOf(b)).toMatchObject({ reservedQty: 4, allocationTier: 'priority', stockGiven: null });

      // 입고로 다시 다 받으면 내준 기록은 보이지 않는다 — 모자란 상자에만 싣는다
      await receiveStock(wired.command, tx, { ...world, quantity: 3 });
      expect(await summaryOf(a)).toMatchObject({ reservedQty: 3, stockGiven: null });
    });
  });

  it('대체된 옛 상자는 새 상자 수량에 섞이지 않고 자기 상태와 수량으로 따로 나온다', async () => {
    await inRollbackTx(db, async (tx) => {
      const base = await consolidationBase(tx);
      const customerId = randomUUID();
      const a = await createConsolidationSource(tx, wired, base, { quantity: 1, customerId });
      const b = await createConsolidationSource(tx, wired, base, { quantity: 1, customerId });
      const boxId = await mergedBox(tx, a, b);

      const forA = await planning.getFulfillmentShipments(a.fulfillmentOrderId, tx);
      const active = forA.find((shipment) => shipment.id === boxId);
      const old = forA.find((shipment) => shipment.id === a.shipment.id);

      expect(active).toMatchObject({ totalQty: 2 });
      expect(old).toMatchObject({ status: 'superseded', totalQty: 1 });
      expect(forA.map((shipment) => shipment.id).sort()).toEqual([boxId, a.shipment.id].sort());
    });
  });

  it('합치지 않은 보통 상자는 자기 줄만큼만 센다', async () => {
    await inRollbackTx(db, async (tx) => {
      const base = await consolidationBase(tx);
      const source = await createConsolidationSource(tx, wired, base, { quantity: 3, customerId: randomUUID() });

      await tx
        .update(wmsTables.shipmentLines)
        .set({ reservedQty: 2, inspectedQty: 1 })
        .where(eq(wmsTables.shipmentLines.id, source.shipmentLineId));

      const summaries = await planning.getFulfillmentShipments(source.fulfillmentOrderId, tx);

      expect(summaries).toEqual([
        {
          id: source.shipment.id,
          status: source.shipment.status,
          warehouseId: source.shipment.warehouseId,
          supplierId: source.shipment.supplierId,
          manifestVersion: source.shipment.manifestVersion,
          reservationVersion: source.shipment.reservationVersion,
          totalQty: 3,
          reservedQty: 2,
          inspectedQty: 1,
          recoveryCode: source.shipment.recoveryCode,
          stockGiven: null,
          allocationTier: 'normal',
          fulfillmentOrderIds: [source.fulfillmentOrderId],
        },
      ]);
    });
  });

  it('상자 상세의 줄마다 상품명과 고객이 아는 주문번호를 싣는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const base = await consolidationBase(tx);
      const customerId = randomUUID();
      const a = await createConsolidationSource(tx, wired, base, { quantity: 1, customerId });
      const b = await createConsolidationSource(tx, wired, base, { quantity: 2, customerId });

      await tx.update(wmsTables.skus).set({ name: '샘플 상품 (빨강)' }).where(eq(wmsTables.skus.id, base.skuId));
      await tx
        .update(wmsTables.salesOrders)
        .set({ displayOrderNo: 'ORDER-A' })
        .where(eq(wmsTables.salesOrders.id, a.salesOrderId));

      const boxId = await mergedBox(tx, a, b);
      const detail = await planning.getShipmentDetail(boxId, tx);
      const byQty = new Map(detail.lines.map((line) => [line.qty, line]));

      expect(detail.lines).toHaveLength(2);
      expect(byQty.get(1)).toMatchObject({ skuName: '샘플 상품 (빨강)', origin: { displayOrderNo: 'ORDER-A' } });
      expect(byQty.get(2)).toMatchObject({ skuName: '샘플 상품 (빨강)', origin: { displayOrderNo: null } });
    });
  });
});
