import { createModel3dProjectionStub } from '../../../product-matching/services/__fixtures__/model3d-projection.stub';
import * as postgres from 'postgres';
import { drizzle, PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DbService } from '@app/db';
import { wmsSchema, DbTx } from '../../../inventory/schema/inventory.schema';

import { outboxPublisherFor } from '../../outbox/__support__/outbox-publisher.factory';
import { FULFILLMENT_STREAM, INVENTORY_STREAM } from '@packages/event-contracts/streams';
import { ProductSellableQuantityService } from '../../../inventory/product-sellable-quantity/services/product-sellable-quantity.service';
import { StockEventStore } from '../../../inventory/core/repositories/stock-event.store';
import { LocationService } from '../../../inventory/core/services/location.service';
import { InventoryCommandService } from '../../../inventory/core/services/inventory-command.service';
import { UnifiedReservationService } from '../../../inventory/shared/services/unified-reservation.service';
import { ReservationLifecycleService } from '../../../inventory/shared/services/reservation-lifecycle.service';
import { BarcodeService } from '../../../inventory/shared/services/barcode.service';
import { PoliciesService } from '../policies.service';
import { AvailabilityService } from '../availability.service';
import { FulfillmentsService } from '../fulfillments.service';
import { FulfillmentOrderReservationRetryWorker } from '../fulfillment-order-reservation-retry.worker';
import { FulfillmentWorkflowGate, type FulfillmentWorkflowMode } from '../fulfillment-workflow-gate.service';
import { ConfigService } from '@nestjs/config';
import { ProductSkuMappingService } from '../../../product-matching/services/product-sku-mapping.service';
import { MatchingLinkResolver } from '../../../product-matching/services/matching-link-resolver';
import { LineCompositionReader } from '../../../product-matching/line-composition/line-composition.reader';
import { LineCompositionManager } from '../../../product-matching/line-composition/line-composition.manager';
import { SkuCatalogReader } from '../../../inventory/sku-catalog/services/sku-catalog.reader';
import { SkuCatalogManager } from '../../../inventory/sku-catalog/services/sku-catalog.manager';
import { SkuCatalogService } from '../../../inventory/sku-catalog/services/sku-catalog.service';
import { FulfillmentOrderCreationBacklogService } from '../../backlog/fulfillment-order-creation-backlog.service';
import { FulfillmentProgressService } from '../fulfillment-progress.service';
import { FulfillmentInvariantService } from '../fulfillment-invariant.service';
import { ShipmentReservationService } from '../shipment-reservation.service';
import { StockAllocationSettler } from '../../stock-allocation/allocation-settler';
import { UnboxedDemandCancellation } from '../../unboxed-demand/unboxed-demand-cancellation';

export class Rollback extends Error {}

export function makeDb(url: string): { sql: postgres.Sql; db: PostgresJsDatabase<typeof wmsSchema> } {
  const sql = postgres(url, { max: 1 });
  const db = drizzle(sql, { schema: wmsSchema });
  return { sql, db };
}

export function makeDbService(db: PostgresJsDatabase<typeof wmsSchema>): DbService<typeof wmsSchema> {
  return {
    db,
    run: <T>(fn: (t: DbTx) => Promise<T>, tx?: DbTx): Promise<T> =>
      tx ? fn(tx) : db.transaction((t) => fn(t as unknown as DbTx)),
  } as unknown as DbService<typeof wmsSchema>;
}

export interface Wired {
  inventoryPublisher: ReturnType<typeof outboxPublisherFor<typeof INVENTORY_STREAM.events>>;
  fulfillmentV1Publisher: ReturnType<typeof outboxPublisherFor<typeof FULFILLMENT_STREAM.events>>;
  sellable: ProductSellableQuantityService;
  eventStore: StockEventStore;
  location: LocationService;
  command: InventoryCommandService;
  unified: UnifiedReservationService;
  lifecycle: ReservationLifecycleService;
  barcode: BarcodeService;
  policies: PoliciesService;
  availability: AvailabilityService;
  backlog: FulfillmentOrderCreationBacklogService;
  productSkuMapping: ProductSkuMappingService;
  lineCompositions: LineCompositionReader;
  lineCompositionManager: LineCompositionManager;
  fulfillments: FulfillmentsService;
  shipmentReservations: ShipmentReservationService;
  allocationSettler: StockAllocationSettler;
  retryWorker: FulfillmentOrderReservationRetryWorker;
  workflowGate: FulfillmentWorkflowGate;
  unboxedDemand: UnboxedDemandCancellation;
}

