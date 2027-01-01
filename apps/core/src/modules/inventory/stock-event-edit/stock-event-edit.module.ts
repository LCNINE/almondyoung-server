import { Module } from '@nestjs/common';
import { StockRemovalModule } from '../../fulfillment/stock-removal/stock-removal.module';
import { CoreInventoryModule } from '../core/inventory.module';
import { InboundModule } from '../inbound/inbound.module';
import { ProcurementModule } from '../procurement/procurement.module';
import { StockProjectionModule } from '../stock-projection/stock-projection.module';
import { StockEventEditController } from './stock-event-edit.controller';
import { StockEventEditManager } from './stock-event-edit.manager';
import { StockEventEditReader } from './stock-event-edit.reader';

@Module({
  imports: [CoreInventoryModule, InboundModule, ProcurementModule, StockProjectionModule, StockRemovalModule],
  controllers: [StockEventEditController],
  providers: [StockEventEditReader, StockEventEditManager],
})
export class StockEventEditModule {}
