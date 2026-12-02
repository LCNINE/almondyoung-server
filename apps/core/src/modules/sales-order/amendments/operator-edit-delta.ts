import type { AllocationTier } from '../../fulfillment/stock-allocation/allocate';
import type { Carrier } from '../../order-edit/order-edit.types';
import type { CompositionItem } from '../../product-matching/line-composition/line-composition';
import type { CancelRequestLine } from '../channel-cancel-request/channel-cancel-request.types';
import type { ExtraSendReason } from '../lines/core-added-line';

/** 배송지 편집이 바꾼 칸 — 이름만 기록한다(값은 개인정보라 담지 않는다) */
export const RECIPIENT_FIELDS = [
  'recipientName',
  'phone',
  'postalCode',
  'roadAddress',
  'detailAddress',
  'deliveryNote',
  'entrancePassword',
] as const;
export type RecipientField = (typeof RECIPIENT_FIELDS)[number];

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
    }
  | {
      type: 'shipment_split';
      sourceShipmentId: string;
      targetShipmentId: string;
      operationId: string;
      moved: { skuId: string; qty: number }[];
    }
  | {
      type: 'direct_delivery';
      sourceShipmentId: string;
      supplierShipmentId: string;
      supplierId: string;
      splitOperationId: string | null;
      takeoverOperationId: string;
      moved: { skuId: string; qty: number }[];
      dispatched: boolean;
    }
  | { type: 'direct_delivery_dispatch'; shipmentId: string; waybillId: string; carrier: Carrier; trackingNo: string }
  | {
      type: 'direct_delivery_return';
      previousShipmentId: string;
      shipmentId: string;
      operationId: string;
      wasHandedOff: boolean;
    }
  | { type: 'recipient'; shipmentIds: string[]; fields: RecipientField[]; operationIds: string[] }
  | {
      type: 'shipment_consolidation';
      operationId: string;
      operationStatus: 'pending' | 'completed';
      sourceShipmentIds: string[];
      targetShipmentId: string | null;
    }
  // 보낼 것 더하기 — 더한 0원 줄과 그 줄을 담은 새 상자. 받는 분(주소)은 담지 않는다
  | {
      type: 'extra_send';
      reason: ExtraSendReason;
      lines: { salesOrderLineId: string; resendOfLineId: string | null; variantId: string; quantity: number }[];
      fulfillmentOrderId: string;
      shipmentId: string;
    }
  // 취소 기록은 두 갈래 모두 커널의 줄 모양 — 자사몰은 커널의 요청 행, 수기 주문은 관문 행
  | CancelRequestLine;

export type OperatorEditDeltaType = OperatorEditDelta['type'];

export interface AmendmentLink {
  targetType: string;
  targetId: string;
  relationName: string;
}
