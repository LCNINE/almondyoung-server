import { Module } from '@nestjs/common';
import { EventsModule } from '@app/events';
import { INVENTORY_STREAM } from '@packages/event-contracts';
import { CoreInventoryModule } from './core/inventory.module';
import { InboundModule } from './inbound/inbound.module';
import { InboundShipmentModule } from './inbound-shipment/inbound-shipment.module';
import { ProcurementModule } from './procurement/procurement.module';
import { MovementModule } from './movement/movement.module';
import { StocktakingModule } from './stocktaking/stocktaking.module';
import { SuppliersModule } from './suppliers/suppliers.module';
import { SharedModule } from './shared/shared.module';
import { WarehouseModule } from './warehouse/warehouse.module';
import { DeliveryProfileModule } from './delivery-profile/delivery-profile.module';
import { InventoryLabelsModule } from './labels/inventory-labels.module';
import { LabelQueueModule } from './label-queue/label-queue.module';
import { SkuFieldCaptureModule } from './sku-field-capture/sku-field-capture.module';
import { SkuGroupModule } from './sku-group/sku-group.module';
import { StockProjectionModule } from './stock-projection/stock-projection.module';
import { StockEventEditModule } from './stock-event-edit/stock-event-edit.module';
import { StockValuationModule } from './stock-valuation/stock-valuation.module';
import { SkuCatalogModule } from './sku-catalog/sku-catalog.module';
import { ProductSellableQuantityModule } from './product-sellable-quantity/product-sellable-quantity.module';
import { WarehouseTransferModule } from './warehouse-transfer/warehouse-transfer.module';
import { ReplenishmentModule } from './replenishment/replenishment.module';
import { Sku3dModelsModule } from './sku-3d-models/sku-3d-models.module';
import { Sku3dWorkshopModule } from './sku-3d-workshop/sku-3d-workshop.module';

@Module({
  imports: [
    EventsModule.forApp({
      publishes: [INVENTORY_STREAM],
      serviceName: 'almondyoung',
      enableDLQ: true,
    }),
    SharedModule,
    CoreInventoryModule,
    WarehouseModule,
    DeliveryProfileModule,
    SkuFieldCaptureModule,
    InventoryLabelsModule,
    LabelQueueModule,
    Sku3dModelsModule,
    Sku3dWorkshopModule,
    SkuGroupModule,
    StockProjectionModule,
    StockEventEditModule,
    StockValuationModule,
    ProductSellableQuantityModule,
    SkuCatalogModule,
    WarehouseTransferModule,
    InboundModule,
    InboundShipmentModule,
    ProcurementModule,
    ReplenishmentModule,
    MovementModule,
    StocktakingModule,
    SuppliersModule,
  ],
  exports: [
    CoreInventoryModule,
    WarehouseModule,
    DeliveryProfileModule,
    SkuGroupModule,
    StockProjectionModule,
    ProductSellableQuantityModule,
    SkuCatalogModule,
    WarehouseTransferModule,
    SharedModule,
  ],
})
export class InventoryModule {}
