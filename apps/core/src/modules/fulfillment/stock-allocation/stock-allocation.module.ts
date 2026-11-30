import { Module } from '@nestjs/common';
import { SharedModule } from '../../inventory/shared/shared.module';
import { StockAllocationPort } from '../../inventory/shared/ports/stock-allocation.port';
import { FulfillmentInvariantService } from '../services/fulfillment-invariant.service';
import { FulfillmentProgressService } from '../services/fulfillment-progress.service';
import { ShipmentReservationService } from '../services/shipment-reservation.service';
import { StockAllocationSettler } from './allocation-settler';

// 원장(재고 모듈)이 배정 맞추기를 부를 때 쓰는 출고 쪽 구현을 내보낸다. 재고 모듈은 FulfillmentModule 을 물 수 없어
// 예약 서비스를 여기서 세운다(ExchangeShipmentModule 과 같은 꼴). FulfillmentModule·ExchangeShipmentModule 도 이 모듈로 Settler 를 받는다.
@Module({
  imports: [SharedModule],
  providers: [
    ShipmentReservationService,
    FulfillmentProgressService,
    FulfillmentInvariantService,
    StockAllocationSettler,
    { provide: StockAllocationPort, useExisting: StockAllocationSettler },
  ],
  exports: [StockAllocationPort, StockAllocationSettler],
})
export class StockAllocationModule {}
