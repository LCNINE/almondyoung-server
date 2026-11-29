import { createCheckpointsForTesting } from '@app/authorization';
import { outboxPublisherFor } from '../outbox/__support__/outbox-publisher.factory';
import { assembleLabels } from '../waybill/__support__/label-fixtures';
import {
  FULFILLMENT_STREAM,
  FULFILLMENT_V2_STREAM,
  INVENTORY_STREAM,
  SHIPMENT_STREAM,
  CORE_ORDER_STREAM,
} from '@packages/event-contracts/streams';
import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { DbService } from '@app/db';
import { and, eq, gt, inArray, notInArray } from 'drizzle-orm';
import * as postgres from 'postgres';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { BatchControlledStockGuard } from '../../inventory/core/services/batch-controlled-stock.guard';
import { InventoryCommandService } from '../../inventory/core/services/inventory-command.service';
import { LocationService } from '../../inventory/core/services/location.service';
import { StockEventStore } from '../../inventory/core/repositories/stock-event.store';
import { allocationSettlerFor } from '../stock-allocation/__support__/settler-wiring';
import { ProductSellableQuantityService } from '../../inventory/product-sellable-quantity/services/product-sellable-quantity.service';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { BarcodeService } from '../../inventory/shared/services/barcode.service';
import { UnifiedReservationService } from '../../inventory/shared/services/unified-reservation.service';
import {
  assertOutboundV2Checkpoint,
  expectExactOutboxTopology,
  inRollbackTx,
  makeDb,
  type ExpectedOutboxTopology,
} from './__support__';
import { BatchInventorySessionService } from './batch-inventory-session.service';
import { canonicalFulfillmentRequestHash, FulfillmentCommandService } from './fulfillment-command.service';
import { FulfillmentInvariantService } from './fulfillment-invariant.service';
import { FulfillmentProgressService } from './fulfillment-progress.service';
import { FulfillmentWorkflowGate } from './fulfillment-workflow-gate.service';
import { OutboundBatchOrchestrator } from './outbound-batch-orchestrator.service';
import { ShipmentDispatchService } from './shipment-dispatch.service';
import { ShipmentPlanningService } from './shipment-planning.service';
import { ShipmentRecallService } from './shipment-recall.service';
import { ShipmentReservationService } from './shipment-reservation.service';
import { CarrierGatewayRegistry } from '../waybill/carrier/carrier-gateway.registry';
import type { HanjinConfig } from '../waybill/carrier/hanjin/hanjin.config';
import { WaybillIssueMachine } from '../waybill/waybill-issue.machine';
import { WaybillManager } from '../waybill/waybill.manager';
import { WaybillReader } from '../waybill/waybill.reader';
import { WaybillRepository } from '../waybill/waybill.repository';
import { WaybillService } from '../waybill/waybill.service';
import { BoxAllocationManager } from './box-allocation.manager';
import { assembleBoxWithdrawal } from './__support__/box-withdrawal-wiring';

// assertDispatchable(읽기 전용)만 소비 — carrier I/O 로 이어지는 필드는 실제로 쓰이지 않는다(더미 값).
const HANJIN_TEST_CONFIG: HanjinConfig = {
  clientId: 'CID',
  apiKey: 'AK',
  secretKey: 'SK',
  contractNo: 'CN',
  orderBaseUrl: 'https://o',
  printBaseUrl: 'https://p',
  timeoutMs: 15000,
  sender: { name: '보내는이', zip: '06236', baseAddress: '테헤란로 1', detailAddress: '10층', tel: '02-100-2000' },
  boxType: 'A',
  payType: 'PP',
  returnPayType: 'CT',
  labelType: 'NS',
};

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

interface LifecycleItem {
  shipmentId: string;
  shipmentLineId: string;
  fulfillmentOrderItemId: string;
  qty: number;
}

interface LifecycleWorld {
  warehouseId: string;
  sourceLocationId: string;
  reworkLocationId: string;
  profileId: string;
  skuId: string;
  barcode: string;
  salesOrderId: string;
  salesOrderLineId: string;
  fulfillmentOrderId: string;
  items: LifecycleItem[];
  outboxAggregateIds: string[];
}

interface StagedBatch {
  batchId: string;
  sessionId: string;
  workItemIds: string[];
}

