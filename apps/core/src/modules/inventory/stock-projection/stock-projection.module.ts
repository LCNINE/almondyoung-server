import { Module } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module';
import { CoreInventoryModule } from '../core/inventory.module';
import { WarehouseTransferModule } from '../warehouse-transfer/warehouse-transfer.module';
import { ProcurementModule } from '../procurement/procurement.module';
import { StockProjectionController } from './controllers/stock-projection.controller';
import { StockProjectionService } from './services/stock-projection.service';
import { StockProjectionReader } from './services/stock-projection.reader';
import { StockProjectionManager } from './services/stock-projection.manager';
import { InboundPipelineReader } from './services/inbound-pipeline.reader';
import { ExpectedArrivalsReader } from './services/expected-arrivals.reader';
import { StockEventListReader } from './services/stock-event-list.reader';
import { StockEventEditListReader } from './services/stock-event-edit-list.reader';

@Module({
  // 파이프라인 ③(이동 중 잔량)의 뺄셈은 WarehouseTransferReader 가 소유한다 — 다시 쓰지 않고 빌려온다.
  imports: [SharedModule, CoreInventoryModule, WarehouseTransferModule, ProcurementModule],
  controllers: [StockProjectionController],
  providers: [
    StockProjectionService,
    StockProjectionReader,
    StockProjectionManager,
    InboundPipelineReader,
    ExpectedArrivalsReader,
    StockEventListReader,
    StockEventEditListReader,
  ],
  // 출고 준비가 출고불가 상자의 들어올 예정을 같은 파이프라인으로 읽는다
  exports: [StockProjectionService, InboundPipelineReader, StockEventListReader],
})
export class StockProjectionModule {}
