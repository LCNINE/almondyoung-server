'use client';

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import type { AllocationTier } from '@/lib/types/dto/fulfillment';
import type {
  CompositionItemView,
  CompositionSource,
} from '@/lib/types/dto/line-composition';
import type {
  MatchingStatus,
  MatchingStrategy,
  OrderLineMatchedSku,
} from '@/lib/types/dto/matching';
import { client } from '../../client';

export type WorkTier = AllocationTier | 'mixed';

export interface WorkLine {
  salesOrderLineId: string;
  canceledQty: number;
  matchingId: string | null;
  matchingStatus: MatchingStatus | null;
  matchingStrategy: MatchingStrategy | null;
  matchedSkus: OrderLineMatchedSku[];
  compositionSource: CompositionSource | null;
  composition: CompositionItemView[];
  /** 굳힌 라인은 그 구성, 아니면 지금 상품매칭. 재고는 출고주문 창고의 정상 재고 */
  items: (CompositionItemView & { stockQty: number | null })[];
  allocationTier: WorkTier | null;
}

export interface WorkBoxLine {
  shipmentLineId: string;
  lineVersion: number;
  salesOrderLineId: string | null;
  skuId: string;
  qty: number;
  reservedQty: number;
  allocationTier: WorkTier | null;
}

export interface WorkBox {
  shipmentId: string;
  status: string;
  /** 오래된 Core 응답에는 없다. */
  shippedAt?: string | null;
  supplierBox: boolean;
  /** 입점사 상자면 그 입점사 이름 */
  supplierName: string | null;
  /** 발송 보류 중이면 풀리는 시각. 무기한은 9999-12-31 */
  shipHoldUntil: string | null;
  manifestVersion: number;
  otherOrders: boolean;
  /** 상자에 줄이 든 주문 전부. 이 주문 포함 */
  orderIds: string[];
  totalQty: number;
  inBatch: boolean;
  waybill: {
    id: string;
    trackingNo: string | null;
    carrier: string;
    status: string;
  } | null;
  dispatchAttemptId: string | null;
  lines: WorkBoxLine[];
}

export type CsRecordType =
  | 'consult'
  | 'address'
  | 'order_edit'
  | 'product_change'
  | 'cancel_before'
  | 'cancel_after'
  | 'soldout'
  | 'return'
  | 'exchange'
  | 'waybill_change';

export interface CsRecord {
  key: string;
  type: CsRecordType;
  done: boolean;
  /** 한 줄에만 걸린 기록이면 그 줄 */
  salesOrderLineId: string | null;
  /** 일부 상자에만 걸린 기록이면 그 상자들 */
  shipmentIds: string[] | null;
  at: string;
  actorId: string | null;
  /** 송장변경이면 옛 번호 → 새 번호. 옛 응답엔 없다 */
  note?: string | null;
}

export interface OrderWork {
  salesOrderId: string;
  /** 수기 주문의 판매처 이름. 옛 응답엔 없다 */
  manualVendorName?: string | null;
  fulfillmentOrderId: string | null;
  warehouseId: string | null;
  warehouseName: string | null;
  lines: WorkLine[];
  boxes: WorkBox[];
  csRecords: CsRecord[];
  /** 송장번호 업로드로 올린 송장. 옛 응답엔 없다 */
  uploadedWaybills?: {
    /** 정정 대상 id. 옛 응답엔 없다 */
    id?: string;
    carrier: string;
    trackingNo: string;
    trackingUrl: string | null;
  }[];
}

export const orderWorkViewClient = {
  batch: async (salesOrderIds: string[]): Promise<OrderWork[]> => {
    const response = await client.post<{ orders: OrderWork[] }>(
      `${ALMONDYOUNG_API_BASE_URL}/sales-orders/work-view`,
      { salesOrderIds }
    );

    return response.data.orders;
  },
};
