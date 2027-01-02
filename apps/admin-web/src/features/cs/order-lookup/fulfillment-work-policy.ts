import { canRecallShipment } from '@/lib/services/orders';
import type { ShipmentAdminDetail } from '@/lib/types/dto/fulfillment';
import { showsConsolidationButton } from '@/features/order/fulfillments/detail/consolidation-sheet-model';
import {
  shipmentActionsFor,
  showsWaybillActions,
} from '@/features/order/fulfillments/detail/shipment-owner';
import {
  shownWaybillActions,
  splitWaybills,
} from '@/features/order/fulfillments/detail/waybill-view';
import type { FulfillmentWorkAction } from './order-fulfillment-section';

export function canStartFulfillmentWork(
  action: FulfillmentWorkAction,
  box: ShipmentAdminDetail,
  voidLockedReason: string | null
): boolean {
  if (action === 'split') {
    return (
      shipmentActionsFor(box).includes('split') &&
      box.lines.reduce((total, line) => total + line.qty, 0) > 1
    );
  }

  if (action === 'consolidate') {
    return showsConsolidationButton(box, {
      canConsolidate: true,
      canReopen: true,
    });
  }

  if (action === 'direct_delivery') return box.status === 'draft';

  if (action === 'recall') {
    return canRecallShipment(
      box.status,
      box.dispatchAttempts.map((attempt) => attempt.status)
    );
  }

  const currentWaybill = splitWaybills(box.waybills).current;

  return (
    showsWaybillActions(box) &&
    shownWaybillActions(box.status, currentWaybill).includes('void') &&
    box.waybills.some((waybill) => waybill.status === 'registered') &&
    !voidLockedReason
  );
}
