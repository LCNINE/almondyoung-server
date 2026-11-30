import { outbox_events } from '@app/events';
import { assembleLabels } from '../waybill/__support__/label-fixtures';
import { outboxPublisherFor } from '../outbox/__support__/outbox-publisher.factory';
import {
  FULFILLMENT_STREAM,
  FULFILLMENT_V2_STREAM,
  INVENTORY_STREAM,
  SHIPMENT_STREAM,
  CORE_ORDER_STREAM,
} from '@packages/event-contracts/streams';
import { randomUUID } from 'crypto';
import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as postgres from 'postgres';
import { drizzle, PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { DbService } from '@app/db';
import { BatchControlledStockGuard } from '../../inventory/core/services/batch-controlled-stock.guard';
import { InventoryCommandService } from '../../inventory/core/services/inventory-command.service';
import { LocationService } from '../../inventory/core/services/location.service';
import { StockEventStore } from '../../inventory/core/repositories/stock-event.store';
import { allocationSettlerFor } from '../stock-allocation/__support__/settler-wiring';
import { ProductSellableQuantityService } from '../../inventory/product-sellable-quantity/services/product-sellable-quantity.service';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { BarcodeService } from '../../inventory/shared/services/barcode.service';
import { UnifiedReservationService } from '../../inventory/shared/services/unified-reservation.service';
import { inRollbackTx, makeDb, makeDbService } from './__support__';
import { grantedPermissionDecision } from './__support__/force-dispatch-decision';
import { BatchInventorySessionService } from './batch-inventory-session.service';
import { FulfillmentCommandService } from './fulfillment-command.service';
import { FulfillmentInvariantService } from './fulfillment-invariant.service';
import { FulfillmentProgressService } from './fulfillment-progress.service';
import { FulfillmentWorkflowGate } from './fulfillment-workflow-gate.service';
import { canonicalFulfillmentRequestHash } from './fulfillment-command.service';
import { ShipmentDispatchService } from './shipment-dispatch.service';
import { ShipmentReservationService } from './shipment-reservation.service';
import { WaybillService } from '../waybill/waybill.service';
import { WaybillManager } from '../waybill/waybill.manager';
import { WaybillReader } from '../waybill/waybill.reader';
import { WaybillRepository } from '../waybill/waybill.repository';
import { warehouseIdOf } from '../shipment/shipment-owner';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

const CS_CASE_ID = '8b3f1c52-6e0a-4d0e-9a57-2f1d3c4b5a69';

describeIfDb('ShipmentDispatchService (PostgreSQL integration)', () => {
  jest.setTimeout(120_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
  });

  afterAll(async () => {
    await client.end();
  });

  function ambientDbService(tx: DbTx): DbService<typeof wmsSchema> {
    return {
      db: tx,
      run: <T>(fn: (trx: DbTx) => Promise<T>): Promise<T> => fn(tx),
    } as unknown as DbService<typeof wmsSchema>;
  }

  function serviceFor(dbService: DbService<typeof wmsSchema>) {
    const workflow = new FulfillmentWorkflowGate(new ConfigService({ FULFILLMENT_WORKFLOW_MODE: 'v2' }));
    const inventoryOutbox = outboxPublisherFor(INVENTORY_STREAM, dbService);
    const sellable = new ProductSellableQuantityService(dbService as never, inventoryOutbox);
    const controlled = new BatchControlledStockGuard();
    const eventStore = new StockEventStore(dbService, sellable, allocationSettlerFor(dbService, sellable), controlled);
    const inventory = new InventoryCommandService(
      dbService,
      eventStore,
      inventoryOutbox,
      new LocationService(dbService),
      controlled,
    );
    const unified = new UnifiedReservationService(dbService, sellable);
    const shipmentReservations = new ShipmentReservationService(
      dbService,
      unified,
      new FulfillmentProgressService(),
      new FulfillmentInvariantService(),
    );
    const audit = new AuditService(dbService);
    // dispatch 는 WaybillService.assertDispatchable/markUsed(읽기+CAS)만 소비한다 — carrier registry/issue
    // machine/commands/config 는 이 경로에서 호출되지 않아 stub 으로 충분(waybill.manager.integration.spec 패턴).
    const waybillRepo = new WaybillRepository(dbService);
    const waybills = new WaybillService(
      new WaybillManager(
        new WaybillReader(dbService),
        waybillRepo,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        dbService,
        allocationSettlerFor(dbService, sellable),
      ),
    );
    return new ShipmentDispatchService(
      dbService,
      new FulfillmentCommandService(dbService),
      inventory,
      new BatchInventorySessionService(dbService, audit),
      shipmentReservations,
      waybills,
      new BarcodeService(dbService),
      outboxPublisherFor(SHIPMENT_STREAM, dbService),
      outboxPublisherFor(FULFILLMENT_V2_STREAM, dbService),
      outboxPublisherFor(FULFILLMENT_STREAM, dbService),
      audit,
      workflow,
      outboxPublisherFor(CORE_ORDER_STREAM, dbService),
      assembleLabels(dbService).guard,
      allocationSettlerFor(dbService, sellable),
    );
  }

  function services(tx: DbTx) {
    return serviceFor(ambientDbService(tx));
  }

  function isolatedDb(applicationName: string) {
    const sqlClient = postgres(DATABASE_URL as string, {
      max: 1,
      connection: { application_name: applicationName },
    });
    return { sql: sqlClient, db: drizzle(sqlClient, { schema: wmsSchema }) };
  }

  async function seedReadyShipment(tx: DbTx) {
    const suffix = randomUUID();
    const actorId = randomUUID();
    const [warehouse] = await tx
      .insert(wmsTables.warehouses)
      .values({ name: `dispatch-warehouse-${suffix}` })
      .returning();
    const [holder] = await tx
      .insert(wmsTables.holders)
      .values({ name: `dispatch-holder-${suffix}` })
      .returning();
    const [sku] = await tx
      .insert(wmsTables.skus)
      .values({ name: 'Dispatch SKU', code: `DISPATCH-${suffix}`, holderId: holder.id })
      .returning();
    const barcode = `880${suffix.replaceAll('-', '').slice(0, 10)}`;
    await tx.insert(wmsTables.skuBarcodes).values({ skuId: sku.id, barcode, isPrimary: true });
    const [location] = await tx
      .insert(wmsTables.locations)
      .values({ warehouseId: warehouse.id, code: `DISPATCH-ZONE-${suffix}`, locationType: 'zone' })
      .returning();
    const [ledger] = await tx
      .insert(wmsTables.stockLedgers)
      .values({ skuId: sku.id, warehouseId: warehouse.id, locationId: location.id, stockState: 'ON_HAND', qty: 2 })
      .returning();

    const [salesOrder] = await tx
      .insert(wmsTables.salesOrders)
      .values({
        channelOrderId: `dispatch-order-${suffix}`,
        salesChannel: 'medusa',
        shippingAddress: {},
        orderDate: new Date(),
      })
      .returning();
    const [salesOrderLine] = await tx
      .insert(wmsTables.salesOrderLines)
      .values({
        salesOrderId: salesOrder.id,
        variantId: randomUUID(),
        productName: 'Dispatch product',
        quantity: 2,
        channelOrderItemId: `channel-item-${suffix}`,
        channelProductId: `channel-product-${suffix}`,
      })
      .returning();
    const [fulfillmentOrder] = await tx
      .insert(wmsTables.fulfillmentOrders)
      .values({ salesOrderId: salesOrder.id, warehouseId: warehouse.id, status: 'processing', totalQty: 2 })
      .returning();
    const [item] = await tx
      .insert(wmsTables.fulfillmentOrderItems)
      .values({
        fulfillmentOrderId: fulfillmentOrder.id,
        salesOrderId: salesOrder.id,
        salesOrderLineId: salesOrderLine.id,
        skuId: sku.id,
        qty: 2,
        reservedQty: 2,
        status: 'processing',
      })
      .returning();
    const recipientSnapshot = { recipientName: 'Dispatch Test', phone: '010-1111-2222' };
    const [shipment] = await tx
      .insert(wmsTables.shipments)
      .values({
        warehouseId: warehouse.id,
        status: 'planned',
        recipientSnapshot,
        plannedAt: new Date(),
      })
      .returning();
    const [line] = await tx
      .insert(wmsTables.shipmentLines)
      .values({
        shipmentId: shipment.id,
        fulfillmentOrderItemId: item.id,
        skuId: sku.id,
        qty: 2,
        reservedQty: 2,
        inspectedQty: 1,
      })
      .returning();
    await tx.insert(wmsTables.stockReservations).values({
      targetType: 'SHIPMENT_LINE',
      targetId: line.id,
      shipmentLineId: line.id,
      skuId: sku.id,
      warehouseId: warehouse.id,
      quantity: 2,
      status: 'confirmed',
      requestedAt: new Date(),
    });
    const [batch] = await tx
      .insert(wmsTables.outboundBatches)
      .values({
        batchNumber: `DISPATCH-BATCH-${suffix}`,
        warehouseId: warehouse.id,
        pickingMethod: 'individual',
        status: 'picking',
        // startBatchPicking 은 배정·세션과 같은 트랜잭션에서 started_at 을 찍는다 — 배정이 있는 배치는 시작된 배치다(I1).
        startedAt: new Date(),
      })
      .returning();
    const [workItem] = await tx
      .insert(wmsTables.outboundBatchWorkItems)
      .values({
        batchId: batch.id,
        shipmentId: shipment.id,
        status: 'packing',
        packerId: actorId,
        packerClaimedAt: new Date(),
        leaseExpiresAt: new Date(Date.now() + 60_000),
        leaseVersion: 1,
      })
      .returning();
    const [allocation] = await tx
      .insert(wmsTables.pickingSourceAllocations)
      .values({
        workItemId: workItem.id,
        shipmentLineId: line.id,
        sourceLocationId: location.id,
        qty: 2,
        sourceStockVersion: ledger.version,
      })
      .returning();
    const [session] = await tx
      .insert(wmsTables.batchInventorySessions)
      .values({ batchId: batch.id, status: 'active', handedInQty: 2 })
      .returning();
    await tx.insert(wmsTables.batchInventorySessionEvents).values({
      sessionId: session.id,
      idempotencyKey: `start:${batch.id}:${allocation.id}`,
      eventType: 'HAND_IN',
      skuId: sku.id,
      quantity: 2,
      toCustodyType: 'AT_SOURCE',
      toSourceLocationId: location.id,
      payload: {
        sequence: 0,
        batchId: batch.id,
        workItemId: workItem.id,
        allocationId: allocation.id,
        shipmentLineId: line.id,
        sourceStockVersion: ledger.version,
        requestHash: 'a'.repeat(64),
      },
    });
    await tx.insert(wmsTables.batchInventorySessionBalances).values([
      {
        sessionId: session.id,
        skuId: sku.id,
        sourceLocationId: location.id,
        custodyType: 'PACKING',
        custodyRef: `work-item:${shipment.id}`,
        shipmentLineId: line.id,
        qty: 1,
      },
      {
        sessionId: session.id,
        skuId: sku.id,
        sourceLocationId: location.id,
        custodyType: 'PACKED',
        custodyRef: `work-item:${shipment.id}`,
        shipmentLineId: line.id,
        qty: 1,
      },
    ]);
    const [waybill] = await tx
      .insert(wmsTables.waybills)
      .values({
        shipmentId: shipment.id,
        source: 'manual',
        carrier: 'HANJIN',
        status: 'registered',
        trackingNo: `TRACK-${suffix}`,
        manifestVersion: shipment.manifestVersion,
        recipientHash: canonicalFulfillmentRequestHash(recipientSnapshot),
      })
      .returning();
    return {
      actorId,
      barcode,
      batch,
      fulfillmentOrder,
      holder,
      waybill,
      item,
      ledger,
      line,
      location,
      salesOrder,
      salesOrderLine,
      session,
      shipment,
      sku,
      warehouse,
      workItem,
    };
  }

  /**
   * seedReadyShipment 이 만든 라인 1개짜리 shipment 에, 같은 shipment/batch/작업항목/session 위에
   * "이미 픽·핸드인은 끝났지만 아직 검수 전"인 두 번째 라인을 덧붙인다. inspectShipmentLines 의
   * 다중 라인 경로(루프·라인별 키 파생·전량 검수 후 자동 dispatch)를 검증하기 위한 전용 헬퍼 —
   * seedReadyShipment 자체는 다른 다수 테스트가 의존하므로 건드리지 않는다.
   */
  async function addParallelShipmentLine(
    tx: DbTx,
    fixture: Awaited<ReturnType<typeof seedReadyShipment>>,
    qty: number,
  ) {
    // dispatchLocked 는 라인별 exact-custody source 를 별도 SHIP 이벤트로 나눠 부르므로, 두 번째 라인 몫만큼
    // 물리 재고(stock_ledgers ON_HAND)도 함께 늘려야 한다 — 안 늘리면 첫 라인 SHIP 이 원장을 0으로 만든 뒤
    // 두 번째 라인 SHIP 이 "재고 부족" 으로 거부된다(batchControlledStock.getAvailability 검사).
    await tx
      .update(wmsTables.stockLedgers)
      .set({ qty: fixture.ledger.qty + qty })
      .where(
        and(
          eq(wmsTables.stockLedgers.skuId, fixture.ledger.skuId),
          eq(wmsTables.stockLedgers.warehouseId, fixture.ledger.warehouseId),
          eq(wmsTables.stockLedgers.locationId, fixture.ledger.locationId),
          eq(wmsTables.stockLedgers.stockState, fixture.ledger.stockState),
        ),
      );
    const suffix = randomUUID();
    // loadEventLineIdentities 는 dispatch 시 "신뢰 채널(medusa 등)" 라인에는 salesOrderLine 연결이 유효한
    // UUID + channelOrderItemId/channelProductId 를 갖출 것을 요구한다 — 픽스처의 salesOrder 는 medusa 라
    // 두 번째 라인도 자기 salesOrderLine 이 있어야 dispatchLocked 가 SHIPMENT_EVENT_IDENTITY_MISSING 로 막지 않는다.
    const [salesOrderLine] = await tx
      .insert(wmsTables.salesOrderLines)
      .values({
        salesOrderId: fixture.salesOrder.id,
        variantId: randomUUID(),
        productName: 'Dispatch product (parallel line)',
        quantity: qty,
        channelOrderItemId: `channel-item-${suffix}`,
        channelProductId: `channel-product-${suffix}`,
      })
      .returning();
    const [item] = await tx
      .insert(wmsTables.fulfillmentOrderItems)
      .values({
        fulfillmentOrderId: fixture.fulfillmentOrder.id,
        salesOrderId: fixture.salesOrder.id,
        salesOrderLineId: salesOrderLine.id,
        skuId: fixture.sku.id,
        qty,
        reservedQty: qty,
        status: 'processing',
      })
      .returning();
    const [line] = await tx
      .insert(wmsTables.shipmentLines)
      .values({
        shipmentId: fixture.shipment.id,
        fulfillmentOrderItemId: item.id,
        skuId: fixture.sku.id,
        qty,
        reservedQty: qty,
        inspectedQty: 0,
      })
      .returning();
    await tx.insert(wmsTables.stockReservations).values({
      targetType: 'SHIPMENT_LINE',
      targetId: line.id,
      shipmentLineId: line.id,
      skuId: fixture.sku.id,
      warehouseId: fixture.warehouse.id,
      quantity: qty,
      status: 'confirmed',
      requestedAt: new Date(),
    });
    await tx.insert(wmsTables.pickingSourceAllocations).values({
      workItemId: fixture.workItem.id,
      shipmentLineId: line.id,
      sourceLocationId: fixture.location.id,
      qty,
      sourceStockVersion: fixture.ledger.version,
    });
    await tx.insert(wmsTables.batchInventorySessionBalances).values({
      sessionId: fixture.session.id,
      skuId: fixture.sku.id,
      sourceLocationId: fixture.location.id,
      custodyType: 'PACKING',
      custodyRef: `work-item:${fixture.shipment.id}`,
      shipmentLineId: line.id,
      qty,
    });
    // 세션 총량 보존 불변식(assertConservation) 은 handedInQty === Σremaining balances(+settled+returned+shortage) 를
    // 요구한다 — 추가한 PACKING 잔량만큼 handedInQty 도 함께 올려야 다음 moveCustody 호출에서 위반되지 않는다.
    await tx
      .update(wmsTables.batchInventorySessions)
      .set({ handedInQty: fixture.session.handedInQty + qty })
      .where(eq(wmsTables.batchInventorySessions.id, fixture.session.id));
    return { item, line };
  }

  async function cleanupCommittedFixture(
    fixture: Awaited<ReturnType<typeof seedReadyShipment>>,
    commandKeys: readonly string[],
  ): Promise<void> {
    await db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as DbTx;
      const attempts = await tx
        .select({
          id: wmsTables.dispatchAttempts.id,
          stockJournalId: wmsTables.dispatchAttempts.stockJournalId,
          reversalJournalId: wmsTables.dispatchAttempts.reversalJournalId,
        })
        .from(wmsTables.dispatchAttempts)
        .where(eq(wmsTables.dispatchAttempts.shipmentId, fixture.shipment.id));
      const attemptIds = attempts.map((attempt) => attempt.id);
      const sources = attemptIds.length
        ? await tx
            .select({ stockEventId: wmsTables.dispatchAttemptSources.stockEventId })
            .from(wmsTables.dispatchAttemptSources)
            .where(inArray(wmsTables.dispatchAttemptSources.dispatchAttemptId, attemptIds))
        : [];
      const stockEventIds = sources.flatMap((source) => (source.stockEventId ? [source.stockEventId] : []));
      const journalIds = attempts.flatMap((attempt) =>
        [attempt.stockJournalId, attempt.reversalJournalId].filter((id): id is string => id !== null),
      );

      if (commandKeys.length > 0) {
        await tx
          .delete(wmsTables.fulfillmentCommandRequests)
          .where(inArray(wmsTables.fulfillmentCommandRequests.idempotencyKey, [...commandKeys]));
      }
      await tx.delete(wmsTables.auditLogs).where(eq(wmsTables.auditLogs.userId, fixture.actorId));
      const outboxAggregateIds = [fixture.shipment.id, fixture.fulfillmentOrder.id, ...stockEventIds];
      await tx.delete(outbox_events).where(inArray(outbox_events.aggregateId, outboxAggregateIds));

      if (attemptIds.length > 0) {
        await tx
          .delete(wmsTables.dispatchAttemptSources)
          .where(inArray(wmsTables.dispatchAttemptSources.dispatchAttemptId, attemptIds));
        await tx.delete(wmsTables.dispatchAttempts).where(inArray(wmsTables.dispatchAttempts.id, attemptIds));
      }
      if (stockEventIds.length > 0) {
        await tx.delete(wmsTables.stockEvents).where(inArray(wmsTables.stockEvents.id, stockEventIds));
      }
      if (journalIds.length > 0) {
        await tx.delete(wmsTables.stockJournals).where(inArray(wmsTables.stockJournals.id, journalIds));
      }

      await tx
        .delete(wmsTables.batchInventorySessionEvents)
        .where(eq(wmsTables.batchInventorySessionEvents.sessionId, fixture.session.id));
      await tx
        .delete(wmsTables.batchInventorySessionBalances)
        .where(eq(wmsTables.batchInventorySessionBalances.sessionId, fixture.session.id));
      await tx
        .delete(wmsTables.batchInventorySessions)
        .where(eq(wmsTables.batchInventorySessions.id, fixture.session.id));
      await tx
        .delete(wmsTables.pickingSourceAllocations)
        .where(eq(wmsTables.pickingSourceAllocations.workItemId, fixture.workItem.id));
      await tx
        .delete(wmsTables.outboundBatchWorkItems)
        .where(eq(wmsTables.outboundBatchWorkItems.id, fixture.workItem.id));
      await tx
        .delete(wmsTables.stockReservations)
        .where(eq(wmsTables.stockReservations.shipmentLineId, fixture.line.id));
      await tx.delete(wmsTables.waybills).where(eq(wmsTables.waybills.shipmentId, fixture.shipment.id));
      await tx.delete(wmsTables.shipmentLines).where(eq(wmsTables.shipmentLines.id, fixture.line.id));
      await tx.delete(wmsTables.shipments).where(eq(wmsTables.shipments.id, fixture.shipment.id));
      await tx.delete(wmsTables.fulfillmentOrderItems).where(eq(wmsTables.fulfillmentOrderItems.id, fixture.item.id));
      await tx
        .delete(wmsTables.fulfillmentOrders)
        .where(eq(wmsTables.fulfillmentOrders.id, fixture.fulfillmentOrder.id));
      await tx.delete(wmsTables.salesOrderLines).where(eq(wmsTables.salesOrderLines.id, fixture.salesOrderLine.id));
      await tx.delete(wmsTables.salesOrders).where(eq(wmsTables.salesOrders.id, fixture.salesOrder.id));
      await tx
        .delete(wmsTables.stockLedgers)
        .where(
          and(
            eq(wmsTables.stockLedgers.skuId, fixture.sku.id),
            eq(wmsTables.stockLedgers.warehouseId, fixture.warehouse.id),
            eq(wmsTables.stockLedgers.locationId, fixture.location.id),
            eq(wmsTables.stockLedgers.stockState, 'ON_HAND'),
          ),
        );
      await tx.delete(wmsTables.skuBarcodes).where(eq(wmsTables.skuBarcodes.skuId, fixture.sku.id));
      await tx.delete(wmsTables.skus).where(eq(wmsTables.skus.id, fixture.sku.id));
      await tx.delete(wmsTables.holders).where(eq(wmsTables.holders.id, fixture.holder.id));
      await tx.delete(wmsTables.locations).where(eq(wmsTables.locations.id, fixture.location.id));
      await tx.delete(wmsTables.outboundBatches).where(eq(wmsTables.outboundBatches.id, fixture.batch.id));
      await tx.delete(wmsTables.warehouses).where(eq(wmsTables.warehouses.id, fixture.warehouse.id));
    });
  }

  async function waitForLockWaiters(applicationPrefix: string, expected: number): Promise<void> {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const [row] = await client<{ count: number }[]>`
        SELECT count(*)::int AS count
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND application_name LIKE ${`${applicationPrefix}%`}
          AND wait_event_type = 'Lock'
      `;
      if (Number(row?.count ?? 0) >= expected) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`Timed out waiting for ${expected} independent dispatch lock waiters`);
  }

  async function addSplitShipment(tx: DbTx, base: Awaited<ReturnType<typeof seedReadyShipment>>, quantity: number) {
    const suffix = randomUUID();
    const [sourceBalance] = await tx
      .select()
      .from(wmsTables.batchInventorySessionBalances)
      .where(eq(wmsTables.batchInventorySessionBalances.sessionId, base.session.id));
    const [shipment] = await tx
      .insert(wmsTables.shipments)
      .values({
        warehouseId: warehouseIdOf(base.shipment),
        status: 'planned',
        recipientSnapshot: base.shipment.recipientSnapshot,
        plannedAt: new Date(),
      })
      .returning();
    const [line] = await tx
      .insert(wmsTables.shipmentLines)
      .values({
        shipmentId: shipment.id,
        fulfillmentOrderItemId: base.item.id,
        skuId: base.sku.id,
        qty: quantity,
        reservedQty: quantity,
        inspectedQty: quantity - 1,
      })
      .returning();
    await tx.insert(wmsTables.stockReservations).values({
      targetType: 'SHIPMENT_LINE',
      targetId: line.id,
      shipmentLineId: line.id,
      skuId: base.sku.id,
      warehouseId: warehouseIdOf(base.shipment),
      quantity,
      status: 'confirmed',
      requestedAt: new Date(),
    });
    const [batch] = await tx
      .insert(wmsTables.outboundBatches)
      .values({
        batchNumber: `DISPATCH-SPLIT-${suffix}`,
        warehouseId: warehouseIdOf(base.shipment),
        pickingMethod: 'individual',
        status: 'picking',
        // startBatchPicking 은 배정·세션과 같은 트랜잭션에서 started_at 을 찍는다 — 배정이 있는 배치는 시작된 배치다(I1).
        startedAt: new Date(),
      })
      .returning();
    const [workItem] = await tx
      .insert(wmsTables.outboundBatchWorkItems)
      .values({
        batchId: batch.id,
        shipmentId: shipment.id,
        status: 'packing',
        packerId: base.actorId,
        packerClaimedAt: new Date(),
        leaseExpiresAt: new Date(Date.now() + 60_000),
        leaseVersion: 1,
      })
      .returning();
    const [allocation] = await tx
      .insert(wmsTables.pickingSourceAllocations)
      .values({
        workItemId: workItem.id,
        shipmentLineId: line.id,
        sourceLocationId: sourceBalance.sourceLocationId!,
        qty: quantity,
        sourceStockVersion: base.ledger.version,
      })
      .returning();
    const [session] = await tx
      .insert(wmsTables.batchInventorySessions)
      .values({ batchId: batch.id, status: 'active', handedInQty: quantity })
      .returning();
    await tx.insert(wmsTables.batchInventorySessionEvents).values({
      sessionId: session.id,
      idempotencyKey: `start:${batch.id}:${allocation.id}`,
      eventType: 'HAND_IN',
      skuId: base.sku.id,
      quantity,
      toCustodyType: 'AT_SOURCE',
      toSourceLocationId: sourceBalance.sourceLocationId,
      payload: {
        sequence: 0,
        batchId: batch.id,
        workItemId: workItem.id,
        allocationId: allocation.id,
        shipmentLineId: line.id,
        sourceStockVersion: base.ledger.version,
        requestHash: 'b'.repeat(64),
      },
    });
    await tx.insert(wmsTables.batchInventorySessionBalances).values([
      {
        sessionId: session.id,
        skuId: base.sku.id,
        sourceLocationId: sourceBalance.sourceLocationId,
        custodyType: 'PACKING',
        custodyRef: `work-item:${shipment.id}`,
        shipmentLineId: line.id,
        qty: 1,
      },
      {
        sessionId: session.id,
        skuId: base.sku.id,
        sourceLocationId: sourceBalance.sourceLocationId,
        custodyType: 'PACKED',
        custodyRef: `work-item:${shipment.id}`,
        shipmentLineId: line.id,
        qty: quantity - 1,
      },
    ]);
    const [waybill] = await tx
      .insert(wmsTables.waybills)
      .values({
        shipmentId: shipment.id,
        source: 'manual',
        carrier: 'HANJIN',
        status: 'registered',
        trackingNo: `TRACK-${suffix}`,
        manifestVersion: shipment.manifestVersion,
        recipientHash: canonicalFulfillmentRequestHash(shipment.recipientSnapshot),
      })
      .returning();
    return { waybill, line, session, shipment };
  }

  it('commits the last scan, exact-source SHIP, reservation/session settlement, progress and outbox atomically', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedReadyShipment(tx);
      const result = await services(tx).inspectionScan(fixture.shipment.id, {
        barcode: fixture.barcode,
        quantity: 1,
        actor: { id: fixture.actorId, roles: ['logistics_worker'] },
        idempotencyKey: `dispatch-scan-${randomUUID()}`,
      });
      expect(result).toMatchObject({ status: 'shipped', attemptNo: 1 });
      expect(typeof result.dispatchAttemptId).toBe('string');

      const [shipment] = await tx
        .select()
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, fixture.shipment.id));
      const [line] = await tx
        .select()
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.id, fixture.line.id));
      const [item] = await tx
        .select()
        .from(wmsTables.fulfillmentOrderItems)
        .where(eq(wmsTables.fulfillmentOrderItems.id, fixture.item.id));
      const [reservation] = await tx
        .select()
        .from(wmsTables.stockReservations)
        .where(eq(wmsTables.stockReservations.shipmentLineId, fixture.line.id));
      const [ledger] = await tx
        .select()
        .from(wmsTables.stockLedgers)
        .where(
          and(
            eq(wmsTables.stockLedgers.skuId, fixture.sku.id),
            eq(wmsTables.stockLedgers.warehouseId, warehouseIdOf(fixture.shipment)),
            eq(wmsTables.stockLedgers.stockState, 'ON_HAND'),
          ),
        );
      const [attempt] = await tx
        .select()
        .from(wmsTables.dispatchAttempts)
        .where(eq(wmsTables.dispatchAttempts.id, result.dispatchAttemptId!));
      const [source] = await tx
        .select()
        .from(wmsTables.dispatchAttemptSources)
        .where(eq(wmsTables.dispatchAttemptSources.dispatchAttemptId, attempt.id));
      const [session] = await tx
        .select()
        .from(wmsTables.batchInventorySessions)
        .where(eq(wmsTables.batchInventorySessions.id, fixture.session.id));
      const [waybill] = await tx
        .select()
        .from(wmsTables.waybills)
        .where(eq(wmsTables.waybills.shipmentId, fixture.shipment.id));
      const events = await tx
        .select()
        .from(outbox_events)
        .where(
          and(
            inArray(outbox_events.topic, ['shipments.events.v1', 'fulfillments.events.v2', 'fulfillments.events.v1']),
            inArray(outbox_events.aggregateId, [fixture.shipment.id, fixture.fulfillmentOrder.id]),
          ),
        );

      expect(shipment).toMatchObject({ status: 'shipped' });
      expect(line).toMatchObject({ inspectedQty: 2, reservedQty: 0 });
      expect(item).toMatchObject({ shippedQty: 2, status: 'completed' });
      expect(reservation).toMatchObject({
        status: 'released',
        stateReason: `shipment-dispatch:${result.dispatchAttemptId}`,
      });
      expect(ledger.qty).toBe(0);
      // dispatch 는 assertDispatchable→markUsed seam 을 태워 활성 waybill 을 used 로 전이시키고,
      // dispatch attempt 는 그 waybill 을 발송증거로 기록한다(구 invoice_id write 대체).
      expect(waybill).toMatchObject({ id: fixture.waybill.id, status: 'used' });
      expect(attempt).toMatchObject({ status: 'dispatched', waybillId: fixture.waybill.id });
      expect(source).toMatchObject({ shipmentLineId: fixture.line.id, qty: 2 });
      expect(typeof source.stockEventId).toBe('string');
      expect(session).toMatchObject({ status: 'settled', settledQty: 2 });
      expect(events.map((event) => event.topic).sort()).toEqual([
        'fulfillments.events.v1',
        'fulfillments.events.v2',
        'shipments.events.v1',
      ]);
    });
  });

  it('구성 변경으로 대체된 qty 0 항목이 있는 FO 도 출고되고 v1 완료 이벤트는 나간 항목만 싣는다 (#1063)', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedReadyShipment(tx);
      // DraftBoxAmender 가 SKU 교체 뒤 남기는 모양: 같은 라인의 옛 SKU 항목이 qty 0, 줄 없음
      const [replacedSku] = await tx
        .insert(wmsTables.skus)
        .values({ name: 'Replaced SKU', code: `REPLACED-${randomUUID()}`, holderId: fixture.holder.id })
        .returning();
      await tx.insert(wmsTables.fulfillmentOrderItems).values({
        fulfillmentOrderId: fixture.fulfillmentOrder.id,
        salesOrderId: fixture.salesOrder.id,
        salesOrderLineId: fixture.salesOrderLine.id,
        skuId: replacedSku.id,
        qty: 0,
        status: 'pending',
      });

      const result = await services(tx).inspectionScan(fixture.shipment.id, {
        barcode: fixture.barcode,
        quantity: 1,
        actor: { id: fixture.actorId, roles: ['logistics_worker'] },
        idempotencyKey: `dispatch-scan-${randomUUID()}`,
      });

      expect(result).toMatchObject({ status: 'shipped' });
      const [shipped] = await tx
        .select()
        .from(outbox_events)
        .where(
          and(
            eq(outbox_events.topic, 'fulfillments.events.v1'),
            eq(outbox_events.aggregateId, fixture.fulfillmentOrder.id),
          ),
        );
      expect(shipped).toMatchObject({ eventType: 'FulfillmentShipped' });
      expect(shipped.payload).toMatchObject({
        messageType: 'FulfillmentShipped',
        payload: { shippedItems: [{ fulfillmentItemId: fixture.item.id, skuId: fixture.sku.id, shippedQty: 2 }] },
      });
    });
  });

  it('redispatches the same recalled shipment as attempt 2 with a new waybill and immutable attempt-1 history', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedReadyShipment(tx);
      const oldAttemptId = randomUUID();
      const oldRecallOperationId = randomUUID();
      // 이전 발송의 waybill 은 recall 로 voided(종료) 상태 — 활성-유니크 제약과 무관하므로 fixture 의
      // registered waybill 과 공존한다. 옛 attempt 는 이 voided waybill 을 발송증거로 참조한다.
      const [oldWaybill] = await tx
        .insert(wmsTables.waybills)
        .values({
          shipmentId: fixture.shipment.id,
          source: 'manual',
          carrier: 'HANJIN',
          status: 'voided',
          trackingNo: `OLD-${randomUUID()}`,
          manifestVersion: fixture.shipment.manifestVersion,
          recipientHash: canonicalFulfillmentRequestHash(fixture.shipment.recipientSnapshot),
          voidedAt: new Date('2026-07-15T01:00:00.000Z'),
        })
        .returning();
      const [oldJournal] = await tx
        .insert(wmsTables.stockJournals)
        .values({
          sourceType: 'SHIPMENT_DISPATCH_ATTEMPT',
          sourceId: oldAttemptId,
          idempotencyKey: `old-${randomUUID()}`,
        })
        .returning();
      const [oldReversalJournal] = await tx
        .insert(wmsTables.stockJournals)
        .values({
          sourceType: 'SHIPMENT_RECALL',
          sourceId: oldRecallOperationId,
          idempotencyKey: `old-recall-${randomUUID()}`,
        })
        .returning();
      const dispatchedAt = new Date('2026-07-15T00:00:00.000Z');
      const [oldAttempt] = await tx
        .insert(wmsTables.dispatchAttempts)
        .values({
          id: oldAttemptId,
          shipmentId: fixture.shipment.id,
          attemptNo: 1,
          status: 'recalled',
          idempotencyKey: `old-attempt-${randomUUID()}`,
          waybillId: oldWaybill.id,
          stockJournalId: oldJournal.id,
          reversalJournalId: oldReversalJournal.id,
          dispatchedAt,
          recalledAt: new Date('2026-07-15T01:00:00.000Z'),
        })
        .returning();
      const [oldEvent] = await tx
        .insert(wmsTables.stockEvents)
        .values({
          journalId: oldJournal.id,
          skuId: fixture.sku.id,
          fromWarehouseId: fixture.warehouse.id,
          fromLocationId: fixture.location.id,
          fromState: 'ON_HAND',
          transitionType: 'SHIP',
          quantity: fixture.line.qty,
          occurredAt: dispatchedAt,
          idempotencyKey: `old-event-${randomUUID()}`,
          eventStatus: 'POSTED',
        })
        .returning();
      const [oldSource] = await tx
        .insert(wmsTables.dispatchAttemptSources)
        .values({
          dispatchAttemptId: oldAttempt.id,
          shipmentLineId: fixture.line.id,
          sourceLocationId: fixture.location.id,
          qty: fixture.line.qty,
          stockEventId: oldEvent.id,
        })
        .returning();
      const [oldTracking] = await tx
        .insert(wmsTables.shipmentTracking)
        .values({
          shipmentId: fixture.shipment.id,
          dispatchAttemptId: oldAttempt.id,
          providerEventId: `old-tracking-${randomUUID()}`,
          status: 'shipped',
          timestamp: dispatchedAt,
        })
        .returning();

      const result = await services(tx).inspectionScan(fixture.shipment.id, {
        barcode: fixture.barcode,
        quantity: 1,
        actor: { id: fixture.actorId, roles: ['logistics_worker'] },
        idempotencyKey: `redispatch-scan-${randomUUID()}`,
      });

      expect(result).toMatchObject({ status: 'shipped', attemptNo: 2 });
      const attempts = await tx
        .select()
        .from(wmsTables.dispatchAttempts)
        .where(eq(wmsTables.dispatchAttempts.shipmentId, fixture.shipment.id))
        .orderBy(wmsTables.dispatchAttempts.attemptNo);
      expect(attempts).toHaveLength(2);
      expect(attempts[0]).toMatchObject({
        id: oldAttempt.id,
        attemptNo: 1,
        status: 'recalled',
        waybillId: oldWaybill.id,
      });
      expect(attempts[1]).toMatchObject({
        id: result.dispatchAttemptId,
        attemptNo: 2,
        status: 'dispatched',
        waybillId: fixture.waybill.id,
      });
      const [sourceAfter] = await tx
        .select()
        .from(wmsTables.dispatchAttemptSources)
        .where(eq(wmsTables.dispatchAttemptSources.id, oldSource.id));
      const [trackingAfter] = await tx
        .select()
        .from(wmsTables.shipmentTracking)
        .where(eq(wmsTables.shipmentTracking.id, oldTracking.id));
      expect(sourceAfter).toEqual(oldSource);
      expect(trackingAfter).toEqual(oldTracking);
    });
  });

  it('replays the same last-scan command without a second attempt or SHIP event', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedReadyShipment(tx);
      const service = services(tx);
      const input = {
        barcode: fixture.barcode,
        quantity: 1,
        actor: { id: fixture.actorId, roles: ['logistics_worker'] },
        idempotencyKey: `dispatch-replay-${randomUUID()}`,
      };
      const first = await service.inspectionScan(fixture.shipment.id, input);
      const outboxAfterFirst = await tx
        .select({
          id: outbox_events.id,
          topic: outbox_events.topic,
          idempotencyKey: outbox_events.idempotencyKey,
        })
        .from(outbox_events)
        .where(
          and(
            inArray(outbox_events.topic, ['shipments.events.v1', 'fulfillments.events.v2', 'fulfillments.events.v1']),
            inArray(outbox_events.aggregateId, [fixture.shipment.id, fixture.fulfillmentOrder.id]),
          ),
        );
      const replay = await service.inspectionScan(fixture.shipment.id, input);
      const attempts = await tx
        .select()
        .from(wmsTables.dispatchAttempts)
        .where(eq(wmsTables.dispatchAttempts.shipmentId, fixture.shipment.id));
      const shipEvents = await tx
        .select()
        .from(wmsTables.stockEvents)
        .where(eq(wmsTables.stockEvents.transitionType, 'SHIP'));
      const outboxAfterReplay = await tx
        .select({
          id: outbox_events.id,
          topic: outbox_events.topic,
          idempotencyKey: outbox_events.idempotencyKey,
        })
        .from(outbox_events)
        .where(
          and(
            inArray(outbox_events.topic, ['shipments.events.v1', 'fulfillments.events.v2', 'fulfillments.events.v1']),
            inArray(outbox_events.aggregateId, [fixture.shipment.id, fixture.fulfillmentOrder.id]),
          ),
        );

      expect(replay).toEqual(first);
      expect(attempts).toHaveLength(1);
      expect(shipEvents.filter((event) => event.journalId === attempts[0].stockJournalId)).toHaveLength(1);
      expect(outboxAfterReplay).toEqual(outboxAfterFirst);
      expect(outboxAfterReplay.map((event) => `${event.topic}:${event.idempotencyKey}`).sort()).toEqual(
        [
          `shipments.events.v1:${first.dispatchAttemptId}`,
          `fulfillments.events.v2:${first.dispatchAttemptId}:${fixture.fulfillmentOrder.id}`,
          `fulfillments.events.v1:${fixture.fulfillmentOrder.id}:fully-shipped`,
        ].sort(),
      );
    });
  });

  it('serializes different-key last scans across independent transactions so exactly one dispatches', async () => {
    const fixture = await db.transaction((tx) => seedReadyShipment(tx as unknown as DbTx));
    const applicationPrefix = `dispatch-race-${randomUUID()}`;
    const firstDb = isolatedDb(`${applicationPrefix}-first`);
    const secondDb = isolatedDb(`${applicationPrefix}-second`);
    const blockerDb = isolatedDb(`${applicationPrefix}-blocker`);
    const firstKey = `dispatch-race-a-${randomUUID()}`;
    const secondKey = `dispatch-race-b-${randomUUID()}`;
    const actor = { id: fixture.actorId, roles: ['logistics_worker'] };
    let releaseBlocker: (() => void) | undefined;
    let blocker: Promise<unknown> | undefined;
    let race: Promise<PromiseSettledResult<unknown>[]> | undefined;

    try {
      let markBlockedRowLocked: (() => void) | undefined;
      const blockedRowLocked = new Promise<void>((resolve) => {
        markBlockedRowLocked = resolve;
      });
      const blockerRelease = new Promise<void>((resolve) => {
        releaseBlocker = resolve;
      });
      blocker = blockerDb.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT id FROM shipments WHERE id = ${fixture.shipment.id}::uuid FOR UPDATE`);
        markBlockedRowLocked?.();
        await blockerRelease;
      });
      await blockedRowLocked;

      const firstService = serviceFor(makeDbService(firstDb.db));
      const secondService = serviceFor(makeDbService(secondDb.db));
      race = Promise.allSettled([
        firstService.inspectionScan(fixture.shipment.id, {
          barcode: fixture.barcode,
          quantity: 1,
          actor,
          idempotencyKey: firstKey,
        }),
        secondService.inspectionScan(fixture.shipment.id, {
          barcode: fixture.barcode,
          quantity: 1,
          actor,
          idempotencyKey: secondKey,
        }),
      ]);
      await waitForLockWaiters(applicationPrefix, 2);
      releaseBlocker?.();
      await blocker;
      const results = await race;

      const attempts = await db
        .select()
        .from(wmsTables.dispatchAttempts)
        .where(eq(wmsTables.dispatchAttempts.shipmentId, fixture.shipment.id));
      const sources = await db
        .select()
        .from(wmsTables.dispatchAttemptSources)
        .where(eq(wmsTables.dispatchAttemptSources.dispatchAttemptId, attempts[0].id));
      const shipEvents = await db
        .select()
        .from(wmsTables.stockEvents)
        .where(eq(wmsTables.stockEvents.id, sources[0].stockEventId!));
      const outbox = await db
        .select({
          topic: outbox_events.topic,
          idempotencyKey: outbox_events.idempotencyKey,
        })
        .from(outbox_events)
        .where(
          inArray(outbox_events.aggregateId, [
            fixture.shipment.id,
            fixture.fulfillmentOrder.id,
            sources[0].stockEventId!,
          ]),
        );

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
      expect(attempts).toHaveLength(1);
      expect(sources).toHaveLength(1);
      expect(shipEvents).toHaveLength(1);
      expect(shipEvents[0]).toMatchObject({ transitionType: 'SHIP', journalId: attempts[0].stockJournalId });
      expect(outbox.map((event) => `${event.topic}:${event.idempotencyKey}`).sort()).toEqual(
        [
          `inventory.events.v1:stock-event:${sources[0].stockEventId}`,
          `shipments.events.v1:${attempts[0].id}`,
          `fulfillments.events.v2:${attempts[0].id}:${fixture.fulfillmentOrder.id}`,
          `fulfillments.events.v1:${fixture.fulfillmentOrder.id}:fully-shipped`,
        ].sort(),
      );
    } finally {
      releaseBlocker?.();
      await blocker?.catch(() => undefined);
      await race?.catch(() => undefined);
      await Promise.all([firstDb.sql.end(), secondDb.sql.end(), blockerDb.sql.end()]);
      await cleanupCommittedFixture(fixture, [firstKey, secondKey]);
    }
  });

  it('rolls back inspection custody and every economic effect when the active waybill is stale', async () => {
    const fixture = await db.transaction((tx) => seedReadyShipment(tx as unknown as DbTx));
    const commandKey = `dispatch-stale-waybill-${randomUUID()}`;
    const commandDb = isolatedDb(`dispatch-stale-${randomUUID()}`);

    try {
      // 활성 waybill 의 recipientHash 를 shipment 와 어긋나게 만들어 assertDispatchable 이 WAYBILL_STALE 로 막게 한다.
      await db
        .update(wmsTables.waybills)
        .set({ recipientHash: 'b'.repeat(64) })
        .where(eq(wmsTables.waybills.id, fixture.waybill.id));

      const loadSnapshot = async () => {
        const [line] = await db
          .select({
            inspectedQty: wmsTables.shipmentLines.inspectedQty,
            reservedQty: wmsTables.shipmentLines.reservedQty,
            lineVersion: wmsTables.shipmentLines.lineVersion,
          })
          .from(wmsTables.shipmentLines)
          .where(eq(wmsTables.shipmentLines.id, fixture.line.id));
        const balances = await db
          .select({
            custodyType: wmsTables.batchInventorySessionBalances.custodyType,
            qty: wmsTables.batchInventorySessionBalances.qty,
            version: wmsTables.batchInventorySessionBalances.version,
          })
          .from(wmsTables.batchInventorySessionBalances)
          .where(eq(wmsTables.batchInventorySessionBalances.sessionId, fixture.session.id));
        const sessionEvents = await db
          .select({
            id: wmsTables.batchInventorySessionEvents.id,
            eventType: wmsTables.batchInventorySessionEvents.eventType,
            quantity: wmsTables.batchInventorySessionEvents.quantity,
          })
          .from(wmsTables.batchInventorySessionEvents)
          .where(eq(wmsTables.batchInventorySessionEvents.sessionId, fixture.session.id));
        const [ledger] = await db
          .select({ qty: wmsTables.stockLedgers.qty, version: wmsTables.stockLedgers.version })
          .from(wmsTables.stockLedgers)
          .where(
            and(
              eq(wmsTables.stockLedgers.skuId, fixture.sku.id),
              eq(wmsTables.stockLedgers.warehouseId, fixture.warehouse.id),
              eq(wmsTables.stockLedgers.locationId, fixture.location.id),
              eq(wmsTables.stockLedgers.stockState, 'ON_HAND'),
            ),
          );
        const reservations = await db
          .select({
            id: wmsTables.stockReservations.id,
            quantity: wmsTables.stockReservations.quantity,
            status: wmsTables.stockReservations.status,
            stateReason: wmsTables.stockReservations.stateReason,
            invalidatedAt: wmsTables.stockReservations.invalidatedAt,
          })
          .from(wmsTables.stockReservations)
          .where(eq(wmsTables.stockReservations.shipmentLineId, fixture.line.id));
        const attempts = await db
          .select({ id: wmsTables.dispatchAttempts.id })
          .from(wmsTables.dispatchAttempts)
          .where(eq(wmsTables.dispatchAttempts.shipmentId, fixture.shipment.id));
        const shipEvents = await db
          .select({ id: wmsTables.stockEvents.id })
          .from(wmsTables.stockEvents)
          .where(
            and(eq(wmsTables.stockEvents.skuId, fixture.sku.id), eq(wmsTables.stockEvents.transitionType, 'SHIP')),
          );
        const outbox = await db
          .select({ id: outbox_events.id })
          .from(outbox_events)
          .where(
            inArray(outbox_events.partitionKey, [fixture.shipment.id, fixture.fulfillmentOrder.id, fixture.sku.id]),
          );
        const commands = await db
          .select({ id: wmsTables.fulfillmentCommandRequests.id })
          .from(wmsTables.fulfillmentCommandRequests)
          .where(eq(wmsTables.fulfillmentCommandRequests.idempotencyKey, commandKey));
        return {
          attempts,
          balances: balances.sort((left, right) => left.custodyType.localeCompare(right.custodyType)),
          commands,
          ledger,
          line,
          outbox,
          reservations,
          sessionEvents,
          shipEvents,
        };
      };

      const before = await loadSnapshot();
      await expect(
        serviceFor(makeDbService(commandDb.db)).inspectionScan(fixture.shipment.id, {
          barcode: fixture.barcode,
          quantity: 1,
          actor: { id: fixture.actorId, roles: ['logistics_worker'] },
          idempotencyKey: commandKey,
        }),
        // WaybillService 는 @app/shared ConflictError(message 에 코드 prefix)를 던진다 — Nest .response.code 아님.
      ).rejects.toThrow(/WAYBILL_STALE/);
      const after = await loadSnapshot();

      expect(before).toMatchObject({
        attempts: [],
        commands: [],
        ledger: { qty: 2 },
        line: { inspectedQty: 1, reservedQty: 2 },
        outbox: [],
        shipEvents: [],
      });
      expect(after).toEqual(before);
    } finally {
      await commandDb.sql.end();
      await cleanupCommittedFixture(fixture, [commandKey]);
    }
  });

  it('emits v1 full completion only once when 6/4 split shipments dispatch sequentially', async () => {
    await inRollbackTx(db, async (tx) => {
      const first = await seedReadyShipment(tx);
      await tx.update(wmsTables.stockLedgers).set({ qty: 10 }).where(eq(wmsTables.stockLedgers.skuId, first.sku.id));
      await tx
        .update(wmsTables.fulfillmentOrders)
        .set({ totalQty: 10, totalReservedQty: 10 })
        .where(eq(wmsTables.fulfillmentOrders.id, first.fulfillmentOrder.id));
      await tx
        .update(wmsTables.fulfillmentOrderItems)
        .set({ qty: 10, reservedQty: 10 })
        .where(eq(wmsTables.fulfillmentOrderItems.id, first.item.id));
      await tx
        .update(wmsTables.shipmentLines)
        .set({ qty: 6, reservedQty: 6, inspectedQty: 5 })
        .where(eq(wmsTables.shipmentLines.id, first.line.id));
      await tx
        .update(wmsTables.stockReservations)
        .set({ quantity: 6 })
        .where(eq(wmsTables.stockReservations.shipmentLineId, first.line.id));
      await tx
        .update(wmsTables.pickingSourceAllocations)
        .set({ qty: 6 })
        .where(eq(wmsTables.pickingSourceAllocations.shipmentLineId, first.line.id));
      await tx
        .update(wmsTables.batchInventorySessions)
        .set({ handedInQty: 6 })
        .where(eq(wmsTables.batchInventorySessions.id, first.session.id));
      await tx
        .update(wmsTables.batchInventorySessionEvents)
        .set({ quantity: 6 })
        .where(eq(wmsTables.batchInventorySessionEvents.sessionId, first.session.id));
      await tx
        .update(wmsTables.batchInventorySessionBalances)
        .set({ qty: 5 })
        .where(
          and(
            eq(wmsTables.batchInventorySessionBalances.sessionId, first.session.id),
            eq(wmsTables.batchInventorySessionBalances.custodyType, 'PACKED'),
          ),
        );
      const second = await addSplitShipment(tx, first, 4);
      const service = services(tx);

      await service.inspectionScan(first.shipment.id, {
        barcode: first.barcode,
        quantity: 1,
        actor: { id: first.actorId, roles: ['logistics_worker'] },
        idempotencyKey: `dispatch-split-first-${randomUUID()}`,
      });
      let v1 = await tx
        .select()
        .from(outbox_events)
        .where(
          and(
            eq(outbox_events.topic, 'fulfillments.events.v1'),
            eq(outbox_events.idempotencyKey, `${first.fulfillmentOrder.id}:fully-shipped`),
          ),
        );
      expect(v1).toHaveLength(0);

      await service.inspectionScan(second.shipment.id, {
        barcode: first.barcode,
        quantity: 1,
        actor: { id: first.actorId, roles: ['logistics_worker'] },
        idempotencyKey: `dispatch-split-second-${randomUUID()}`,
      });
      v1 = await tx
        .select()
        .from(outbox_events)
        .where(
          and(
            eq(outbox_events.topic, 'fulfillments.events.v1'),
            eq(outbox_events.idempotencyKey, `${first.fulfillmentOrder.id}:fully-shipped`),
          ),
        );
      expect(v1).toHaveLength(1);
    });
  });

  it('persists force quantities and operator context in the required audit record', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedReadyShipment(tx);
      const response = await services(tx).forceDispatch(fixture.shipment.id, {
        reason: 'scanner outage',
        csCaseId: CS_CASE_ID,
        note: 'approved by warehouse lead',
        actor: { id: fixture.actorId, roles: ['logistics_manager'] },
        idempotencyKey: `dispatch-force-${randomUUID()}`,
        authorization: grantedPermissionDecision('fulfillment.dispatch.force'),
      });
      const [audit] = await tx
        .select()
        .from(wmsTables.auditLogs)
        .where(
          and(
            eq(wmsTables.auditLogs.action, 'shipment.dispatch.force'),
            eq(wmsTables.auditLogs.userId, fixture.actorId),
          ),
        );

      expect(response.forcedQuantities).toEqual([{ shipmentLineId: fixture.line.id, quantity: 1 }]);
      expect(audit).toMatchObject({ userId: fixture.actorId });
      expect(audit.metadata).toMatchObject({
        dispatchAttemptId: response.dispatchAttemptId,
        reason: 'scanner outage',
        csCaseId: CS_CASE_ID,
        note: 'approved by warehouse lead',
        forcedQuantities: [{ shipmentLineId: fixture.line.id, quantity: 1 }],
        authorization: { scope: 'fulfillment.dispatch.force', granted: true, source: 'permission_guard' },
      });
    });
  });

  describe('강제 출고 작업 기록', () => {
    async function forceOperations(tx: DbTx, shipmentId: string) {
      return tx
        .select({
          id: wmsTables.shipmentOperations.id,
          status: wmsTables.shipmentOperations.status,
          reason: wmsTables.shipmentOperations.reason,
          reasonCode: wmsTables.shipmentOperations.reasonCode,
          requestChannel: wmsTables.shipmentOperations.requestChannel,
          idempotencyKey: wmsTables.shipmentOperations.idempotencyKey,
          requestHash: wmsTables.shipmentOperations.requestHash,
          afterVersion: wmsTables.shipmentOperationMembers.afterManifestVersion,
        })
        .from(wmsTables.shipmentOperations)
        .innerJoin(
          wmsTables.shipmentOperationMembers,
          eq(wmsTables.shipmentOperationMembers.operationId, wmsTables.shipmentOperations.id),
        )
        .where(
          and(
            eq(wmsTables.shipmentOperationMembers.shipmentId, shipmentId),
            eq(wmsTables.shipmentOperations.type, 'force_dispatch'),
          ),
        );
    }

    it('사유 코드로 강제 출고하면 완료된 작업 행 하나와 멤버 하나가 남는다', async () => {
      await inRollbackTx(db, async (tx) => {
        const fixture = await seedReadyShipment(tx);
        const key = `dispatch-force-${randomUUID()}`;
        await services(tx).forceDispatch(fixture.shipment.id, {
          reason: '무시되는 글',
          reasonCode: 'scan_unavailable',
          actor: { id: fixture.actorId, roles: ['logistics_manager'] },
          idempotencyKey: key,
          authorization: grantedPermissionDecision('fulfillment.dispatch.force'),
        });

        const rows = await forceOperations(tx, fixture.shipment.id);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          status: 'completed',
          reason: '바코드·스캔 불가',
          reasonCode: 'scan_unavailable',
          requestChannel: null,
          idempotencyKey: key,
        });
        const [command] = await tx
          .select({ requestHash: wmsTables.fulfillmentCommandRequests.requestHash })
          .from(wmsTables.fulfillmentCommandRequests)
          .where(
            and(
              eq(wmsTables.fulfillmentCommandRequests.commandType, 'shipment.dispatch.force'),
              eq(wmsTables.fulfillmentCommandRequests.idempotencyKey, key),
            ),
          );
        expect(rows[0].requestHash).toBe(command.requestHash);
      });
    });

    it('같은 키로 다시 보내도 작업 행은 하나이고 새 칸이 없는 요청의 해시는 그대로다', async () => {
      await inRollbackTx(db, async (tx) => {
        const fixture = await seedReadyShipment(tx);
        const key = `dispatch-force-${randomUUID()}`;
        const input = {
          reason: 'scanner outage',
          actor: { id: fixture.actorId, roles: ['logistics_manager'] },
          idempotencyKey: key,
          authorization: grantedPermissionDecision('fulfillment.dispatch.force'),
        };
        await services(tx).forceDispatch(fixture.shipment.id, input);
        await services(tx).forceDispatch(fixture.shipment.id, input);

        const rows = await forceOperations(tx, fixture.shipment.id);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ reason: 'scanner outage', reasonCode: null });
        expect(rows[0].requestHash).toBe(
          canonicalFulfillmentRequestHash({
            shipmentId: fixture.shipment.id,
            reason: 'scanner outage',
            csCaseId: null,
            note: null,
            actorId: fixture.actorId,
          }),
        );
      });
    });

    it('모르는 사유 코드는 명령 키를 잡기 전에 거절한다', async () => {
      await inRollbackTx(db, async (tx) => {
        const fixture = await seedReadyShipment(tx);
        const key = `dispatch-force-${randomUUID()}`;
        await expect(
          services(tx).forceDispatch(fixture.shipment.id, {
            reason: 'x',
            reasonCode: 'nope',
            actor: { id: fixture.actorId, roles: ['logistics_manager'] },
            idempotencyKey: key,
            authorization: grantedPermissionDecision('fulfillment.dispatch.force'),
          }),
        ).rejects.toThrow('Unknown reason code');
        const claimed = await tx
          .select({ id: wmsTables.fulfillmentCommandRequests.id })
          .from(wmsTables.fulfillmentCommandRequests)
          .where(eq(wmsTables.fulfillmentCommandRequests.idempotencyKey, key));
        expect(claimed).toHaveLength(0);
      });
    });
  });

  it('inspectShipmentLines 는 라인을 직접 받아 전량 검수 시 자동 출고한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedReadyShipment(tx);
      // 픽스처는 inspectedQty=1 (qty=2) 로 시작한다 — 남은 1개를 라인 지정으로 검수한다.
      const response = await services(tx).inspectShipmentLines(
        fixture.shipment.id,
        {
          entries: [{ shipmentLineId: fixture.line.id, quantity: 1 }],
          actor: { id: fixture.actorId, roles: ['logistics_worker'] },
          idempotencyKey: `direct-inspect-${randomUUID()}`,
        },
        tx,
      );

      expect(response.status).toBe('shipped');
      expect(response.dispatchAttemptId).not.toBeNull();

      const [line] = await tx
        .select()
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.id, fixture.line.id))
        .limit(1);
      expect(line.inspectedQty).toBe(2);
    });
  });

  it('inspectShipmentLines 는 같은 shipmentLineId 가 두 번 오면 상태 변경 없이 거부한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedReadyShipment(tx);

      await expect(
        services(tx).inspectShipmentLines(
          fixture.shipment.id,
          {
            entries: [
              { shipmentLineId: fixture.line.id, quantity: 1 },
              { shipmentLineId: fixture.line.id, quantity: 1 },
            ],
            actor: { id: fixture.actorId, roles: ['logistics_worker'] },
            idempotencyKey: `duplicate-line-${randomUUID()}`,
          },
          tx,
        ),
      ).rejects.toThrow(BadRequestException);

      const [line] = await tx
        .select()
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.id, fixture.line.id))
        .limit(1);
      expect(line.inspectedQty).toBe(1);
      expect(line.lineVersion).toBe(1);
    });
  });

  it('inspectShipmentLines 는 한 호출에 담긴 두 라인을 모두 검수하고 전량 검수 시 자동 출고한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedReadyShipment(tx);
      const second = await addParallelShipmentLine(tx, fixture, 1);

      const response = await services(tx).inspectShipmentLines(
        fixture.shipment.id,
        {
          entries: [
            { shipmentLineId: fixture.line.id, quantity: 1 },
            { shipmentLineId: second.line.id, quantity: 1 },
          ],
          actor: { id: fixture.actorId, roles: ['logistics_worker'] },
          idempotencyKey: `multi-line-inspect-${randomUUID()}`,
        },
        tx,
      );

      expect(response.status).toBe('shipped');
      expect(response.dispatchAttemptId).not.toBeNull();

      const lines = await tx
        .select()
        .from(wmsTables.shipmentLines)
        .where(inArray(wmsTables.shipmentLines.id, [fixture.line.id, second.line.id]))
        .orderBy(asc(wmsTables.shipmentLines.id));
      for (const line of lines) {
        expect(line.inspectedQty).toBe(line.qty);
      }

      const [shipment] = await tx
        .select()
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, fixture.shipment.id))
        .limit(1);
      expect(shipment.status).toBe('shipped');
    });
  });

  it('inspectionScan 은 바코드 경로를 유지한다 (회귀)', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedReadyShipment(tx);
      const response = await services(tx).inspectionScan(
        fixture.shipment.id,
        {
          barcode: fixture.barcode,
          quantity: 1,
          actor: { id: fixture.actorId, roles: ['logistics_worker'] },
          idempotencyKey: `barcode-inspect-${randomUUID()}`,
        },
        tx,
      );
      expect(response.status).toBe('shipped');
      expect(response.shipmentLineId).toBe(fixture.line.id);
    });
  });
});
