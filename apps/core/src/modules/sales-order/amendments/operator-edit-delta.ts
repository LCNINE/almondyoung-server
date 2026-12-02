import type { AllocationTier } from '../../fulfillment/stock-allocation/allocate';
import type { CompositionItem } from '../../product-matching/line-composition/line-composition';

/**
 * 운영자 편집 기록(sales_order_amendments.deltas)의 델타 합집합. 개인정보(이름·연락처·주소·계좌)는 담지 않는다.
 */
export type OperatorEditDelta =
  | { type: 'allocation_tier'; fulfillmentOrderItemIds: string[]; tier: AllocationTier; changeId: string | null }
  | {
      type: 'line_composition';
      salesOrderLineId: string;
      before: readonly CompositionItem[];
      after: readonly CompositionItem[];
      shipmentIds: readonly string[];
    }
  | {
      type: 'shipment_split_unreserved';
      sourceShipmentId: string;
      targetShipmentId: string;
      operationId: string;
      moved: { skuId: string; qty: number }[];
    };

export type OperatorEditDeltaType = OperatorEditDelta['type'];

export interface AmendmentLink {
  targetType: string;
  targetId: string;
  relationName: string;
}