describeIfDb('Outbound V2 lifecycle release scenarios', () => {
  jest.setTimeout(120_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  const actor = { id: randomUUID(), roles: ['master'] };

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
  });

  afterAll(async () => {
    await client.end();
  });

  function services(tx: DbTx) {
    const dbService = {
      db: tx,
      run: <T>(fn: (trx: DbTx) => Promise<T>, explicit?: DbTx): Promise<T> => fn(explicit ?? tx),
    } as unknown as DbService<typeof wmsSchema>;
    const workflow = new FulfillmentWorkflowGate(
      new ConfigService({ FULFILLMENT_WORKFLOW_MODE: 'v2', FULFILLMENT_V2_CUTOVER_AT: new Date().toISOString() }),
    );
    const commands = new FulfillmentCommandService(dbService);
    const invariant = new FulfillmentInvariantService();
    const audit = new AuditService(dbService);
    const controlled = new BatchControlledStockGuard();
    const inventoryOutbox = outboxPublisherFor(INVENTORY_STREAM, dbService);
    const sellable = new ProductSellableQuantityService(dbService as never, inventoryOutbox);
    const inventory = new InventoryCommandService(
      dbService,
      new StockEventStore(dbService, sellable, allocationSettlerFor(dbService, sellable), controlled),
      inventoryOutbox,
      new LocationService(dbService),
      controlled,
    );
    const reservations = new ShipmentReservationService(
      dbService,
      new UnifiedReservationService(dbService, sellable),
      new FulfillmentProgressService(),
      invariant,
    );
    const planning = new ShipmentPlanningService(
      dbService,
      commands,
      reservations,
      invariant,
      audit,
      workflow,
      assembleBoxWithdrawal(dbService),
      createCheckpointsForTesting(),
      allocationSettlerFor(dbService, sellable),
    );
    const serviceRefs: { recall?: ShipmentRecallService } = {};
    const moduleRef = {
      get: jest.fn((token: unknown) => {
        if (token === ShipmentRecallService) return serviceRefs.recall;
        if (token === ShipmentPlanningService) return planning;
        return { resumePending: jest.fn().mockResolvedValue(undefined) };
      }),
    };
    const sessions = new BatchInventorySessionService(dbService, audit);
    // 플랜3: dispatch(assertDispatchable/markUsed)·recall(getActiveWaybill/voidForRecall) 둘 다 실제
    // WaybillService 를 소비한다. registry/machine 은 이 경로들에서 실행되지 않지만(carrier HTTP 없음) 구조적
    // 의존이므로 empty registry + issue machine 으로 배선한다(waybill.manager.integration.spec.ts 패턴).
    const waybillRepo = new WaybillRepository(dbService);
    const waybillRegistry = new CarrierGatewayRegistry([]);
    const waybillManager = new WaybillManager(
      new WaybillReader(dbService),
      waybillRepo,
      new WaybillIssueMachine(waybillRepo, waybillRegistry, dbService),
      waybillRegistry,
      commands,
      HANJIN_TEST_CONFIG,
      dbService,
      allocationSettlerFor(dbService, sellable),
    );
    const waybills = new WaybillService(waybillManager);
    const recall = new ShipmentRecallService(
      dbService,
      commands,
      waybills,
      inventory,
      reservations,
      outboxPublisherFor(SHIPMENT_STREAM, dbService),
      outboxPublisherFor(FULFILLMENT_V2_STREAM, dbService),
      audit,
      workflow,
      createCheckpointsForTesting(),
      invariant,
      allocationSettlerFor(dbService, sellable),
    );
    serviceRefs.recall = recall;
    const dispatch = new ShipmentDispatchService(
      dbService,
      commands,
      inventory,
      sessions,
      reservations,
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
    const batches = new OutboundBatchOrchestrator(
      dbService,
      commands,
      invariant,
      waybills,
      audit,
      workflow,
      moduleRef as never,
      new BoxAllocationManager(sessions, new BatchControlledStockGuard()),
      assembleBoxWithdrawal(dbService),
      createCheckpointsForTesting(),
    );
    return { batches, dispatch, waybills, planning, recall, reservations };
  }

  async function seedWorld(tx: DbTx, quantity = 2, onHand = quantity): Promise<LifecycleWorld> {
    const suffix = randomUUID();
    const [warehouse] = await tx
      .insert(wmsTables.warehouses)
      // 배치 생성이 창고 능력을 검사하므로 이 world 의 창고도 discrete 를 지원해야 한다
      // (Task 2, seedWarehouseWithZone 과 동일한 이유 — 이 스펙은 창고를 직접 심어서 별도 처리 필요).
      .values({ name: `lifecycle-wh-${suffix}`, supportedPickingStrategies: ['discrete'] })
      .returning();
    const [sourceLocation] = await tx
      .insert(wmsTables.locations)
      .values({ warehouseId: warehouse.id, code: `LIFECYCLE-SOURCE-${suffix}`, locationType: 'zone' })
      .returning();
    const [reworkLocation] = await tx
      .insert(wmsTables.locations)
      .values({
        warehouseId: warehouse.id,
        code: `LIFECYCLE-REWORK-${suffix}`,
        locationType: 'zone',
        isSystem: true,
        systemRole: 'outbound_rework',
        isActive: true,
      })
      .returning();
    const [holder] = await tx
      .insert(wmsTables.holders)
      .values({ name: `lifecycle-holder-${suffix}` })
      .returning();
    const [profile] = await tx
      .insert(wmsTables.deliveryProfiles)
      .values({
        name: `lifecycle-profile-${suffix}`,
        sourceType: 'in_house',
        senderSnapshot: { name: 'Lifecycle sender', phone: '02-0000-0000' },
        originAddressSnapshot: { address: 'Origin' },
        returnAddressSnapshot: { address: 'Return' },
        carrierAccountRef: 'goodsflow-center',
        supportedFulfillmentModes: ['in_house'],
      })
      .returning();
    const [sku] = await tx
      .insert(wmsTables.skus)
      .values({
        name: 'Lifecycle SKU',
        code: `LIFECYCLE-${suffix}`,
        holderId: holder.id,
        deliveryProfileId: profile.id,
      })
      .returning();
    const barcode = `881${suffix.replaceAll('-', '').slice(0, 10)}`;
    await tx.insert(wmsTables.skuBarcodes).values({ skuId: sku.id, barcode, isPrimary: true });
    await tx.insert(wmsTables.stockLedgers).values({
      skuId: sku.id,
      warehouseId: warehouse.id,
      locationId: sourceLocation.id,
      stockState: 'ON_HAND',
      qty: onHand,
    });
    const recipient = {
      recipientName: 'Lifecycle recipient',
      phone: '010-1111-2222',
      postalCode: '01234',
      roadAddress: 'Seoul lifecycle road 1',
      detailAddress: '101',
    };
    const [salesOrder] = await tx
      .insert(wmsTables.salesOrders)
      .values({
        channelOrderId: `lifecycle-order-${suffix}`,
        salesChannel: 'medusa',
        status: 'confirmed',
        shippingAddress: recipient,
        orderDate: new Date(),
      })
      .returning();
    const [salesOrderLine] = await tx
      .insert(wmsTables.salesOrderLines)
      .values({
        salesOrderId: salesOrder.id,
        variantId: randomUUID(),
        productName: 'Lifecycle product',
        quantity,
        channelOrderItemId: `lifecycle-item-${suffix}`,
        channelProductId: `lifecycle-product-${suffix}`,
      })
      .returning();
    const [fulfillmentOrder] = await tx
      .insert(wmsTables.fulfillmentOrders)
      .values({
        salesOrderId: salesOrder.id,
        warehouseId: warehouse.id,
        fulfillmentMode: 'in_house',
        status: 'processing',
        totalQty: quantity,
        totalReservedQty: quantity,
      })
      .returning();
    const [fulfillmentOrderItem] = await tx
      .insert(wmsTables.fulfillmentOrderItems)
      .values({
        fulfillmentOrderId: fulfillmentOrder.id,
        salesOrderId: salesOrder.id,
        salesOrderLineId: salesOrderLine.id,
        skuId: sku.id,
        qty: quantity,
        reservedQty: quantity,
        status: 'processing',
      })
      .returning();
    const [shipment] = await tx
      .insert(wmsTables.shipments)
      .values({
        warehouseId: warehouse.id,
        status: 'draft',
        shippingProfileId: profile.id,
        recipientSnapshot: recipient,
      })
      .returning();
    const [line] = await tx
      .insert(wmsTables.shipmentLines)
      .values({
        shipmentId: shipment.id,
        fulfillmentOrderItemId: fulfillmentOrderItem.id,
        skuId: sku.id,
        qty: quantity,
        reservedQty: quantity,
      })
      .returning();
    await tx.insert(wmsTables.stockReservations).values({
      targetType: 'SHIPMENT_LINE',
      targetId: line.id,
      shipmentLineId: line.id,
      skuId: sku.id,
      warehouseId: warehouse.id,
      quantity,
      status: 'confirmed',
      requestedAt: new Date(),
    });
    return {
      warehouseId: warehouse.id,
      sourceLocationId: sourceLocation.id,
      reworkLocationId: reworkLocation.id,
      profileId: profile.id,
      skuId: sku.id,
      barcode,
      salesOrderId: salesOrder.id,
      salesOrderLineId: salesOrderLine.id,
      fulfillmentOrderId: fulfillmentOrder.id,
      items: [
        {
          shipmentId: shipment.id,
          shipmentLineId: line.id,
          fulfillmentOrderItemId: fulfillmentOrderItem.id,
          qty: quantity,
        },
      ],
      outboxAggregateIds: [shipment.id, fulfillmentOrder.id],
    };
  }

  async function checkpoint(
    tx: DbTx,
    world: LifecycleWorld,
    expected: {
      onHandQty: number;
      reservedQty: number;
      outboxCount: number;
      inventoryOutboxCount: number;
      dispatchAttemptCount: number;
      dispatchSourceCount: number;
      shipEventCount: number;
    } & ExpectedOutboxTopology,
  ): Promise<void> {
    const checkpointExpected = {
      onHandQty: expected.onHandQty,
      reservedQty: expected.reservedQty,
      availableQty: expected.onHandQty - expected.reservedQty,
      outboxCount: expected.outboxCount,
      inventoryOutboxCount: expected.inventoryOutboxCount,
      dispatchAttemptCount: expected.dispatchAttemptCount,
      dispatchSourceCount: expected.dispatchSourceCount,
      shipEventCount: expected.shipEventCount,
    };
    await assertOutboundV2Checkpoint(tx, {
      fulfillmentOrderIds: [world.fulfillmentOrderId],
      skuId: world.skuId,
      warehouseId: world.warehouseId,
      outboxAggregateIds: world.outboxAggregateIds,
      expected: checkpointExpected,
    });
    await expectExactOutboxTopology(tx, world, expected);
  }

  async function split(
    tx: DbTx,
    world: LifecycleWorld,
    sourceQty: number,
    targetQty: number,
    targetInitiallyReserved: boolean,
  ): Promise<[LifecycleItem, LifecycleItem]> {
    const source = world.items[0];
    const [line] = await tx
      .select()
      .from(wmsTables.shipmentLines)
      .where(eq(wmsTables.shipmentLines.id, source.shipmentLineId));
    const result = await services(tx).planning.split(
      source.shipmentId,
      {
        expectedManifestVersion: 1,
        reason: 'lifecycle release split',
        moves: [
          {
            shipmentLineId: line.id,
            expectedLineVersion: line.lineVersion,
            qty: targetQty,
          },
        ],
      },
      `lifecycle-split-${randomUUID()}`,
      actor,
      tx,
    );
    const items: LifecycleItem[] = [];
    for (const [shipmentId, qty] of [
      [result.source.shipmentId, sourceQty],
      [result.target.shipmentId, targetQty],
    ] as const) {
      const [splitLine] = await tx
        .select()
        .from(wmsTables.shipmentLines)
        .where(
          and(
            eq(wmsTables.shipmentLines.shipmentId, shipmentId),
            eq(wmsTables.shipmentLines.fulfillmentOrderItemId, source.fulfillmentOrderItemId),
          ),
        );
      items.push({
        shipmentId,
        shipmentLineId: splitLine.id,
        fulfillmentOrderItemId: source.fulfillmentOrderItemId,
        qty,
      });
      world.outboxAggregateIds.push(shipmentId);
    }
    world.items = items;
    if (targetInitiallyReserved) {
      await services(tx).reservations.reservePartial(items[1].shipmentLineId, targetQty, tx);
    }
    return [items[0], items[1]];
  }

  async function planAndIssue(tx: DbTx, world: LifecycleWorld, shipmentId: string): Promise<void> {
    const service = services(tx);
    const [shipment] = await tx.select().from(wmsTables.shipments).where(eq(wmsTables.shipments.id, shipmentId));
    await service.planning.plan(
      shipmentId,
      {
        shippingProfileId: world.profileId,
        expectedManifestVersion: shipment.manifestVersion,
        expectedReservationVersion: shipment.reservationVersion,
      },
      `lifecycle-plan-${randomUUID()}`,
      actor,
      tx,
    );
    const [planned] = await tx.select().from(wmsTables.shipments).where(eq(wmsTables.shipments.id, shipmentId));

    // 플랜3 컷오버: dispatch/batch 는 invoice 대신 WaybillService.assertDispatchable 를 소비한다 — shipment 와
    // manifestVersion/recipientHash 가 일치하는 registered waybill 이 있어야 통과한다. 재발송(14번 시나리오)은
    // 이 함수를 같은 shipment 에 두 번 호출하므로, 먼저 활성 waybill 을 voided 처리해 uq_waybills_shipment_active
    // 충돌 없이 최신 manifest 로 재시딩한다.
    await tx
      .update(wmsTables.waybills)
      .set({ status: 'voided', voidedAt: new Date() })
      .where(
        and(
          eq(wmsTables.waybills.shipmentId, shipmentId),
          notInArray(wmsTables.waybills.status, ['voided', 'failed', 'abandoned']),
        ),
      );
    await tx.insert(wmsTables.waybills).values({
      shipmentId,
      source: 'manual',
      carrier: 'HANJIN',
      status: 'registered',
      trackingNo: `lifecycle-tracking-${randomUUID()}`,
      manifestVersion: planned.manifestVersion,
      recipientHash: canonicalFulfillmentRequestHash(planned.recipientSnapshot),
    });
  }

  async function stageBatch(tx: DbTx, world: LifecycleWorld, shipmentIds: string[]): Promise<StagedBatch> {
    const service = services(tx);
    const created = await service.batches.createBatch(
      { warehouseId: world.warehouseId, pickingMethod: 'individual', name: 'Lifecycle release batch' },
      `lifecycle-batch-${randomUUID()}`,
      actor,
      tx,
    );
    const workItemIds: string[] = [];
    const workItemIdByShipment = new Map<string, string>();
    for (const shipmentId of shipmentIds) {
      const added = await service.batches.addShipment(
        created.batchId,
        shipmentId,
        `lifecycle-batch-add-${shipmentId}-${randomUUID()}`,
        actor,
        tx,
      );
      workItemIds.push(added.workItem.id);
      workItemIdByShipment.set(shipmentId, added.workItem.id);
      await tx
        .update(wmsTables.outboundBatchWorkItems)
        .set({
          status: 'packing',
          packerId: actor.id,
          packerClaimedAt: new Date(),
          leaseExpiresAt: new Date(Date.now() + 60_000),
          leaseVersion: 1,
        })
        .where(eq(wmsTables.outboundBatchWorkItems.id, added.workItem.id));
    }
    // 배치 시작(startBatchPicking)이 남기는 흔적: 배치 startedAt + 작업 항목별 배정.
    await tx
      .update(wmsTables.outboundBatches)
      .set({ startedAt: new Date() })
      .where(eq(wmsTables.outboundBatches.id, created.batchId));
    const lines = await tx
      .select()
      .from(wmsTables.shipmentLines)
      .where(inArray(wmsTables.shipmentLines.shipmentId, shipmentIds));
    const [sourceLedger] = await tx
      .select()
      .from(wmsTables.stockLedgers)
      .where(
        and(
          eq(wmsTables.stockLedgers.skuId, world.skuId),
          eq(wmsTables.stockLedgers.warehouseId, world.warehouseId),
          eq(wmsTables.stockLedgers.stockState, 'ON_HAND'),
          gt(wmsTables.stockLedgers.qty, 0),
        ),
      )
      .limit(1);
    await tx.insert(wmsTables.pickingSourceAllocations).values(
      lines.map((line) => ({
        workItemId: workItemIdByShipment.get(line.shipmentId)!,
        shipmentLineId: line.id,
        sourceLocationId: sourceLedger.locationId,
        qty: line.qty,
        sourceStockVersion: sourceLedger.version,
      })),
    );
    const totalQty = lines.reduce((total, line) => total + line.qty, 0);
    const [session] = await tx
      .insert(wmsTables.batchInventorySessions)
      .values({ batchId: created.batchId, status: 'active', handedInQty: totalQty })
      .returning();
    await tx.insert(wmsTables.batchInventorySessionEvents).values({
      sessionId: session.id,
      idempotencyKey: `start:${created.batchId}`,
      eventType: 'HAND_IN',
      skuId: world.skuId,
      quantity: totalQty,
      toCustodyType: 'AT_SOURCE',
      toSourceLocationId: sourceLedger.locationId,
      payload: { batchId: created.batchId, sequence: 0, requestHash: 'a'.repeat(64), actorId: actor.id },
    });
    for (const line of lines) {
      await tx
        .update(wmsTables.shipmentLines)
        .set({ inspectedQty: line.qty - 1 })
        .where(eq(wmsTables.shipmentLines.id, line.id));
      await tx.insert(wmsTables.batchInventorySessionBalances).values([
        {
          sessionId: session.id,
          skuId: world.skuId,
          sourceLocationId: sourceLedger.locationId,
          custodyType: 'PACKING',
          custodyRef: `work-item:${line.shipmentId}`,
          shipmentLineId: line.id,
          qty: 1,
        },
        ...(line.qty > 1
          ? [
              {
                sessionId: session.id,
                skuId: world.skuId,
                sourceLocationId: sourceLedger.locationId,
                custodyType: 'PACKED' as const,
                custodyRef: `work-item:${line.shipmentId}`,
                shipmentLineId: line.id,
                qty: line.qty - 1,
              },
            ]
          : []),
      ]);
    }
    return { batchId: created.batchId, sessionId: session.id, workItemIds };
  }

  async function lastScan(tx: DbTx, world: LifecycleWorld, shipmentId: string, idempotencyKey: string) {
    return services(tx).dispatch.inspectionScan(shipmentId, {
      barcode: world.barcode,
      quantity: 1,
      actor: { id: actor.id, roles: ['logistics_worker'] },
      idempotencyKey,
    });
  }

  async function recall(tx: DbTx, shipmentId: string, dispatchAttemptId: string) {
    const service = services(tx);
    const [shipment] = await tx.select().from(wmsTables.shipments).where(eq(wmsTables.shipments.id, shipmentId));
    // 플랜3: recall.report 는 동기다 — waybill used→voided + 재고 역전을 report tx 안에서 인라인 완료한다.
    // 구 async invoice-void→resume(invoiceOperationId 추적) 2단계는 사라졌다.
    const reported = await service.recall.report(
      shipmentId,
      dispatchAttemptId,
      {
        dispatchAttemptId,
        expectedManifestVersion: shipment.manifestVersion,
        physicalRecoveryConfirmed: true,
        reason: 'package_recovered',
      },
      `lifecycle-recall-${randomUUID()}`,
      actor,
    );
    expect(reported.operationStatus).toBe('completed');
    expect(reported.invoiceOperationId).toBeNull();
    return reported;
  }

  it('11. last inspection scan auto-dispatches and posts the ledger immediately', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 2, 2);
      await planAndIssue(tx, world, world.items[0].shipmentId);
      await stageBatch(tx, world, [world.items[0].shipmentId]);
      await checkpoint(tx, world, {
        onHandQty: 2,
        reservedQty: 2,
        outboxCount: 0,
        inventoryOutboxCount: 0,
        dispatchAttemptCount: 0,
        dispatchSourceCount: 0,
        shipEventCount: 0,
      });
      const result = await lastScan(tx, world, world.items[0].shipmentId, `lifecycle-case11-${randomUUID()}`);
      expect(result).toMatchObject({ status: 'shipped', attemptNo: 1 });
      await checkpoint(tx, world, {
        onHandQty: 0,
        reservedQty: 0,
        outboxCount: 3,
        inventoryOutboxCount: 1,
        dispatchAttemptCount: 1,
        dispatchSourceCount: 1,
        shipEventCount: 1,
        dispatchAttemptIds: [result.dispatchAttemptId!],
        fullyShippedFulfillmentOrderIds: [world.fulfillmentOrderId],
      });
      const [ledger] = await tx
        .select()
        .from(wmsTables.stockLedgers)
        .where(
          and(
            eq(wmsTables.stockLedgers.skuId, world.skuId),
            eq(wmsTables.stockLedgers.locationId, world.sourceLocationId),
          ),
        );
      expect(ledger.qty).toBe(0);
    });
  });

  it('12. staggered dispatch is exactly-once and V2 batch derived close never double-consumes', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 10, 10);
      await services(tx).reservations.releasePartial(world.items[0].shipmentLineId, 4, 'prepare backorder split', tx);
      const [first, second] = await split(tx, world, 6, 4, true);
      await planAndIssue(tx, world, first.shipmentId);
      await planAndIssue(tx, world, second.shipmentId);
      const staged = await stageBatch(tx, world, [first.shipmentId, second.shipmentId]);
      await checkpoint(tx, world, {
        onHandQty: 10,
        reservedQty: 10,
        outboxCount: 0,
        inventoryOutboxCount: 0,
        dispatchAttemptCount: 0,
        dispatchSourceCount: 0,
        shipEventCount: 0,
      });
      const firstKey = `lifecycle-staggered-first-${randomUUID()}`;
      const firstResult = await lastScan(tx, world, first.shipmentId, firstKey);
      await checkpoint(tx, world, {
        onHandQty: 4,
        reservedQty: 4,
        outboxCount: 2,
        inventoryOutboxCount: 1,
        dispatchAttemptCount: 1,
        dispatchSourceCount: 1,
        shipEventCount: 1,
        dispatchAttemptIds: [firstResult.dispatchAttemptId!],
      });
      expect(await lastScan(tx, world, first.shipmentId, firstKey)).toEqual(firstResult);
      await checkpoint(tx, world, {
        onHandQty: 4,
        reservedQty: 4,
        outboxCount: 2,
        inventoryOutboxCount: 1,
        dispatchAttemptCount: 1,
        dispatchSourceCount: 1,
        shipEventCount: 1,
        dispatchAttemptIds: [firstResult.dispatchAttemptId!],
      });
      const secondResult = await lastScan(tx, world, second.shipmentId, `lifecycle-staggered-second-${randomUUID()}`);
      await checkpoint(tx, world, {
        onHandQty: 0,
        reservedQty: 0,
        outboxCount: 5,
        inventoryOutboxCount: 2,
        dispatchAttemptCount: 2,
        dispatchSourceCount: 2,
        shipEventCount: 2,
        dispatchAttemptIds: [firstResult.dispatchAttemptId!, secondResult.dispatchAttemptId!],
        fullyShippedFulfillmentOrderIds: [world.fulfillmentOrderId],
      });
      const detail = await services(tx).batches.getBatch(staged.batchId, tx);
      expect(detail).toMatchObject({ status: 'completed', totalQty: 10 });
      expect(detail.workItems.every((workItem) => workItem.status === 'completed')).toBe(true);
      expect(detail.inventorySession).toBeNull();
      expect(
        await tx
          .select()
          .from(wmsTables.dispatchAttempts)
          .where(inArray(wmsTables.dispatchAttempts.shipmentId, [first.shipmentId, second.shipmentId])),
      ).toHaveLength(2);
      // Re-assert the whole conservation set *after* the derived close, with the
      // same golden values as before it. This scenario's name promises that batch
      // close never double-consumes, but without this checkpoint that promise
      // rested on knowing getBatch happens to be a pure read — an implementation
      // detail, not an asserted property. Anything the close path consumes,
      // re-settles or re-posts now moves one of these values.
      await checkpoint(tx, world, {
        onHandQty: 0,
        reservedQty: 0,
        outboxCount: 5,
        inventoryOutboxCount: 2,
        dispatchAttemptCount: 2,
        dispatchSourceCount: 2,
        shipEventCount: 2,
        dispatchAttemptIds: [firstResult.dispatchAttemptId!, secondResult.dispatchAttemptId!],
        fullyShippedFulfillmentOrderIds: [world.fulfillmentOrderId],
      });
    });
  });

  it('13. recall reverses to rework, restores reservation and reopens FO demand', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 3, 3);
      const item = world.items[0];
      await planAndIssue(tx, world, item.shipmentId);
      await stageBatch(tx, world, [item.shipmentId]);
      const dispatched = await lastScan(tx, world, item.shipmentId, `lifecycle-case13-dispatch-${randomUUID()}`);
      await checkpoint(tx, world, {
        onHandQty: 0,
        reservedQty: 0,
        outboxCount: 3,
        inventoryOutboxCount: 1,
        dispatchAttemptCount: 1,
        dispatchSourceCount: 1,
        shipEventCount: 1,
        dispatchAttemptIds: [dispatched.dispatchAttemptId!],
        fullyShippedFulfillmentOrderIds: [world.fulfillmentOrderId],
      });
      const recalled = await recall(tx, item.shipmentId, dispatched.dispatchAttemptId!);
      await checkpoint(tx, world, {
        onHandQty: 3,
        reservedQty: 3,
        outboxCount: 5,
        inventoryOutboxCount: 1,
        dispatchAttemptCount: 1,
        dispatchSourceCount: 1,
        shipEventCount: 1,
        dispatchAttemptIds: [dispatched.dispatchAttemptId!],
        fullyShippedFulfillmentOrderIds: [world.fulfillmentOrderId],
        recalls: [
          {
            shipmentId: item.shipmentId,
            operationId: recalled.operationId,
            fulfillmentOrderIds: [world.fulfillmentOrderId],
          },
        ],
      });
      const [shipment] = await tx.select().from(wmsTables.shipments).where(eq(wmsTables.shipments.id, item.shipmentId));
      const [attempt] = await tx
        .select()
        .from(wmsTables.dispatchAttempts)
        .where(eq(wmsTables.dispatchAttempts.id, dispatched.dispatchAttemptId!));
      const [fulfillmentOrder] = await tx
        .select()
        .from(wmsTables.fulfillmentOrders)
        .where(eq(wmsTables.fulfillmentOrders.id, world.fulfillmentOrderId));
      const [rework] = await tx
        .select()
        .from(wmsTables.stockLedgers)
        .where(
          and(
            eq(wmsTables.stockLedgers.skuId, world.skuId),
            eq(wmsTables.stockLedgers.locationId, world.reworkLocationId),
          ),
        );
      expect(shipment).toMatchObject({ status: 'draft', recoveryCode: null, shippedAt: null });
      expect(attempt).toMatchObject({ status: 'recalled', recoveryCode: null });
      expect(attempt.reversalJournalId).not.toBeNull();
      expect(fulfillmentOrder).toMatchObject({ status: 'ready', shippedAt: null, totalReservedQty: 3 });
      expect(rework.qty).toBe(3);
    });
  });

  it('14. recalled shipment redispatches with a new waybill and immutable attempt 1', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 3, 3);
      const item = world.items[0];

      // Attempt 1 is produced by driving scenario 13's chain for real. Planting a
      // recalled attempt by hand leaves 13→14 unexercised: a recall that returned
      // state redispatch cannot consume would still pass.
      await planAndIssue(tx, world, item.shipmentId);
      await stageBatch(tx, world, [item.shipmentId]);
      const first = await lastScan(tx, world, item.shipmentId, `lifecycle-case14-first-${randomUUID()}`);
      const recalled = await recall(tx, item.shipmentId, first.dispatchAttemptId!);

      const [attemptOneBefore] = await tx
        .select()
        .from(wmsTables.dispatchAttempts)
        .where(eq(wmsTables.dispatchAttempts.id, first.dispatchAttemptId!));
      const sourcesBefore = await tx
        .select()
        .from(wmsTables.dispatchAttemptSources)
        .where(eq(wmsTables.dispatchAttemptSources.dispatchAttemptId, first.dispatchAttemptId!));
      const recallEvidence = [
        {
          shipmentId: item.shipmentId,
          operationId: recalled.operationId,
          fulfillmentOrderIds: [world.fulfillmentOrderId],
        },
      ];
      await checkpoint(tx, world, {
        onHandQty: 3,
        reservedQty: 3,
        outboxCount: 5,
        inventoryOutboxCount: 1,
        dispatchAttemptCount: 1,
        dispatchSourceCount: 1,
        shipEventCount: 1,
        dispatchAttemptIds: [first.dispatchAttemptId!],
        fullyShippedFulfillmentOrderIds: [world.fulfillmentOrderId],
        recalls: recallEvidence,
      });

      await planAndIssue(tx, world, item.shipmentId);
      await stageBatch(tx, world, [item.shipmentId]);
      const second = await lastScan(tx, world, item.shipmentId, `lifecycle-case14-second-${randomUUID()}`);
      expect(second.attemptNo).toBe(2);
      await checkpoint(tx, world, {
        onHandQty: 0,
        reservedQty: 0,
        // 7, not 8. The v1 full-completion projection is keyed `${foId}:fully-shipped`
        // and was already enqueued by attempt 1, so redispatch adds only
        // ShipmentShipped + FulfillmentProgressed. expectExactOutboxTopology pins
        // this: one v1 row for two attempts.
        outboxCount: 7,
        inventoryOutboxCount: 2,
        dispatchAttemptCount: 2,
        dispatchSourceCount: 2,
        shipEventCount: 2,
        dispatchAttemptIds: [first.dispatchAttemptId!, second.dispatchAttemptId!],
        fullyShippedFulfillmentOrderIds: [world.fulfillmentOrderId],
        recalls: recallEvidence,
      });

      const attempts = await tx
        .select()
        .from(wmsTables.dispatchAttempts)
        .where(eq(wmsTables.dispatchAttempts.shipmentId, item.shipmentId))
        .orderBy(wmsTables.dispatchAttempts.attemptNo);
      expect(attempts).toHaveLength(2);
      expect(attempts[0]).toEqual(attemptOneBefore);
      expect(attempts[0].status).toBe('recalled');
      expect(attempts[1]).toMatchObject({ attemptNo: 2, status: 'dispatched' });
      expect(
        await tx
          .select()
          .from(wmsTables.dispatchAttemptSources)
          .where(eq(wmsTables.dispatchAttemptSources.dispatchAttemptId, first.dispatchAttemptId!)),
      ).toEqual(sourcesBefore);
      // A recallable attempt carries no tracking, so there is no tracking history to
      // preserve here: recordProviderEvent only accepts in_transit/delivered and
      // recall rejects both (shipment-recall.service.ts:201). This asserts redispatch
      // does not invent one on the old attempt.
      expect(
        await tx
          .select()
          .from(wmsTables.shipmentTracking)
          .where(eq(wmsTables.shipmentTracking.dispatchAttemptId, first.dispatchAttemptId!)),
      ).toEqual([]);
      // 플랜3: 발송 증거는 invoice_id 가 아니라 waybill_id 다. attempt1 의 waybill 은 recall 로 voided 되고
      // attempt2 는 재발급된 별개의 registered→used waybill 을 참조한다.
      expect(attempts[1].waybillId).not.toBe(attempts[0].waybillId);
    });
  });

  it('15. partial shipped plus canceled remainder completes the FO', async () => {
    await inRollbackTx(db, async (tx) => {
      // 재고 6 — 나머지 4 는 받을 재고가 없는 이월분이다. (옛 스펙은 재고 10 에서 예약 4 를 풀어 이월분을 만들었으나,
      // 분할이 배정을 맞추면 남은 재고 4 를 새 상자가 곧바로 받는다 — 재고가 없어야 이월분이다)
      const world = await seedWorld(tx, 10, 6);
      const [first, second] = await split(tx, world, 6, 4, false);
      await planAndIssue(tx, world, first.shipmentId);
      await stageBatch(tx, world, [first.shipmentId]);
      const dispatched = await lastScan(tx, world, first.shipmentId, `lifecycle-case15-dispatch-${randomUUID()}`);
      await checkpoint(tx, world, {
        onHandQty: 0,
        reservedQty: 0,
        outboxCount: 2,
        inventoryOutboxCount: 1,
        dispatchAttemptCount: 1,
        dispatchSourceCount: 1,
        shipEventCount: 1,
        dispatchAttemptIds: [dispatched.dispatchAttemptId!],
      });
      const [remainingShipment] = await tx
        .select()
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, second.shipmentId));
      const [remainingLine] = await tx
        .select()
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.id, second.shipmentLineId));
      const canceled = await services(tx).planning.cancelOutstanding(
        second.shipmentId,
        {
          expectedManifestVersion: remainingShipment.manifestVersion,
          reason: 'customer canceled backordered remainder',
          lines: [
            {
              shipmentLineId: remainingLine.id,
              expectedLineVersion: remainingLine.lineVersion,
              qty: remainingLine.qty,
            },
          ],
        },
        `lifecycle-case15-cancel-${randomUUID()}`,
        actor,
        null,
        tx,
      );
      expect(canceled.operationStatus).toBe('completed');
      await checkpoint(tx, world, {
        onHandQty: 0,
        reservedQty: 0,
        outboxCount: 2,
        inventoryOutboxCount: 1,
        dispatchAttemptCount: 1,
        dispatchSourceCount: 1,
        shipEventCount: 1,
        dispatchAttemptIds: [dispatched.dispatchAttemptId!],
      });
      const [fulfillmentItem] = await tx
        .select()
        .from(wmsTables.fulfillmentOrderItems)
        .where(eq(wmsTables.fulfillmentOrderItems.id, first.fulfillmentOrderItemId));
      const [fulfillmentOrder] = await tx
        .select()
        .from(wmsTables.fulfillmentOrders)
        .where(eq(wmsTables.fulfillmentOrders.id, world.fulfillmentOrderId));
      expect(fulfillmentItem).toMatchObject({ qty: 10, shippedQty: 6, canceledQty: 4, status: 'completed' });
      expect(fulfillmentOrder.status).toBe('completed');
    });
  });
});
