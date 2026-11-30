import { Module } from '@nestjs/common';
import { InboundReservationRelease } from '../../inventory/inbound/kernel/inbound-reservation-release.port';
import { StockRemovalReservations } from './stock-removal-reservations';

// 입고(InboundModule)가 재고를 뺄 때 쓰는 출고 쪽 구현(잃는 주문 미리보기)만 내보낸다. 재고 모듈은 FulfillmentModule 을 물 수 없어
// 여기서 세운다. 미리보기는 읽기만 하고 의존이 없다(전역 DbService 도 쓰지 않는다 — 부르는 쪽 트랜잭션을 받는다).
@Module({
  providers: [{ provide: InboundReservationRelease, useClass: StockRemovalReservations }],
  exports: [InboundReservationRelease],
})
export class StockRemovalModule {}
