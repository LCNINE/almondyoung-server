import { createCheckpointsForTesting } from '@app/authorization';
import { randomUUID } from 'crypto';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, inArray, sql } from 'drizzle-orm';
import * as postgres from 'postgres';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import {
  makeDb,
  makeDbService,
  seedHolder,
  seedMatching,
  seedSalesOrder,
  seedSku,
  seedWarehouseWithZone,
  wireLogistics,
  Wired,
} from './__support__';
import { canonicalFulfillmentRequestHash, FulfillmentCommandService } from './fulfillment-command.service';
import { FulfillmentInvariantService } from './fulfillment-invariant.service';
import { FulfillmentWorkflowGate } from './fulfillment-workflow-gate.service';
import { OutboundBatchOrchestrator } from './outbound-batch-orchestrator.service';
import { ShipmentPlanningService } from './shipment-planning.service';
import { CarrierGatewayRegistry } from '../waybill/carrier/carrier-gateway.registry';
import type { HanjinConfig } from '../waybill/carrier/hanjin/hanjin.config';
import { WaybillIssueMachine } from '../waybill/waybill-issue.machine';
import { WaybillManager } from '../waybill/waybill.manager';
import { WaybillReader } from '../waybill/waybill.reader';
import { WaybillRepository } from '../waybill/waybill.repository';
import { WaybillService } from '../waybill/waybill.service';
import { BatchControlledStockGuard } from '../../inventory/core/services/batch-controlled-stock.guard';
import { BatchInventorySessionService } from './batch-inventory-session.service';
import { BoxAllocationManager } from './box-allocation.manager';
import { assembleBoxWithdrawal } from './__support__/box-withdrawal-wiring';
import { seedHandedOverOrder } from './__support__/sellmate-handed-over-fixtures';
import { wireAllocationTier } from '../allocation-tier/__support__/allocation-tier-wiring';
import { AllocationExclusionManager } from '../stock-hold/allocation-exclusion.manager';
import { addOrder, seedWorld } from '../stock-allocation/__support__/allocation-world';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;
const RECIPIENT = {
  recipientName: 'Outbound Batch Integration',
  phone: '010-1111-2222',
  postalCode: '01234',
  roadAddress: 'Seoul integration road 1',
  detailAddress: '101',
};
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

type Database = PostgresJsDatabase<typeof wmsSchema>;
type WarehouseFixture = { warehouseId: string; locationId: string };