export function wireLogistics(
  dbService: DbService<typeof wmsSchema>,
  workflowMode: FulfillmentWorkflowMode = 'v2',
): Wired {
  const inventoryPublisher = outboxPublisherFor(INVENTORY_STREAM, dbService);
  const fulfillmentV1Publisher = outboxPublisherFor(FULFILLMENT_STREAM, dbService);
  const sellable = new ProductSellableQuantityService(dbService as never, inventoryPublisher);
  const unified = new UnifiedReservationService(dbService, sellable);
  const progress = new FulfillmentProgressService();
  const invariant = new FulfillmentInvariantService();
  const shipmentReservations = new ShipmentReservationService(dbService, unified, progress, invariant);
  // 원장이 바뀌면 이 Settler 로 배정을 맞춘다 — 스펙이 spy 할 수 있게 원장과 같은 인스턴스를 낸다
  const allocationSettler = new StockAllocationSettler(shipmentReservations, unified);
  const eventStore = new StockEventStore(dbService, sellable, allocationSettler);
  const location = new LocationService(dbService);
  const command = new InventoryCommandService(dbService, eventStore, inventoryPublisher, location);
  const lifecycle = new ReservationLifecycleService(dbService, unified);
  // 로컬 컨벤션(.env.wms.example)과 동일한 epoch cutover — "모든 주문이 커토버 이후" 를 참으로 만든다.
  // cutover 미설정이면 v2 게이트가 fail-closed 라 backlog enqueue 가 전부 거부된다.
  const workflowGate = new FulfillmentWorkflowGate(
    new ConfigService({
      FULFILLMENT_WORKFLOW_MODE: workflowMode,
      FULFILLMENT_V2_CUTOVER_AT: '1970-01-01T00:00:00.000Z',
    }),
  );
  const barcode = new BarcodeService(dbService);
  const policies = new PoliciesService(dbService);
  const availability = new AvailabilityService(dbService);
  const backlog = new FulfillmentOrderCreationBacklogService(dbService, workflowGate);
  // ProductSkuMappingService 는 catalog+inventory 를 걸치는 cross-BC seam 이라
  // DbService<MergedSchema> 를 요구한다(CLAUDE.md). 이 헬퍼가 받는 건 wms 스키마 하나지만
  // 런타임 객체는 같은 커넥션이고 스키마는 타입에만 나타난다 — 바로 위 sellable 과 같은
  // 이유로 여기서 한 번만 좁힌다.
  // MatchingLinkResolver(#791) 는 upsert 가 dto.links 에 newSku 를 받을 때만 쓰인다 —
  // 이 그래프의 나머지 서비스들과 같은 방식으로 실제 SkuCatalogService 위에 얹는다(목이 아님).
  const skuCatalogReader = new SkuCatalogReader(dbService);
  const skuCatalogManager = new SkuCatalogManager(dbService, skuCatalogReader);
  const skuCatalogService = new SkuCatalogService(skuCatalogReader, skuCatalogManager);
  const linkResolver = new MatchingLinkResolver(skuCatalogService);
  const productSkuMapping = new ProductSkuMappingService(
    dbService as never,
    sellable,
    backlog,
    linkResolver,
    createModel3dProjectionStub(),
  );
  const lineCompositions = new LineCompositionReader(dbService, productSkuMapping);
  const lineCompositionManager = new LineCompositionManager(dbService);
  const fulfillments = new FulfillmentsService(
    dbService,
    lineCompositions,
    workflowGate,
    lineCompositionManager,
    allocationSettler,
    shipmentReservations,
    progress,
  );
  const retryWorker = new FulfillmentOrderReservationRetryWorker(dbService, workflowGate, shipmentReservations);

  return {
    inventoryPublisher,
    fulfillmentV1Publisher,
    sellable,
    eventStore,
    location,
    command,
    unified,
    lifecycle,
    barcode,
    policies,
    availability,
    backlog,
    productSkuMapping,
    lineCompositions,
    lineCompositionManager,
    fulfillments,
    shipmentReservations,
    allocationSettler,
    retryWorker,
    workflowGate,
    unboxedDemand: new UnboxedDemandCancellation(dbService),
  };
}

export async function inRollbackTx(
  db: PostgresJsDatabase<typeof wmsSchema>,
  fn: (tx: DbTx) => Promise<void>,
): Promise<void> {
  await expect(
    db.transaction(async (tx) => {
      await fn(tx as unknown as DbTx);
      throw new Rollback('intentional rollback');
    }),
  ).rejects.toThrow(Rollback);
}
