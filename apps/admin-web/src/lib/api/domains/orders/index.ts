// src/lib/api/domains/orders/index.ts
// Orders 도메인 통합 클라이언트

import { salesOrders } from './sales-orders.client';
import { fulfillmentOrder } from './fulfillment-order.client';
import { fulfillmentsClient } from './fulfillments.client';
import { pickingClient } from './picking.client';
import { inspectionClient } from './inspection.client';
import { outboundBatchesClient } from './outbound-batches.client';
import { outboundPreparationClient } from './outbound-preparation.client';
import { directShipClient } from './direct-ship.client';
import { consolidationClient } from './consolidation.client';
import { locationOptimizationClient } from './location-optimization.client';
import { matchingClient } from '../matching/matching.client';
import { waybillsClient } from './waybills.client';
import { salesOrderAmendmentsClient } from './sales-order-amendments.client';
import { deliveryMessagesClient } from './delivery-messages.client';
import { sellmateWaybillsClient } from './sellmate-waybills.client';
import { orderProgressClient } from './order-progress.client';
import { orderStepsClient } from './order-steps.client';

export const orders = {
  salesOrders,
  fulfillmentOrder,
  fulfillments: fulfillmentsClient,
  picking: pickingClient,
  inspection: inspectionClient,
  outboundBatches: outboundBatchesClient,
  outboundPreparation: outboundPreparationClient,
  directShip: directShipClient,
  consolidation: consolidationClient,
  locationOptimization: locationOptimizationClient,
  matching: matchingClient,
  waybills: waybillsClient,
  amendments: salesOrderAmendmentsClient,
  progress: orderProgressClient,
  steps: orderStepsClient,
  deliveryMessages: deliveryMessagesClient,
  sellmateWaybills: sellmateWaybillsClient,
};

export { salesOrders } from './sales-orders.client';
export { fulfillmentOrder } from './fulfillment-order.client';
export { fulfillmentsClient } from './fulfillments.client';
export { pickingClient } from './picking.client';
export { inspectionClient } from './inspection.client';
export { outboundBatchesClient } from './outbound-batches.client';
export { outboundPreparationClient } from './outbound-preparation.client';
export { directShipClient } from './direct-ship.client';
export { consolidationClient } from './consolidation.client';
export { locationOptimizationClient } from './location-optimization.client';
export { waybillsClient } from './waybills.client';
export { salesOrderAmendmentsClient } from './sales-order-amendments.client';
export { orderProgressClient } from './order-progress.client';
export { orderStepsClient } from './order-steps.client';
