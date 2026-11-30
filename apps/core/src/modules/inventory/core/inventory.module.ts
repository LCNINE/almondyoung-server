import { WarehouseWorkContextController } from './controllers/warehouse-work-context.controller';
import { DeviceWorkModule } from '../device-work/device-work.module';
import { Module } from '@nestjs/common';
import { SCHEDULE_ROOT } from '@app/shared/schedule/schedule-root';
import { SharedModule } from '../shared/shared.module';
import { StockAllocationModule } from '../../fulfillment/stock-allocation/stock-allocation.module';
import { ProductSellableQuantityModule } from '../product-sellable-quantity/product-sellable-quantity.module';

// Controllers (Phase 3 scope — product-matching is Phase 4)
import { InventoryController } from './controllers/inventory.controller';
import { LocationController } from './controllers/location.controller';
import { SkuManagersController, ManagerSkusController } from './controllers/sku-managers.controller';
import { ReservationController } from './controllers/reservation.controller';
import { ReservationOrderCandidatesReader } from './readers/reservation-order-candidates.reader';
import { ReservationOrderCandidatesService } from './services/reservation-order-candidates.service';
import { FulfillmentOrderReservationsReader } from './readers/fulfillment-order-reservations.reader';
import { FulfillmentOrderReservationsService } from './services/fulfillment-order-reservations.service';
import { HolderController } from './controllers/holder.controller';
import { LedgerReconciliationController } from './controllers/ledger-reconciliation.controller';

// Services
import { StockEventService } from './services/stock-event.service';
import { LocationService } from './services/location.service';
import { InventoryCommandService } from './services/inventory-command.service';
import { InventoryQueryService } from './services/inventory-query.service';
import { SkuManagersService } from './services/sku-managers.service';
import { FifoLocationStrategy, LOCATION_RESOLUTION_STRATEGY } from './services/location-resolution.strategy';
import { LedgerReconciliationService } from './services/ledger-reconciliation.service';
import { FulfillmentReservationReconciliationService } from './services/fulfillment-reservation-reconciliation.service';
import { InventoryIdempotencyService } from './services/inventory-idempotency.service';
import { HolderService } from './services/holder.service';
import { BatchControlledStockGuard } from './services/batch-controlled-stock.guard';

// Repository
import { StockEventStore } from './repositories/stock-event.store';

// Outbox (temporary — moves to Fulfillment BC in Phase 6)

@Module({
  imports: [SCHEDULE_ROOT, SharedModule, ProductSellableQuantityModule, DeviceWorkModule, StockAllocationModule],
  controllers: [
    InventoryController,
    WarehouseWorkContextController,
    LocationController,
    SkuManagersController,
    ManagerSkusController,
    ReservationController,
    HolderController,
    LedgerReconciliationController,
  ],
  providers: [
    StockEventService,
    LocationService,
    StockEventStore,
    InventoryCommandService,
    InventoryQueryService,
    SkuManagersService,
    { provide: LOCATION_RESOLUTION_STRATEGY, useClass: FifoLocationStrategy },
    LedgerReconciliationService,
    FulfillmentReservationReconciliationService,
    ReservationOrderCandidatesReader,
    ReservationOrderCandidatesService,
    FulfillmentOrderReservationsReader,
    FulfillmentOrderReservationsService,
    InventoryIdempotencyService,
    HolderService,
    BatchControlledStockGuard,
  ],
  exports: [
    StockEventService,
    LocationService,
    StockEventStore,
    InventoryCommandService,
    InventoryQueryService,
    SkuManagersService,
    LOCATION_RESOLUTION_STRATEGY,
    HolderService,
    BatchControlledStockGuard,
    InventoryIdempotencyService,
  ],
})
export class CoreInventoryModule {}