describeIfDb('OutboundBatchOrchestrator (DB integration)', () => {
  jest.setTimeout(120_000);

  let client: postgres.Sql;
  let db: Database;
  let concurrentClient: postgres.Sql;
  let concurrentDb: Database;
  let wired: Wired;
  let concurrentWired: Wired;
  let services: ReturnType<typeof makeServices>;
  let concurrentServices: ReturnType<typeof makeServices>;

  const master = { id: randomUUID(), roles: ['master'] };

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
    ({ sql: concurrentClient, db: concurrentDb } = makeDb(DATABASE_URL as string));
    wired = wireLogistics(makeDbService(db), 'v2');
    concurrentWired = wireLogistics(makeDbService(concurrentDb), 'v2');
    services = makeServices(db, wired);
    concurrentServices = makeServices(concurrentDb, concurrentWired);
  });

  afterAll(async () => {
    await Promise.all([client.end(), concurrentClient.end()]);
  });

  function makeServices(database: Database, logistics: Wired, auditOverride?: AuditService) {
    const dbService = makeDbService(database);
    const commands = new FulfillmentCommandService(dbService);
    const invariant = new FulfillmentInvariantService();
    const audit = auditOverride ?? new AuditService(dbService);
    const workflowGate = new FulfillmentWorkflowGate(
      new ConfigService({ FULFILLMENT_WORKFLOW_MODE: 'v2', FULFILLMENT_V2_CUTOVER_AT: new Date().toISOString() }),
    );
    const planning = new ShipmentPlanningService(
      dbService,
      commands,
      logistics.shipmentReservations,
      invariant,
      audit,
      workflowGate,
      assembleBoxWithdrawal(dbService),
      createCheckpointsForTesting(),
      logistics.allocationSettler,
    );
    const moduleRef = {
      get: jest.fn((token: unknown) => {
        if (token === ShipmentPlanningService) return planning;
        return { resumePending: jest.fn().mockResolvedValue(undefined) };
      }),
    };
    // WaybillService(assertDispatchable, 읽기 전용)만 소비 — carrier registry/issue machine 은 구조적 의존일 뿐
    // 이 테스트 경로에서 호출되지 않는다(empty registry 로 충분, waybill.manager.integration.spec.ts 패턴 미러).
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
      logistics.allocationSettler,
    );
    const waybills = new WaybillService(waybillManager);
    const batches = new OutboundBatchOrchestrator(
      dbService,
      commands,
      invariant,
      waybills,
      audit,
      workflowGate,
      moduleRef as never,
      new BoxAllocationManager(new BatchInventorySessionService(dbService, audit), new BatchControlledStockGuard()),
      assembleBoxWithdrawal(dbService),
      createCheckpointsForTesting(),
    );
    return { batches, planning, waybills, commands, invariant, audit, moduleRef };
  }

  async function eligibleFixture(tx: DbTx, options: { quantity?: number; warehouse?: WarehouseFixture } = {}) {
    const quantity = options.quantity ?? 2;
    const warehouse = options.warehouse ?? (await seedWarehouseWithZone(tx));
    const { holderId } = await seedHolder(tx);
    const { skuId } = await seedSku(tx, holderId);
    const [profile] = await tx
      .insert(wmsTables.deliveryProfiles)
      .values({
        name: `batch-profile-${randomUUID()}`,
        sourceType: 'in_house',
        senderSnapshot: { name: 'Batch Sender', phone: '02-0000-0000' },
        originAddressSnapshot: { address: 'Origin' },
        returnAddressSnapshot: { address: 'Return' },
        carrierAccountRef: 'goodsflow-center',
        supportedFulfillmentModes: ['in_house'],
      })
      .returning();
    await tx.update(wmsTables.skus).set({ deliveryProfileId: profile.id }).where(eq(wmsTables.skus.id, skuId));
    await tx.insert(wmsTables.stockLedgers).values({
      skuId,
      warehouseId: warehouse.warehouseId,
      locationId: warehouse.locationId,
      stockState: 'ON_HAND',
      qty: quantity,
    });

    const variantId = randomUUID();
    const { salesOrderId, lineIds } = await seedSalesOrder(tx, { lines: [{ variantId, quantity }] });
    await tx
      .update(wmsTables.salesOrders)
      .set({ shippingAddress: RECIPIENT })
      .where(eq(wmsTables.salesOrders.id, salesOrderId));
    await tx
      .update(wmsTables.salesOrderLines)
      .set({ channelOrderItemId: `item-${randomUUID()}`, channelProductId: `product-${randomUUID()}` })
      .where(eq(wmsTables.salesOrderLines.id, lineIds[0]));
    await seedMatching(tx, { variantId, skuId });
    await wired.fulfillments.create({ salesOrderId, warehouseId: warehouse.warehouseId }, tx);

    const [fulfillmentOrder] = await tx
      .select()
      .from(wmsTables.fulfillmentOrders)
      .where(eq(wmsTables.fulfillmentOrders.salesOrderId, salesOrderId));
    const [line] = await tx
      .select({ line: wmsTables.shipmentLines, item: wmsTables.fulfillmentOrderItems })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .where(eq(wmsTables.fulfillmentOrderItems.fulfillmentOrderId, fulfillmentOrder.id));
    const [shipmentBeforePlan] = await tx
      .select()
      .from(wmsTables.shipments)
      .where(eq(wmsTables.shipments.id, line.line.shipmentId));

    await services.planning.plan(
      shipmentBeforePlan.id,
      {
        shippingProfileId: profile.id,
        expectedManifestVersion: shipmentBeforePlan.manifestVersion,
        expectedReservationVersion: shipmentBeforePlan.reservationVersion,
      },
      `batch-plan-${randomUUID()}`,
      master,
      tx,
    );
    const [shipment] = await tx
      .select()
      .from(wmsTables.shipments)
      .where(eq(wmsTables.shipments.id, shipmentBeforePlan.id));
    const [waybill] = await tx
      .insert(wmsTables.waybills)
      .values({
        shipmentId: shipment.id,
        source: 'manual',
        carrier: 'HANJIN',
        status: 'registered',
        trackingNo: `batch-tracking-${randomUUID()}`,
        manifestVersion: shipment.manifestVersion,
        recipientHash: canonicalFulfillmentRequestHash(shipment.recipientSnapshot),
      })
      .returning();
    const reservations = await tx
      .select()
      .from(wmsTables.stockReservations)
      .where(eq(wmsTables.stockReservations.shipmentLineId, line.line.id));

    expect(shipment).toMatchObject({ status: 'planned', shippingProfileId: profile.id });
    expect(reservations).toEqual([
      expect.objectContaining({ status: 'confirmed', quantity, shipmentLineId: line.line.id }),
    ]);
    return {
      ...warehouse,
      skuId,
      profile,
      salesOrderId,
      salesOrderLineId: lineIds[0],
      fulfillmentOrder,
      item: line.item,
      line: line.line,
      shipment,
      waybill,
      reservations,
    };
  }

  async function committedFixture(options: { quantity?: number; warehouse?: WarehouseFixture } = {}) {
    return db.transaction((tx) => eligibleFixture(tx as unknown as DbTx, options));
  }

  async function createBatch(warehouseId: string, orchestrator = services.batches, actor = master) {
    return orchestrator.createBatch(
      { warehouseId, pickingMethod: 'individual', name: `Integration batch ${randomUUID()}` },
      `batch-create-${randomUUID()}`,
      actor,
    );
  }

  it('#1542 실제 배치 추가와 제외 명령은 같은 연결 묶음 잠금에서 직렬화된다', async () => {
    const fixture = await committedFixture();
    const batch = await createBatch(fixture.warehouseId);
    const dbService = makeDbService(concurrentDb);
    const tiers = wireAllocationTier(dbService, concurrentWired.allocationSettler, concurrentWired.workflowGate);
    const exclusion = new AllocationExclusionManager(
      new FulfillmentCommandService(dbService),
      tiers.manager,
      tiers.reader,
      new AuditService(dbService),
      concurrentWired.workflowGate,
    );
    const blocker = postgres(DATABASE_URL as string, { max: 1 });
    const observer = postgres(DATABASE_URL as string, { max: 1 });
    let release!: () => void;
    let locked!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const holding = blocker.begin(async (tx) => {
      const query = tx as unknown as postgres.Sql;
      await query`SELECT id FROM fulfillment_order_items WHERE id = ${fixture.item.id} FOR UPDATE`;
      locked();
      await released;
    });
    let raced: Promise<PromiseSettledResult<unknown>[]> | undefined;

    try {
      await ready;
      raced = Promise.allSettled([
        services.batches.addShipment(batch.batchId, fixture.shipment.id, `batch-${randomUUID()}`, master),
        exclusion.exclude(fixture.shipment.id, { reason: '격리 테스트' }, `exclude-${randomUUID()}`, master),
      ]);
      let waiters = 0;
      for (let attempt = 0; attempt < 80; attempt += 1) {
        const [row] = await observer`
          SELECT count(*)::int AS n FROM pg_stat_activity
           WHERE datname = current_database()
             AND pid <> pg_backend_pid()
             AND wait_event_type = 'Lock'
             AND query LIKE '%fulfillment_order_items%'
        `;
        waiters = row.n;
        if (waiters >= 2) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(waiters).toBeGreaterThanOrEqual(2);
      release();
      await holding;
      const [added, excluded] = await raced;
      expect(added.status).toBe('fulfilled');
      expect(excluded.status).toBe('rejected');
      if (excluded.status === 'rejected') {
        expect(excluded.reason).toMatchObject({ response: { reason: 'IN_PROGRESS' } });
      }
      const [item] = await db
        .select({ tier: wmsTables.fulfillmentOrderItems.allocationTier })
        .from(wmsTables.fulfillmentOrderItems)
        .where(eq(wmsTables.fulfillmentOrderItems.id, fixture.item.id));
      expect(item.tier).toBe('normal');
    } finally {
      release();
      await holding.catch(() => undefined);
      await raced?.catch(() => undefined);
      await Promise.all([blocker.end(), observer.end()]);
    }
  });

  it('#1542 제외가 먼저 끝나면 실제 배치 추가는 제외 상태로 거절되고 작업 항목을 만들지 않는다', async () => {
    const { world, box, itemId } = await db.transaction(async (tx) => {
      const world = await seedWorld(tx as DbTx, 1);
      const box = await addOrder(tx as DbTx, wired, world, {
        qty: 1,
        discoveredAt: '2026-01-01T00:00:00Z',
      });
      const [item] = await tx
        .select({ id: wmsTables.shipmentLines.fulfillmentOrderItemId })
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.id, box.lineId));
      return { world, box, itemId: item.id };
    });
    const batch = await createBatch(world.warehouseId);
    const dbService = makeDbService(concurrentDb);
    const tiers = wireAllocationTier(dbService, concurrentWired.allocationSettler, concurrentWired.workflowGate);
    const exclusion = new AllocationExclusionManager(
      new FulfillmentCommandService(dbService),
      tiers.manager,
      tiers.reader,
      new AuditService(dbService),
      concurrentWired.workflowGate,
    );
    const blocker = postgres(DATABASE_URL as string, { max: 1 });
    const observer = postgres(DATABASE_URL as string, { max: 1 });
    let release!: () => void;
    let locked!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const holding = blocker.begin(async (tx) => {
      const query = tx as unknown as postgres.Sql;
      await query`SELECT id FROM fulfillment_order_items WHERE id = ${itemId} FOR UPDATE`;
      locked();
      await released;
    });
    const waitFor = async (expected: number) => {
      for (let attempt = 0; attempt < 80; attempt += 1) {
        const [row] = await observer`
          SELECT count(*)::int AS n FROM pg_stat_activity
           WHERE datname = current_database()
             AND pid <> pg_backend_pid()
             AND wait_event_type = 'Lock'
             AND query LIKE '%fulfillment_order_items%'
        `;
        if (row.n >= expected) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`기다리는 명령 ${expected}개를 확인하지 못함`);
    };
    let excludedResult: Promise<PromiseSettledResult<unknown>> | undefined;
    let addedResult: Promise<PromiseSettledResult<unknown>> | undefined;

    try {
      await ready;
      const excluding = exclusion.exclude(box.shipmentId, { reason: '격리 테스트' }, `exclude-${randomUUID()}`, master);
      excludedResult = excluding.then(
        (value): PromiseFulfilledResult<unknown> => ({ status: 'fulfilled', value }),
        (reason: unknown): PromiseRejectedResult => ({ status: 'rejected', reason }),
      );
      await waitFor(1);
      const adding = services.batches.addShipment(batch.batchId, box.shipmentId, `batch-${randomUUID()}`, master);
      addedResult = adding.then(
        (value): PromiseFulfilledResult<unknown> => ({ status: 'fulfilled', value }),
        (reason: unknown): PromiseRejectedResult => ({ status: 'rejected', reason }),
      );
      await waitFor(2);
      release();
      const [excluded, added] = await Promise.all([excludedResult!, addedResult!]);
      expect(excluded.status).toBe('fulfilled');
      expect(added.status).toBe('rejected');
      if (added.status === 'rejected') expect(conflictCode(added.reason)).toBe('SHIPMENT_STOCK_HOLD');

      const [item] = await db
        .select({
          tier: wmsTables.fulfillmentOrderItems.allocationTier,
          previousTier: wmsTables.fulfillmentOrderItems.allocationExcludePreviousTier,
        })
        .from(wmsTables.fulfillmentOrderItems)
        .where(eq(wmsTables.fulfillmentOrderItems.id, itemId));
      expect(item).toEqual({ tier: 'hold', previousTier: 'normal' });
      const work = await db
        .select({ id: wmsTables.outboundBatchWorkItems.id })
        .from(wmsTables.outboundBatchWorkItems)
        .where(eq(wmsTables.outboundBatchWorkItems.shipmentId, box.shipmentId));
      expect(work).toHaveLength(0);
    } finally {
      release();
      await holding.catch(() => undefined);
      await Promise.all([excludedResult?.catch(() => undefined), addedResult?.catch(() => undefined)]);
      await Promise.all([blocker.end(), observer.end()]);
    }
  });

  function conflictCode(error: unknown): string | undefined {
    if (!(error instanceof ConflictException)) return undefined;
    const response = error.getResponse();
    return typeof response === 'object' && response !== null ? (response as { code?: string }).code : undefined;
  }

  it('creates, adds, and replays a batch using real reservation, profile, recipient, and waybill eligibility', async () => {
    const fixture = await committedFixture({ quantity: 3 });
    const createKey = `batch-create-replay-${randomUUID()}`;
    const createRequest = {
      warehouseId: fixture.warehouseId,
      pickingMethod: 'individual' as const,
      name: `Replay batch ${randomUUID()}`,
    };
    const created = await services.batches.createBatch(createRequest, createKey, master);
    const createReplay = await services.batches.createBatch(createRequest, createKey, master);
    expect(createReplay).toEqual(created);
    await expect(
      services.batches.createBatch({ ...createRequest, name: 'changed request' }, createKey, master),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'FULFILLMENT_IDEMPOTENCY_MISMATCH' }) });

    const eligible = await services.batches.getEligibleShipments(created.batchId);
    expect(eligible).toContainEqual(
      expect.objectContaining({
        shipmentId: fixture.shipment.id,
        shippingProfileId: fixture.profile.id,
        waybillId: fixture.waybill.id,
        totalQty: 3,
        // 자사몰 번호가 없는 주문은 판매처 주문번호를 보인다
        displayOrderNo: expect.stringMatching(/^IT-CH-/),
      }),
    );

    const addKey = `batch-add-replay-${randomUUID()}`;
    const added = await services.batches.addShipment(created.batchId, fixture.shipment.id, addKey, master);
    const replay = await services.batches.addShipment(created.batchId, fixture.shipment.id, addKey, master);
    expect(replay.operationId).toBe(added.operationId);
    expect(replay.workItem.id).toBe(added.workItem.id);
    expect(added.workItem).toMatchObject({ status: 'queued', leaseVersion: 0 });
    await expect(services.batches.addShipment(created.batchId, randomUUID(), addKey, master)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'FULFILLMENT_IDEMPOTENCY_MISMATCH' }),
    });

    const detail = await services.batches.getBatch(created.batchId);
    expect(detail).toMatchObject({ status: 'created', totalItems: 1, totalQty: 3 });
    expect(detail.workItems[0].displayOrderNo).toMatch(/^IT-CH-/);
    const [storedBatch] = await db
      .select({ status: wmsTables.outboundBatches.status })
      .from(wmsTables.outboundBatches)
      .where(eq(wmsTables.outboundBatches.id, created.batchId));
    expect(storedBatch).toEqual({ status: 'created' });
    // Task 25 contract: FO↔batch 링크 테이블(fulfillment_order_batches)과 fulfillmentOrders.batchId,
    // outbound_batches.totalItems/totalQty 컬럼은 제거됨 — batch 단위는 FO 가 아니라 shipment(work item)다.

    await services.batches.claimPicker(
      added.workItem.id,
      { expectedLeaseVersion: 0 },
      `compatibility-claim-${randomUUID()}`,
      { id: randomUUID(), roles: ['warehouse_worker'] },
    );
    const [storedAfterClaim] = await db
      .select({ status: wmsTables.outboundBatches.status })
      .from(wmsTables.outboundBatches)
      .where(eq(wmsTables.outboundBatches.id, created.batchId));
    expect(storedAfterClaim).toEqual({ status: 'created' });
  });

  it('rejects a batch whose picking method is not supported by the warehouse', async () => {
    const warehouse = await db.transaction((tx) => seedWarehouseWithZone(tx as unknown as DbTx));

    await expect(
      services.batches.createBatch(
        { warehouseId: warehouse.warehouseId, pickingMethod: 'total_picking', name: 'unsupported' },
        `batch-create-${randomUUID()}`,
        master,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ error: 'OUTBOUND_BATCH_METHOD_NOT_SUPPORTED' }),
    });
  });

  it('numbers batches by the KST creation day and a running number, even when created together', async () => {
    const warehouse = await db.transaction((tx) => seedWarehouseWithZone(tx as unknown as DbTx));
    const create = () =>
      services.batches.createBatch(
        { warehouseId: warehouse.warehouseId, pickingMethod: 'individual' },
        `batch-create-${randomUUID()}`,
        master,
      );
    const created = await Promise.all([create(), create()]);
    const rows = await db
      .select({ batchNumber: wmsTables.outboundBatches.batchNumber, name: wmsTables.outboundBatches.name })
      .from(wmsTables.outboundBatches)
      .where(
        inArray(
          wmsTables.outboundBatches.id,
          created.map((entry) => entry.batchId),
        ),
      );
    const day = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10).replace(/-/g, '');
    const sequences = rows.map((row) => {
      const match = new RegExp(`^OB-${day}-(\\d{3,})$`).exec(row.batchNumber);
      expect(match).not.toBeNull();
      expect(row.name).toBe(row.batchNumber);

      return Number(match?.[1]);
    });

    expect(Math.abs(sequences[0] - sequences[1])).toBe(1);
  });

  it('creates a multi_order batch once the warehouse supports pick_to_tote', async () => {
    const warehouse = await db.transaction((tx) => seedWarehouseWithZone(tx as unknown as DbTx));
    await db
      .update(wmsTables.warehouses)
      .set({ supportedPickingStrategies: ['pick_to_tote'] })
      .where(eq(wmsTables.warehouses.id, warehouse.warehouseId));

    const created = await services.batches.createBatch(
      { warehouseId: warehouse.warehouseId, pickingMethod: 'multi_order', cartCapacity: 24, name: 'tote batch' },
      `batch-create-${randomUUID()}`,
      master,
    );
    expect(created.batchId).toBeDefined();
  });

  async function multiOrderBatch(cartCapacity: number) {
    const warehouse = await db.transaction((tx) => seedWarehouseWithZone(tx as unknown as DbTx));
    await db
      .update(wmsTables.warehouses)
      .set({ supportedPickingStrategies: ['pick_to_tote'] })
      .where(eq(wmsTables.warehouses.id, warehouse.warehouseId));
    const batch = await services.batches.createBatch(
      {
        warehouseId: warehouse.warehouseId,
        pickingMethod: 'multi_order',
        cartCapacity,
        name: `Tote batch ${randomUUID()}`,
      },
      `batch-create-${randomUUID()}`,
      master,
    );
    return { warehouse, batchId: batch.batchId };
  }

  it('refuses to add a shipment beyond the cart basket capacity', async () => {
    const { warehouse, batchId } = await multiOrderBatch(1);
    const first = await committedFixture({ warehouse });
    const second = await committedFixture({ warehouse });

    await services.batches.addShipment(batchId, first.shipment.id, `cap-add-${randomUUID()}`, master);

    await expect(
      services.batches.addShipment(batchId, second.shipment.id, `cap-over-${randomUUID()}`, master),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ error: 'OUTBOUND_BATCH_CART_CAPACITY_EXCEEDED' }),
    });
  });

  it('frees a basket slot when a shipment is excluded', async () => {
    const { warehouse, batchId } = await multiOrderBatch(1);
    const first = await committedFixture({ warehouse });
    const second = await committedFixture({ warehouse });

    await services.batches.addShipment(batchId, first.shipment.id, `slot-add-${randomUUID()}`, master);
    await services.batches.excludeShipment(
      batchId,
      first.shipment.id,
      { reason: 'capacity test' },
      `slot-exclude-${randomUUID()}`,
      master,
    );

    await expect(
      services.batches.addShipment(batchId, second.shipment.id, `slot-readd-${randomUUID()}`, master),
    ).resolves.toBeDefined();
  });

  it('allows a recalled dispatch history through batch add and exclusion while preserving the old attempt', async () => {
    const fixture = await committedFixture({ quantity: 2 });
    const attemptId = randomUUID();
    const [dispatchJournal] = await db
      .insert(wmsTables.stockJournals)
      .values({
        sourceType: 'SHIPMENT_DISPATCH_ATTEMPT',
        sourceId: attemptId,
        idempotencyKey: `history-${randomUUID()}`,
      })
      .returning();
    const [reversalJournal] = await db
      .insert(wmsTables.stockJournals)
      .values({
        sourceType: 'SHIPMENT_RECALL',
        sourceId: randomUUID(),
        idempotencyKey: `history-recall-${randomUUID()}`,
      })
      .returning();
    const dispatchedAt = new Date('2026-07-15T00:00:00.000Z');
    const [attempt] = await db
      .insert(wmsTables.dispatchAttempts)
      .values({
        id: attemptId,
        shipmentId: fixture.shipment.id,
        attemptNo: 1,
        status: 'recalled',
        idempotencyKey: `history-attempt-${randomUUID()}`,
        stockJournalId: dispatchJournal.id,
        reversalJournalId: reversalJournal.id,
        dispatchedAt,
        recalledAt: new Date('2026-07-15T01:00:00.000Z'),
      })
      .returning();
    const [shipEvent] = await db
      .insert(wmsTables.stockEvents)
      .values({
        journalId: dispatchJournal.id,
        skuId: fixture.skuId,
        fromWarehouseId: fixture.warehouseId,
        fromLocationId: fixture.locationId,
        fromState: 'ON_HAND',
        transitionType: 'SHIP',
        quantity: fixture.line.qty,
        occurredAt: dispatchedAt,
        idempotencyKey: `history-event-${randomUUID()}`,
        eventStatus: 'POSTED',
      })
      .returning();
    const [source] = await db
      .insert(wmsTables.dispatchAttemptSources)
      .values({
        dispatchAttemptId: attempt.id,
        shipmentLineId: fixture.line.id,
        sourceLocationId: fixture.locationId,
        qty: fixture.line.qty,
        stockEventId: shipEvent.id,
      })
      .returning();
    const batch = await createBatch(fixture.warehouseId);

    const added = await services.batches.addShipment(
      batch.batchId,
      fixture.shipment.id,
      `recalled-add-${randomUUID()}`,
      master,
    );
    const excluded = await services.batches.excludeShipment(
      batch.batchId,
      fixture.shipment.id,
      { reason: 'replan elsewhere' },
      `recalled-exclude-${randomUUID()}`,
      master,
    );

    expect(added.workItem.status).toBe('queued');
    expect(excluded.workItem.status).toBe('excluded');
    const [attemptAfter] = await db
      .select()
      .from(wmsTables.dispatchAttempts)
      .where(eq(wmsTables.dispatchAttempts.id, attempt.id));
    const [sourceAfter] = await db
      .select()
      .from(wmsTables.dispatchAttemptSources)
      .where(eq(wmsTables.dispatchAttemptSources.id, source.id));
    expect(attemptAfter).toEqual(attempt);
    expect(sourceAfter).toEqual(source);
  });

  it('셀메이트 상자는 이미 planned 여도 배치 후보에 없고 추가를 409 로 거절한다', async () => {
    const fixture = await committedFixture();
    await db.transaction((tx) => seedHandedOverOrder(tx as unknown as DbTx, fixture.salesOrderId));
    const batch = await createBatch(fixture.warehouseId);

    expect((await services.batches.getEligibleShipments(batch.batchId)).map((s) => s.shipmentId)).not.toContain(
      fixture.shipment.id,
    );
    await expect(
      services.batches.addShipment(batch.batchId, fixture.shipment.id, `sellmate-${randomUUID()}`, master),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'SHIPMENT_HANDED_OVER_TO_SELLMATE' }) });
    expect(await services.batches.getWorkItems(batch.batchId)).toHaveLength(0);
  });

  it('rejects a shipment from the wrong warehouse before creating a work item', async () => {
    const fixture = await committedFixture();
    const otherWarehouse = await db.transaction((tx) => seedWarehouseWithZone(tx as unknown as DbTx));
    const batch = await createBatch(otherWarehouse.warehouseId);

    await expect(
      services.batches.addShipment(batch.batchId, fixture.shipment.id, `wrong-warehouse-${randomUUID()}`, master),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'SHIPMENT_WRONG_WAREHOUSE' }) });
    const items = await services.batches.getWorkItems(batch.batchId);
    expect(items).toHaveLength(0);
  });

  it('rejects partial or mismatched reservations, SKU profile drift, stale waybill, and existing dispatch', async () => {
    const warehouse = await db.transaction((tx) => seedWarehouseWithZone(tx as unknown as DbTx));
    const otherWarehouse = await db.transaction((tx) => seedWarehouseWithZone(tx as unknown as DbTx));
    const partial = await committedFixture({ quantity: 2, warehouse });
    const reservationMismatch = await committedFixture({ quantity: 2, warehouse });
    const profileDrift = await committedFixture({ quantity: 2, warehouse });
    const staleWaybill = await committedFixture({ quantity: 2, warehouse });
    const dispatched = await committedFixture({ quantity: 2, warehouse });
    const batch = await createBatch(warehouse.warehouseId);

    await db
      .update(wmsTables.stockReservations)
      .set({ quantity: 1 })
      .where(eq(wmsTables.stockReservations.id, partial.reservations[0].id));
    await db
      .update(wmsTables.stockReservations)
      .set({ warehouseId: otherWarehouse.warehouseId })
      .where(eq(wmsTables.stockReservations.id, reservationMismatch.reservations[0].id));
    await db.update(wmsTables.skus).set({ deliveryProfileId: null }).where(eq(wmsTables.skus.id, profileDrift.skuId));
    await db
      .update(wmsTables.waybills)
      .set({ recipientHash: 'f'.repeat(64) })
      .where(eq(wmsTables.waybills.id, staleWaybill.waybill.id));
    await db.insert(wmsTables.dispatchAttempts).values({
      shipmentId: dispatched.shipment.id,
      attemptNo: 1,
      idempotencyKey: `eligibility-dispatch-${randomUUID()}`,
      status: 'pending',
    });

    const cases = [
      { fixture: partial, code: 'FULFILLMENT_INVARIANT_VIOLATION', key: 'partial' },
      {
        fixture: reservationMismatch,
        code: 'SHIPMENT_RESERVATION_IDENTITY_MISMATCH',
        key: 'reservation-identity',
      },
      { fixture: profileDrift, code: 'SHIPMENT_PROFILE_INCOMPATIBLE', key: 'profile' },
      { fixture: dispatched, code: 'SHIPMENT_DISPATCH_EXISTS', key: 'dispatch' },
    ];
    for (const testCase of cases) {
      await expect(
        services.batches.addShipment(
          batch.batchId,
          testCase.fixture.shipment.id,
          `eligibility-${testCase.key}-${randomUUID()}`,
          master,
        ),
      ).rejects.toMatchObject({ response: expect.objectContaining({ code: testCase.code }) });
    }
    // WaybillService.assertDispatchable 은 @app/shared 의 ConflictError 를 던진다(Nest ConflictException 이 아님) —
    // .response.code 가 아니라 message 접두사로 코드를 실어보낸다(WaybillManager#assertDispatchable, WAYBILL.ERROR.STALE).
    await expect(
      services.batches.addShipment(
        batch.batchId,
        staleWaybill.shipment.id,
        `eligibility-waybill-${randomUUID()}`,
        master,
      ),
    ).rejects.toThrow(/WAYBILL_STALE/);
    expect(await services.batches.getWorkItems(batch.batchId)).toHaveLength(0);
    expect(await services.batches.getEligibleShipments(batch.batchId)).toHaveLength(0);
  });

  it('translates the PostgreSQL active-work-item unique race into a domain conflict', async () => {
    const fixture = await committedFixture();
    const heldBatch = await createBatch(fixture.warehouseId);
    const competingBatch = await createBatch(fixture.warehouseId, concurrentServices.batches);
    let release!: () => void;
    let inserted!: () => void;
    const releaseGate = new Promise<void>((resolve) => (release = resolve));
    const insertedGate = new Promise<void>((resolve) => (inserted = resolve));

    const holder = db.transaction(async (tx) => {
      await tx.insert(wmsTables.outboundBatchWorkItems).values({
        batchId: heldBatch.batchId,
        shipmentId: fixture.shipment.id,
        status: 'queued',
      });
      inserted();
      await releaseGate;
    });
    await insertedGate;
    const contender = concurrentServices.batches.addShipment(
      competingBatch.batchId,
      fixture.shipment.id,
      `duplicate-race-${randomUUID()}`,
      master,
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    release();
    await holder;

    let error: unknown;
    try {
      await contender;
    } catch (caught) {
      error = caught;
    }
    expect(conflictCode(error)).toBe('SHIPMENT_ACTIVE_WORK_ITEM');
    const rows = await db
      .select()
      .from(wmsTables.outboundBatchWorkItems)
      .where(eq(wmsTables.outboundBatchWorkItems.shipmentId, fixture.shipment.id));
    expect(rows).toHaveLength(1);
  });

  it('allows only one of two workers to win the same CAS claim on separate connections', async () => {
    const fixture = await committedFixture();
    const batch = await createBatch(fixture.warehouseId);
    const added = await services.batches.addShipment(
      batch.batchId,
      fixture.shipment.id,
      `claim-race-add-${randomUUID()}`,
      master,
    );
    const workerA = { id: randomUUID(), roles: ['warehouse_worker'] };
    const workerB = { id: randomUUID(), roles: ['warehouse_worker'] };

    const results = await Promise.allSettled([
      services.batches.claimPicker(
        added.workItem.id,
        { expectedLeaseVersion: 0 },
        `claim-race-a-${randomUUID()}`,
        workerA,
      ),
      concurrentServices.batches.claimPicker(
        added.workItem.id,
        { expectedLeaseVersion: 0 },
        `claim-race-b-${randomUUID()}`,
        workerB,
      ),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    expect(conflictCode(rejected?.reason)).toBe('WORK_ITEM_STALE_LEASE_VERSION');

    const [stored] = await db
      .select()
      .from(wmsTables.outboundBatchWorkItems)
      .where(eq(wmsTables.outboundBatchWorkItems.id, added.workItem.id));
    expect(stored).toMatchObject({ status: 'picking', leaseVersion: 1 });
    expect([workerA.id, workerB.id]).toContain(stored.pickerId);
  });

  it('reclaims an expired lease using an expiry timestamp produced by PostgreSQL time', async () => {
    const fixture = await committedFixture();
    const batch = await createBatch(fixture.warehouseId);
    const added = await services.batches.addShipment(
      batch.batchId,
      fixture.shipment.id,
      `expiry-add-${randomUUID()}`,
      master,
    );
    const firstWorker = { id: randomUUID(), roles: ['warehouse_worker'] };
    const nextWorker = { id: randomUUID(), roles: ['warehouse_worker'] };
    const claimed = await services.batches.claimPicker(
      added.workItem.id,
      { expectedLeaseVersion: 0 },
      `expiry-first-${randomUUID()}`,
      firstWorker,
    );
    await db.execute(sql`
      UPDATE outbound_batch_work_items
         SET lease_expires_at = transaction_timestamp() - interval '1 second'
       WHERE id = ${added.workItem.id}::uuid
    `);

    const reclaimed = await concurrentServices.batches.claimPicker(
      added.workItem.id,
      { expectedLeaseVersion: claimed.workItem.leaseVersion },
      `expiry-reclaim-${randomUUID()}`,
      nextWorker,
    );
    expect(reclaimed.workItem).toMatchObject({
      status: 'picking',
      pickerId: nextWorker.id,
      leaseVersion: claimed.workItem.leaseVersion + 1,
    });
    expect(reclaimed.workItem.leaseExpiresAt!.getTime()).toBeGreaterThan(Date.now());
    await expect(
      services.batches.claimPicker(
        added.workItem.id,
        { expectedLeaseVersion: claimed.workItem.leaseVersion },
        `expiry-stale-${randomUUID()}`,
        firstWorker,
      ),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'WORK_ITEM_STALE_LEASE_VERSION' }) });
  });

  it('replays manager handoff, rejects a target with another active claim, and forbids worker-directed handoff', async () => {
    const warehouse = await db.transaction((tx) => seedWarehouseWithZone(tx as unknown as DbTx));
    const [fixtureA, fixtureB] = await Promise.all([committedFixture({ warehouse }), committedFixture({ warehouse })]);
    const batch = await createBatch(warehouse.warehouseId);
    const [addedA, addedB] = await Promise.all([
      services.batches.addShipment(batch.batchId, fixtureA.shipment.id, `handoff-add-a-${randomUUID()}`, master),
      services.batches.addShipment(batch.batchId, fixtureB.shipment.id, `handoff-add-b-${randomUUID()}`, master),
    ]);
    const owner = { id: randomUUID(), roles: ['warehouse_worker'] };
    const busyTarget = { id: randomUUID(), roles: ['warehouse_worker'] };
    const freeTargetId = randomUUID();
    const [ownerClaim, busyClaim] = await Promise.all([
      services.batches.claimPicker(
        addedA.workItem.id,
        { expectedLeaseVersion: 0 },
        `handoff-owner-${randomUUID()}`,
        owner,
      ),
      services.batches.claimPicker(
        addedB.workItem.id,
        { expectedLeaseVersion: 0 },
        `handoff-busy-${randomUUID()}`,
        busyTarget,
      ),
    ]);

    await expect(
      services.batches.handoff(
        addedA.workItem.id,
        {
          claimType: 'picker',
          targetWorkerId: busyTarget.id,
          expectedLeaseVersion: ownerClaim.workItem.leaseVersion,
          reason: 'target already busy',
        },
        `handoff-busy-target-${randomUUID()}`,
        master,
      ),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'WORKER_ACTIVE_CLAIM_EXISTS' }) });

    const handoffKey = `handoff-replay-${randomUUID()}`;
    const request = {
      claimType: 'picker' as const,
      targetWorkerId: freeTargetId,
      expectedLeaseVersion: ownerClaim.workItem.leaseVersion,
      reason: 'shift handoff',
    };
    const handedOff = await services.batches.handoff(addedA.workItem.id, request, handoffKey, master);
    const replay = await services.batches.handoff(addedA.workItem.id, request, handoffKey, master);
    expect(replay.operationId).toBe(handedOff.operationId);
    expect(replay.workItem).toMatchObject({ pickerId: freeTargetId, leaseVersion: 2 });

    await expect(
      services.batches.handoff(
        addedA.workItem.id,
        {
          claimType: 'picker',
          targetWorkerId: randomUUID(),
          expectedLeaseVersion: handedOff.workItem.leaseVersion,
          reason: 'worker cannot direct handoff',
        },
        `handoff-forbidden-${randomUUID()}`,
        owner,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(busyClaim.workItem.pickerId).toBe(busyTarget.id);
  });

  it('derives batch state from work items without treating short-pick recovery or all-excluded as completed', async () => {
    const warehouse = await db.transaction((tx) => seedWarehouseWithZone(tx as unknown as DbTx));
    const [fixtureA, fixtureB] = await Promise.all([committedFixture({ warehouse }), committedFixture({ warehouse })]);
    const batch = await createBatch(warehouse.warehouseId);
    const [addedA, addedB] = await Promise.all([
      services.batches.addShipment(batch.batchId, fixtureA.shipment.id, `status-add-a-${randomUUID()}`, master),
      services.batches.addShipment(batch.batchId, fixtureB.shipment.id, `status-add-b-${randomUUID()}`, master),
    ]);
    const listedBoxes = async () =>
      (await services.batches.listBatches({ warehouseId: warehouse.warehouseId })).find(
        (row) => row.id === batch.batchId,
      )?.totalBoxes;
    expect(await listedBoxes()).toBe(2);
    await db
      .update(wmsTables.outboundBatchWorkItems)
      .set({ status: 'short_pick_recovery', recoveryReason: 'one unit missing' })
      .where(eq(wmsTables.outboundBatchWorkItems.id, addedA.workItem.id));
    await db
      .update(wmsTables.outboundBatchWorkItems)
      .set({ status: 'excluded', exclusionReason: 'remove unaffected shipment' })
      .where(eq(wmsTables.outboundBatchWorkItems.id, addedB.workItem.id));
    expect(await services.batches.getBatch(batch.batchId)).toMatchObject({ status: 'picking', totalItems: 1 });
    expect(await listedBoxes()).toBe(1);

    await db
      .update(wmsTables.outboundBatchWorkItems)
      .set({ status: 'excluded', exclusionReason: 'short pick cannot complete batch' })
      .where(eq(wmsTables.outboundBatchWorkItems.id, addedA.workItem.id));
    expect(await services.batches.getBatch(batch.batchId)).toMatchObject({
      status: 'created',
      totalItems: 0,
      totalQty: 0,
    });
    expect(await listedBoxes()).toBe(0);
  });

  it('lists box counts per work-item status and honours createdTo', async () => {
    const warehouse = await db.transaction((tx) => seedWarehouseWithZone(tx as unknown as DbTx));
    const [fixtureA, fixtureB] = await Promise.all([committedFixture({ warehouse }), committedFixture({ warehouse })]);
    const batch = await createBatch(warehouse.warehouseId);
    const [addedA] = await Promise.all([
      services.batches.addShipment(batch.batchId, fixtureA.shipment.id, `counts-add-a-${randomUUID()}`, master),
      services.batches.addShipment(batch.batchId, fixtureB.shipment.id, `counts-add-b-${randomUUID()}`, master),
    ]);
    await db
      .update(wmsTables.outboundBatchWorkItems)
      .set({ status: 'excluded', exclusionReason: 'counted as out' })
      .where(eq(wmsTables.outboundBatchWorkItems.id, addedA.workItem.id));

    const listed = async (createdTo?: Date) =>
      (await services.batches.listBatches({ warehouseId: warehouse.warehouseId, createdTo })).find(
        (row) => row.id === batch.batchId,
      );
    expect((await listed())?.statusCounts).toEqual({ queued: 1, excluded: 1 });

    const createdAt = new Date('2026-12-08T03:00:00.000Z');
    await db
      .update(wmsTables.outboundBatches)
      .set({ createdAt })
      .where(eq(wmsTables.outboundBatches.id, batch.batchId));
    expect(await listed(createdAt)).toBeUndefined();
    expect(await listed(new Date(createdAt.getTime() + 1))).toBeDefined();
  });

  it('shows each box line quantity total and its active tracking number in the batch detail', async () => {
    const warehouse = await db.transaction((tx) => seedWarehouseWithZone(tx as unknown as DbTx));
    const [fixtureA, fixtureB] = await Promise.all([
      committedFixture({ warehouse, quantity: 3 }),
      committedFixture({ warehouse, quantity: 1 }),
    ]);
    const batch = await createBatch(warehouse.warehouseId);
    await services.batches.addShipment(batch.batchId, fixtureA.shipment.id, `facts-add-a-${randomUUID()}`, master);
    await services.batches.addShipment(batch.batchId, fixtureB.shipment.id, `facts-add-b-${randomUUID()}`, master);

    const boxOf = async (shipmentId: string) =>
      (await services.batches.getBatch(batch.batchId)).workItems.find((item) => item.shipmentId === shipmentId);
    expect(await boxOf(fixtureA.shipment.id)).toMatchObject({ totalQty: 3, trackingNo: fixtureA.waybill.trackingNo });
    expect(await boxOf(fixtureB.shipment.id)).toMatchObject({ totalQty: 1, trackingNo: fixtureB.waybill.trackingNo });

    await db.update(wmsTables.waybills).set({ status: 'voided' }).where(eq(wmsTables.waybills.id, fixtureA.waybill.id));
    expect(await boxOf(fixtureA.shipment.id)).toMatchObject({ trackingNo: null });
    await db
      .update(wmsTables.waybills)
      .set({ status: 'voided', voidedAt: new Date() })
      .where(eq(wmsTables.waybills.id, fixtureB.waybill.id));
    expect(await boxOf(fixtureB.shipment.id)).toMatchObject({ trackingNo: null });
  });

  it('rejects new membership when the derived work-item state has completed the batch', async () => {
    const warehouse = await db.transaction((tx) => seedWarehouseWithZone(tx as unknown as DbTx));
    const fixtureA = await committedFixture({ warehouse });
    const fixtureB = await committedFixture({ warehouse });
    const batch = await createBatch(warehouse.warehouseId);
    const added = await services.batches.addShipment(
      batch.batchId,
      fixtureA.shipment.id,
      `closed-add-a-${randomUUID()}`,
      master,
    );
    expect((await services.batches.getEligibleShipments(batch.batchId)).map((row) => row.shipmentId)).toContain(
      fixtureB.shipment.id,
    );
    await db
      .update(wmsTables.outboundBatchWorkItems)
      .set({ status: 'completed', completedAt: new Date() })
      .where(eq(wmsTables.outboundBatchWorkItems.id, added.workItem.id));
    expect(await services.batches.getBatch(batch.batchId)).toMatchObject({
      status: 'completed',
      totalItems: 1,
      totalQty: expect.any(Number),
    });
    expect(await services.batches.listBatches({ status: 'completed' })).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: batch.batchId,
          status: 'completed',
          totalItems: 1,
          totalQty: expect.any(Number),
        }),
      ]),
    );
    expect((await services.batches.listBatches({ status: 'created' })).map((row) => row.id)).not.toContain(
      batch.batchId,
    );

    expect(await services.batches.getEligibleShipments(batch.batchId)).toEqual([]);
    await expect(
      services.batches.addShipment(batch.batchId, fixtureB.shipment.id, `closed-add-b-${randomUUID()}`, master),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'BATCH_NOT_JOINABLE' }) });
  });

  it('offers no eligible shipments for a canceled batch', async () => {
    const warehouse = await db.transaction((tx) => seedWarehouseWithZone(tx as unknown as DbTx));
    const fixture = await committedFixture({ warehouse });
    const batch = await createBatch(warehouse.warehouseId);
    expect((await services.batches.getEligibleShipments(batch.batchId)).map((row) => row.shipmentId)).toContain(
      fixture.shipment.id,
    );
    await db
      .update(wmsTables.outboundBatches)
      .set({ status: 'canceled' })
      .where(eq(wmsTables.outboundBatches.id, batch.batchId));

    expect(await services.batches.getEligibleShipments(batch.batchId)).toEqual([]);
    await expect(
      services.batches.addShipment(batch.batchId, fixture.shipment.id, `canceled-add-${randomUUID()}`, master),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'BATCH_NOT_JOINABLE' }) });
  });

  it('refuses to join a started batch without an active inventory session, reads its work-item allocations as the picking snapshot, and refuses to withdraw an allocated item without a session to hand back to', async () => {
    const warehouse = await db.transaction((tx) => seedWarehouseWithZone(tx as unknown as DbTx));
    const fixtureA = await committedFixture({ warehouse });
    const fixtureB = await committedFixture({ warehouse });
    const batch = await createBatch(warehouse.warehouseId);
    const added = await services.batches.addShipment(
      batch.batchId,
      fixtureA.shipment.id,
      `started-add-a-${randomUUID()}`,
      master,
    );
    expect((await services.batches.getBatch(batch.batchId)).picking).toBeNull();

    // startBatchPicking 이 남기는 흔적 중 배치 startedAt + 작업 항목의 배정만 심는다 — 재고 세션은 없다.
    // 합류(스펙 §7)는 실행 중 세션에 인계하므로 세션이 active 가 아니면(여기선 없음) BATCH_NOT_JOINABLE 이고 아무것도 쓰지 않는다.
    // 세션이 있는 배치로의 합류 성공은 batch-join.integration.spec.ts 가 본다.
    const startedAt = new Date();
    await db
      .update(wmsTables.outboundBatches)
      .set({ startedAt })
      .where(eq(wmsTables.outboundBatches.id, batch.batchId));
    const [allocation] = await db
      .insert(wmsTables.pickingSourceAllocations)
      .values({
        workItemId: added.workItem.id,
        shipmentLineId: fixtureA.line.id,
        sourceLocationId: fixtureA.locationId,
        qty: fixtureA.line.qty,
        sourceStockVersion: 1,
      })
      .returning();

    await expect(
      services.batches.addShipment(batch.batchId, fixtureB.shipment.id, `started-add-b-${randomUUID()}`, master),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'BATCH_NOT_JOINABLE' }) });
    const joined = await db
      .select({ id: wmsTables.outboundBatchWorkItems.id })
      .from(wmsTables.outboundBatchWorkItems)
      .where(eq(wmsTables.outboundBatchWorkItems.shipmentId, fixtureB.shipment.id));
    expect(joined).toEqual([]);

    const detail = await services.batches.getBatch(batch.batchId);
    expect(detail.picking).toEqual({
      strategy: 'discrete',
      startedAt,
      allocations: [
        {
          id: allocation.id,
          workItemId: added.workItem.id,
          shipmentLineId: fixtureA.line.id,
          skuId: fixtureA.line.skuId,
          sourceLocationId: fixtureA.locationId,
          qty: fixtureA.line.qty,
          sourceStockVersion: 1,
          createdAt: allocation.createdAt,
        },
      ],
    });

    await expect(
      services.batches.excludeShipment(
        batch.batchId,
        fixtureA.shipment.id,
        { reason: 'allocated item has no session to hand back to' },
        `started-exclude-a-${randomUUID()}`,
        master,
      ),
      // 시작된 배치의 이탈(스펙 §8)은 배정을 세션에 반납(HAND_BACK)해야 끝난다 — 세션이 없으면 반납할 곳이 없어 거절한다.
      // 세션이 있는 배치에서의 이탈 성공은 batch-withdraw.integration.spec.ts 가 본다.
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'PICKING_SESSION_NOT_ACTIVE' }) });
  });

  it('preserves reservations on exclusion, withdraws a box holding custody and blocks exclusion when dispatch exists', async () => {
    const warehouse = await db.transaction((tx) => seedWarehouseWithZone(tx as unknown as DbTx));
    const [preserved, withCustody, withDispatch] = await Promise.all([
      committedFixture({ quantity: 2, warehouse }),
      committedFixture({ quantity: 2, warehouse }),
      committedFixture({ quantity: 2, warehouse }),
    ]);
    const batch = await createBatch(warehouse.warehouseId);
    const [preservedItem, custodyItem, dispatchItem] = await Promise.all([
      services.batches.addShipment(batch.batchId, preserved.shipment.id, `exclude-add-a-${randomUUID()}`, master),
      services.batches.addShipment(batch.batchId, withCustody.shipment.id, `exclude-add-b-${randomUUID()}`, master),
      services.batches.addShipment(batch.batchId, withDispatch.shipment.id, `exclude-add-c-${randomUUID()}`, master),
    ]);
    const before = await db
      .select()
      .from(wmsTables.stockReservations)
      .where(eq(wmsTables.stockReservations.shipmentLineId, preserved.line.id));
    const excluded = await services.batches.excludeShipment(
      batch.batchId,
      preserved.shipment.id,
      { reason: 'operator exclusion' },
      `exclude-preserve-${randomUUID()}`,
      master,
    );
    const after = await db
      .select()
      .from(wmsTables.stockReservations)
      .where(eq(wmsTables.stockReservations.shipmentLineId, preserved.line.id));
    expect(excluded.workItem).toMatchObject({ id: preservedItem.workItem.id, status: 'excluded' });
    expect(after).toEqual(before);

    // 보관은 시작된 배치에만 있다 — startBatchPicking 이 남기는 모양(started_at·남은 작업 항목의 배정·인계)을 심고,
    // 그중 한 개를 작업자가 집어 든 상태로 둔다. 배정 없이 보관만 심으면 불변식 검사기(I1·I3)가 먼저 막는다.
    await db
      .update(wmsTables.outboundBatches)
      .set({ startedAt: new Date() })
      .where(eq(wmsTables.outboundBatches.id, batch.batchId));
    await db.insert(wmsTables.pickingSourceAllocations).values([
      {
        workItemId: custodyItem.workItem.id,
        shipmentLineId: withCustody.line.id,
        sourceLocationId: withCustody.locationId,
        qty: withCustody.line.qty,
        sourceStockVersion: 1,
      },
      {
        workItemId: dispatchItem.workItem.id,
        shipmentLineId: withDispatch.line.id,
        sourceLocationId: withDispatch.locationId,
        qty: withDispatch.line.qty,
        sourceStockVersion: 1,
      },
    ]);
    const [session] = await db
      .insert(wmsTables.batchInventorySessions)
      .values({ batchId: batch.batchId, handedInQty: withCustody.line.qty + withDispatch.line.qty })
      .returning();
    await db.insert(wmsTables.batchInventorySessionBalances).values([
      {
        sessionId: session.id,
        skuId: withCustody.skuId,
        sourceLocationId: withCustody.locationId,
        custodyType: 'WORKER',
        custodyRef: randomUUID(),
        shipmentLineId: withCustody.line.id,
        qty: 1,
      },
      {
        sessionId: session.id,
        skuId: withCustody.skuId,
        sourceLocationId: withCustody.locationId,
        custodyType: 'AT_SOURCE',
        qty: withCustody.line.qty - 1,
      },
      {
        sessionId: session.id,
        skuId: withDispatch.skuId,
        sourceLocationId: withDispatch.locationId,
        custodyType: 'AT_SOURCE',
        qty: withDispatch.line.qty,
      },
    ]);
    const custodyReservationsBefore = await db
      .select()
      .from(wmsTables.stockReservations)
      .where(eq(wmsTables.stockReservations.shipmentLineId, withCustody.line.id));
    // 배치가 시작됐으므로 이탈 경로다(스펙 §8) — 작업자가 든 1개는 집은 몫이라 배정에 남고 박스는 withdrawing(PR 3).
    const withdrawing = await services.batches.excludeShipment(
      batch.batchId,
      withCustody.shipment.id,
      { reason: 'picked item must go back' },
      `exclude-custody-${randomUUID()}`,
      master,
    );
    expect(withdrawing.workItem).toMatchObject({ id: custodyItem.workItem.id, status: 'withdrawing', exitTo: 'draft' });
    expect(
      await db
        .select()
        .from(wmsTables.stockReservations)
        .where(eq(wmsTables.stockReservations.shipmentLineId, withCustody.line.id)),
    ).toEqual(custodyReservationsBefore);

    await db.insert(wmsTables.dispatchAttempts).values({
      shipmentId: withDispatch.shipment.id,
      attemptNo: 1,
      idempotencyKey: `exclude-dispatch-${randomUUID()}`,
      status: 'pending',
    });
    await expect(
      services.batches.excludeShipment(
        batch.batchId,
        withDispatch.shipment.id,
        { reason: 'dispatch already began' },
        `exclude-dispatched-${randomUUID()}`,
        master,
      ),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'WORK_ITEM_DISPATCH_EXISTS' }) });
    expect(custodyItem.workItem.status).toBe('queued');
    expect(dispatchItem.workItem.status).toBe('queued');
  });

  it('rolls the command and domain row back when mandatory audit persistence fails', async () => {
    const warehouse = await db.transaction((tx) => seedWarehouseWithZone(tx as unknown as DbTx));
    const auditFailure = {
      logUserActionRequired: jest.fn().mockRejectedValue(new Error('audit unavailable')),
    } as unknown as AuditService;
    const failing = makeServices(db, wired, auditFailure);
    const key = `audit-rollback-${randomUUID()}`;

    await expect(
      failing.batches.createBatch(
        { warehouseId: warehouse.warehouseId, pickingMethod: 'individual', name: key },
        key,
        master,
      ),
    ).rejects.toThrow('audit unavailable');
    const [command, batch] = await Promise.all([
      db
        .select({ id: wmsTables.fulfillmentCommandRequests.id })
        .from(wmsTables.fulfillmentCommandRequests)
        .where(eq(wmsTables.fulfillmentCommandRequests.idempotencyKey, key)),
      db
        .select({ id: wmsTables.outboundBatches.id })
        .from(wmsTables.outboundBatches)
        .where(eq(wmsTables.outboundBatches.name, key)),
    ]);
    expect(command).toHaveLength(0);
    expect(batch).toHaveLength(0);
  });

  it('rejects a foreign waiting operation without excluding or replacing the work item', async () => {
    const warehouse = await db.transaction((tx) => seedWarehouseWithZone(tx as unknown as DbTx));
    const [fixture, foreign] = await Promise.all([committedFixture({ warehouse }), committedFixture({ warehouse })]);
    const batch = await createBatch(warehouse.warehouseId);
    const added = await services.batches.addShipment(
      batch.batchId,
      fixture.shipment.id,
      `foreign-wait-add-${randomUUID()}`,
      master,
    );
    const operationId = randomUUID();
    await db.transaction(async (tx) => {
      await tx.insert(wmsTables.shipmentOperations).values({
        id: operationId,
        type: 'cancel',
        status: 'pending',
        operatorId: master.id,
        reason: 'belongs to another shipment',
        idempotencyKey: `foreign-wait-${randomUUID()}`,
        requestHash: '0'.repeat(64),
      });
      await tx.insert(wmsTables.shipmentOperationMembers).values({
        operationId,
        shipmentId: foreign.shipment.id,
        role: 'source',
        beforeManifestVersion: foreign.shipment.manifestVersion,
      });
      await tx
        .update(wmsTables.outboundBatchWorkItems)
        .set({ waitingOperationId: operationId })
        .where(eq(wmsTables.outboundBatchWorkItems.id, added.workItem.id));
    });

    await expect(
      services.batches.excludeShipment(
        batch.batchId,
        fixture.shipment.id,
        { reason: 'must not resume foreign work' },
        `foreign-wait-exclude-${randomUUID()}`,
        master,
      ),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'WORK_ITEM_WAITING_OPERATION_CONFLICT' }) });
    const [stored] = await db
      .select()
      .from(wmsTables.outboundBatchWorkItems)
      .where(eq(wmsTables.outboundBatchWorkItems.id, added.workItem.id));
    expect(stored).toMatchObject({ status: 'queued', waitingOperationId: operationId });
  });

  it('stores a pending cancellation on the work item and resumes that exact operation after exclusion commits', async () => {
    const fixture = await committedFixture({ quantity: 2 });
    const batch = await createBatch(fixture.warehouseId);
    const added = await services.batches.addShipment(
      batch.batchId,
      fixture.shipment.id,
      `resume-add-${randomUUID()}`,
      master,
    );
    // #1016 30번 이후 시작 전 배치의 상자는 그 자리에서 취소된다 — 대기는 막힘(발급 중인 송장)이 있을 때만 남는다.
    await db
      .update(wmsTables.waybills)
      .set({ source: 'carrier', status: 'pending' })
      .where(eq(wmsTables.waybills.id, fixture.waybill.id));
    const cancellation = await services.planning.cancelOutstanding(
      fixture.shipment.id,
      {
        expectedManifestVersion: fixture.shipment.manifestVersion,
        reason: 'remove one item while the label is still issuing',
        lines: [{ shipmentLineId: fixture.line.id, expectedLineVersion: fixture.line.lineVersion, qty: 1 }],
      },
      `resume-cancel-${randomUUID()}`,
      master,
      null,
    );
    expect(cancellation.operationStatus).toBe('pending');
    const [waiting] = await db
      .select()
      .from(wmsTables.outboundBatchWorkItems)
      .where(eq(wmsTables.outboundBatchWorkItems.id, added.workItem.id));
    expect(waiting.waitingOperationId).toBe(cancellation.operationId);

    // 캐리어 접수가 끝나 송장이 registered 로 굳었다. 운영자가 손으로 빼면 재개가 그 송장을 무효화하고 취소를 끝낸다(스펙 §4.2)
    // — 옛 방식은 운영자가 송장을 먼저 무효화해야만 풀렸다(SHIPMENT_ACTIVE_INVOICE).
    await db
      .update(wmsTables.waybills)
      .set({ status: 'registered' })
      .where(eq(wmsTables.waybills.id, fixture.waybill.id));
    const excluded = await services.batches.excludeShipment(
      batch.batchId,
      fixture.shipment.id,
      { reason: 'label registered — resume should void it and proceed' },
      `resume-exclude-${randomUUID()}`,
      master,
    );
    expect(excluded.workItem).toMatchObject({ status: 'excluded', waitingOperationId: cancellation.operationId });

    const [[operation], [line], reservations, [waybill]] = await Promise.all([
      db
        .select()
        .from(wmsTables.shipmentOperations)
        .where(eq(wmsTables.shipmentOperations.id, cancellation.operationId)),
      db.select().from(wmsTables.shipmentLines).where(eq(wmsTables.shipmentLines.id, fixture.line.id)),
      db
        .select()
        .from(wmsTables.stockReservations)
        .where(eq(wmsTables.stockReservations.shipmentLineId, fixture.line.id)),
      db.select().from(wmsTables.waybills).where(eq(wmsTables.waybills.id, fixture.waybill.id)),
    ]);
    expect(operation).toMatchObject({ id: cancellation.operationId, type: 'cancel', status: 'completed' });
    expect(waybill.status).toBe('voided');
    expect(line.qty).toBe(1);
    expect(reservations).toEqual(
      expect.arrayContaining([expect.objectContaining({ status: 'confirmed', quantity: 1 })]),
    );
    expect(
      reservations
        .filter((reservation) => reservation.status === 'confirmed')
        .reduce((total, reservation) => total + reservation.quantity, 0),
    ).toBe(1);
    expect(services.moduleRef.get).toHaveBeenCalledWith(ShipmentPlanningService, { strict: false });
  });

  it('serializes add against cancellation without leaving an uncorrelated active work item', async () => {
    const fixture = await committedFixture({ quantity: 2 });
    const batch = await createBatch(fixture.warehouseId);
    const add = concurrentServices.batches.addShipment(
      batch.batchId,
      fixture.shipment.id,
      `serialize-add-${randomUUID()}`,
      master,
    );
    const cancellationKey = `serialize-cancel-${randomUUID()}`;
    const cancellation = services.planning.cancelOutstanding(
      fixture.shipment.id,
      {
        expectedManifestVersion: fixture.shipment.manifestVersion,
        reason: 'concurrent order correction',
        lines: [{ shipmentLineId: fixture.line.id, expectedLineVersion: fixture.line.lineVersion, qty: 1 }],
      },
      cancellationKey,
      master,
      null,
    );
    const [addResult, cancelResult] = await Promise.allSettled([add, cancellation]);
    expect(cancelResult.status).toBe('fulfilled');
    if (addResult.status === 'rejected') {
      expect(['SHIPMENT_NOT_PLANNED', 'SHIPMENT_ACTIVE_WORK_ITEM']).toContain(conflictCode(addResult.reason));
    }

    const cancellationResult = (cancelResult as PromiseFulfilledResult<{ operationId: string }>).value;
    // #1016 30번: 어느 쪽이 먼저든 취소는 그 자리에서 끝난다 — 취소가 먼저면 add 가 SHIPMENT_NOT_PLANNED 로 지고(작업 항목 없음),
    // add 가 먼저면 취소가 시작 전 배치에서 뺀다(excluded). 활성 작업 항목은 어느 경우에도 남지 않는다.
    const [operation] = await db
      .select()
      .from(wmsTables.shipmentOperations)
      .where(eq(wmsTables.shipmentOperations.id, cancellationResult.operationId));
    expect(operation).toMatchObject({ idempotencyKey: cancellationKey, type: 'cancel', status: 'completed' });
    const [shipment] = await db
      .select()
      .from(wmsTables.shipments)
      .where(eq(wmsTables.shipments.id, fixture.shipment.id));
    expect(shipment).toMatchObject({ status: 'draft', recoveryCode: null });
    const workItems = await db
      .select()
      .from(wmsTables.outboundBatchWorkItems)
      .where(
        and(
          eq(wmsTables.outboundBatchWorkItems.shipmentId, fixture.shipment.id),
          eq(wmsTables.outboundBatchWorkItems.batchId, batch.batchId),
        ),
      );
    expect(workItems.length).toBeLessThanOrEqual(1);
    for (const workItem of workItems) expect(workItem.status).toBe('excluded');
  });
});
