import { eq } from 'drizzle-orm';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DbService } from '@app/db';
import { DbTx, wmsSchema, wmsTables } from '../../../schema/inventory.schema';
import { StockEventStore } from '../../../core/repositories/stock-event.store';
import { allocationSettlerFor } from '../../../../fulfillment/stock-allocation/__support__/settler-wiring';
import { LocationService } from '../../../core/services/location.service';
import { InventoryCommandService } from '../../../core/services/inventory-command.service';
import { InventoryIdempotencyService } from '../../../core/services/inventory-idempotency.service';
import { BatchControlledStockGuard } from '../../../core/services/batch-controlled-stock.guard';
import { ProductSellableQuantityService } from '../../../product-sellable-quantity/services/product-sellable-quantity.service';
import { INVENTORY_STREAM } from '@packages/event-contracts/streams';
import { outboxPublisherFor } from '../../../../fulfillment/outbox/__support__/outbox-publisher.factory';
import { InboundService } from '../inbound.service';
import { InboundPutawayReader } from '../inbound-putaway.reader';
import { MovementService } from '../../../movement/services/movement.service';
import { InboundReceiptKernel } from '../../kernel/inbound-receipt.kernel';
import { InboundReservationRelease } from '../../kernel/inbound-reservation-release.port';
import { InboundReceiptStateReader } from '../inbound-receipt-state.reader';
import { UnifiedReservationService } from '../../../shared/services/unified-reservation.service';
import { FulfillmentInvariantService } from '../../../../fulfillment/services/fulfillment-invariant.service';
import { FulfillmentProgressService } from '../../../../fulfillment/services/fulfillment-progress.service';
import { ShipmentReservationService } from '../../../../fulfillment/services/shipment-reservation.service';
import { StockRemovalReservations } from '../../../../fulfillment/stock-removal/stock-removal-reservations';
import { InboundArrivalFollowUp } from '../inbound-arrival-follow-up';
import { DeferredArrivalReservations } from '../../kernel/inbound-arrival-reservations.port';

export type Database = PostgresJsDatabase<typeof wmsSchema>;

/**
 * 통합 스펙은 Nest DI 컨테이너를 거치지 않고 서비스를 손으로 세운다(저장소 관례).
 * 조립 자체는 분기 없는 5줄인데도 실제로 드리프트한 이력이 있다 — StockEventStore
 * 와 InventoryCommandService 에 batchControlledStock 이 기본값과 함께 추가되면서
 * 어떤 스펙은 넘기고 어떤 스펙은 안 넘기게 갈렸다. 배선만 여기 모아 둔다.
 *
 * 시드 픽스처는 일부러 여기 두지 않는다 — 스펙마다 필요한 행이 달라서
 * 공유하면 과매개변수 함수가 되고 인라인보다 읽기 어려워진다.
 */
export function dbServiceFor(database: Database): DbService<typeof wmsSchema> {
  const adapter: Pick<DbService<typeof wmsSchema>, 'db' | 'run'> = {
    db: database,
    run: <T>(fn: (tx: DbTx) => Promise<T>, tx?: DbTx) => (tx ? fn(tx) : database.transaction(fn)),
  };
  // Task 8 review 승인: 실제 DbService 생성자는 별도 pool을 열기 때문에, 테스트가 쓰는 db/run 포트만 만든 뒤
  // private lifecycle 필드를 가진 concrete class 경계에서 한 번만 좁혀 쓴다.
  return adapter as unknown as DbService<typeof wmsSchema>;
}

/** 취소·회송이 놓는 예약 — 운영 배선(StockRemovalModule)과 같은 구현을 쓴다. */
export function reservationReleaseFor(
  dbService: DbService<typeof wmsSchema>,
  sellable: ProductSellableQuantityService,
): InboundReservationRelease {
  return new StockRemovalReservations(
    new ShipmentReservationService(
      dbService,
      new UnifiedReservationService(dbService, sellable),
      new FulfillmentProgressService(),
      new FulfillmentInvariantService(),
    ),
  );
}

/**
 * InboundService 조립에 필요한 하위 서비스 일체 — command(InventoryCommandService)
 * 를 스펙에서 직접 써야 할 때(예: 일반 이동이 입고 대기를 보호하는지 검증) 매번 손으로
 * 다시 조립하면 여기 배선이 갈라질 위험이 있다 — 한 곳에서만 만든다.
 */
export function buildWiring(database: Database) {
  const dbService = dbServiceFor(database);
  const guard = new BatchControlledStockGuard();
  const outbox = outboxPublisherFor(INVENTORY_STREAM, dbService);
  const sellable = new ProductSellableQuantityService(dbService as never, outbox);
  const eventStore = new StockEventStore(dbService, sellable, allocationSettlerFor(dbService, sellable), guard);
  const location = new LocationService(dbService);
  const command = new InventoryCommandService(dbService, eventStore, outbox, location, guard);
  const idempotency = new InventoryIdempotencyService(dbService);
  // individualInbound 경로만 skuCatalogService.findById 를 부른다. 전체 카탈로그
  // 서비스를 조립할 필요는 없어서 그 한 메서드만 스텁으로 세운다.
  const skuCatalog = {
    findById: (skuId: string, tx?: DbTx) =>
      (tx ?? database).query.skus.findFirst({ where: eq(wmsTables.skus.id, skuId) }),
  };
  const reservations = reservationReleaseFor(dbService, sellable);
  return { dbService, guard, outbox, sellable, eventStore, location, command, idempotency, skuCatalog, reservations };
}

export function makeInboundService(database: Database): InboundService {
  const { dbService, skuCatalog, command, location, eventStore, idempotency, guard, reservations } =
    buildWiring(database);
  return new InboundService(
    dbService,
    skuCatalog as never,
    eventStore,
    idempotency,
    new InboundReceiptKernel(command, location, eventStore, guard, reservations),
    new InboundArrivalFollowUp(new DeferredArrivalReservations()),
  );
}

export function makeInboundReceiptKernel(database: Database): InboundReceiptKernel {
  const { command, location, eventStore, guard, reservations } = buildWiring(database);
  return new InboundReceiptKernel(command, location, eventStore, guard, reservations);
}

export function makeInboundReceiptStateReader(database: Database): InboundReceiptStateReader {
  const { dbService, reservations } = buildWiring(database);
  return new InboundReceiptStateReader(dbService, reservations);
}

export function makeInboundPutawayReader(database: Database): InboundPutawayReader {
  return new InboundPutawayReader(dbServiceFor(database));
}

/**
 * 일반 재고 명령의 입고 대기 보호와 자유 재고 처리를 검증할 때 쓴다. `InboundService` 가
 * 내부에서 쓰는 것과 같은 배선(buildWiring)에서 뽑으므로 두 서비스가 서로 다른
 * dbService/이벤트스토어를 보는 일이 없다.
 */
export function makeInventoryCommandService(database: Database): InventoryCommandService {
  return buildWiring(database).command;
}

class Rollback extends Error {}

/** 커밋 없이 검증한다 — 통합 스펙이 dev DB 를 더럽히지 않게. */
export async function inRollbackTx(database: Database, fn: (tx: DbTx) => Promise<void>): Promise<void> {
  await expect(
    database.transaction(async (trx) => {
      await fn(trx as unknown as DbTx);
      throw new Rollback('intentional rollback');
    }),
  ).rejects.toThrow(Rollback);
}

export function makeMovementService(database: Database): MovementService {
  const { dbService, eventStore, idempotency } = buildWiring(database);
  return new MovementService(dbService, eventStore, idempotency);
}
