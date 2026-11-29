import { DbService } from '@app/db';
import { wmsSchema } from '../../../inventory/schema/inventory.schema';
import { ProductSellableQuantityService } from '../../../inventory/product-sellable-quantity/services/product-sellable-quantity.service';
import { UnifiedReservationService } from '../../../inventory/shared/services/unified-reservation.service';
import { FulfillmentInvariantService } from '../../services/fulfillment-invariant.service';
import { FulfillmentProgressService } from '../../services/fulfillment-progress.service';
import { ShipmentReservationService } from '../../services/shipment-reservation.service';
import { StockAllocationSettler } from '../allocation-settler';

/**
 * 원장(`StockEventStore`)에 넘길 진짜 배정 맞추기 — 운영 배선(StockAllocationModule)처럼 예약 서비스를 따로 세운다.
 * 손으로 조립하는 통합 스펙·하네스가 쓴다. 이미 예약 서비스를 세운 배선은 그것으로 `new StockAllocationSettler(…)` 를 만든다.
 */
export function allocationSettlerFor(
  dbService: DbService<typeof wmsSchema>,
  sellable: ProductSellableQuantityService,
): StockAllocationSettler {
  const unified = new UnifiedReservationService(dbService, sellable);
  return new StockAllocationSettler(
    new ShipmentReservationService(
      dbService,
      unified,
      new FulfillmentProgressService(),
      new FulfillmentInvariantService(),
    ),
    unified,
  );
}
