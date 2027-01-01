// src/lib/types/dto/orders.ts
// 주문 관련 DTO 타입 정의

import type { UUID } from './common';
import type { OrderWork } from '@/lib/api/domains/orders/order-work-view.client';
import type {
  FulfillmentOperationStatus,
  PreparationBucket,
  PreparationKind,
} from './fulfillment';
import type { SalesChannelSite } from '@/lib/api/domains/sales-channel/vocabulary';

// ===== 매칭 타입 re-export (lib/types/dto/matching.ts로 이전됨) =====
export type {
  MatchingStatus,
  MatchingStrategy,
  MatchingPriority,
  StockPolicyDto,
  SkuMappingDto,
  OptionMappingDto,
  ResolveMatchingDto,
  ResolveOptionMatchingDto,
  SetMatchingPriorityDto,
  ChangeStrategyDto,
  SelectedOptionDto,
  VariantSkuLookupDto,
  MatchingDto,
  MatchingsQuery,
  MatchingsResponseDto,
  OrderLineMatchedSku,
  OrderLineDto,
  OrderLinesResponseDto,
  OrderLinesQuery,
  VariantMatchingDto,
  VariantSkuLookupResponseDto,
  ResolveMatchingResponseDto,
  SetMatchingPriorityResponseDto,
  ChangeStrategyResponseDto,
  UpdateStockPolicyResponseDto,
  UpsertMatchingDto,
  MasterMatchingStatsDto,
} from './matching';

// ===== 공통 타입 =====
/** WMS 실제 enum 값과 일치 */
export type SalesOrderStatus =
  | 'pending'
  | 'confirmed'
  | 'processing'
  | 'shipped'
  | 'delivered'
  | 'cancelled'
  | 'timeout';
export type FulfillmentStatus = 'created' | 'shipped' | 'canceled';
export type LegacyPurchaseOrderStatus =
  | 'created'
  | 'confirmed'
  | 'shipped'
  | 'delivered'
  | 'canceled';
export type InvoiceStatus = 'created' | 'shipped' | 'canceled';

// ===== 판매 주문 =====
/** core `CreateSalesOrderDto` 중 관리자 입력이 쓰는 칸 */
export interface CreateSalesOrderLineDto {
  variantId: string;
  productName?: string;
  quantity: number;
  unitPrice?: number;
  totalPrice?: number;
}

export interface CreateSalesOrderDto {
  channelOrderId: string;
  salesChannel: SalesChannelSite;
  displayOrderNo?: string;
  customer?: { id?: string; name?: string; email?: string; phone?: string };
  shippingAddress: {
    recipientName: string;
    phone: string;
    postalCode: string;
    roadAddress: string;
    detailAddress: string;
    deliveryNote?: string;
    personalCustomsCode?: string;
  };
  lines: CreateSalesOrderLineDto[];
  totalAmount?: number;
  shippingFee?: number;
  memo?: string;
  orderDate?: string;
  manualVendorId?: string;
  manualInputBatchId?: string;
}

export interface CreateSalesOrderResponseDto {
  id: string;
  channelOrderId: string;
  status: string;
}

export interface SalesOrderDto {
  id: string;
  status: SalesOrderStatus;
  salesChannel: OrderSalesChannel;
  channelOrderId: string;
  /** 고객에게 보여주는 주문번호(Medusa display_id 등). 채널이 안 주면 null → channelOrderId 가 곧 고객 주문번호. */
  displayOrderNo?: string | null;
  /** 수기 주문의 판매처 */
  manualVendorId?: string | null;
  manualVendorName?: string | null;
  manualInputBatchId?: string | null;
  /** 주문한 회원의 user-service UUID. 비-로그인 외부채널 주문은 null. */
  customerId?: string | null;
  /** 배송지에 적힌 이름. 회원 이름과 다를 수 있어 «주문자» 로 읽으면 안 된다. */
  customerName: string | null;
  customerEmail: string | null;
  customerPhone: string | null;
  /** Core json 칼럼: 정상 객체 외에 레거시 JSON 스칼라 문자열도 응답 가능하다. */
  shippingAddress: Record<string, unknown> | string | null;
  shippingAddressHash: string | null;
  totalAmount: number | null;
  shippingFee: number;
  memo?: string | null;
  mergeGroupId: string | null;
  isMerged: boolean;
  orderDate: Date;
  walletIntentId?: string | null;
  /** 출고 단계 — core 가 정해 싣는다. 읽을 땐 toShipmentPhase 로 좁힌다(옛 응답엔 없다) */
  shipmentPhase?: string;
  /** 상세 조회에만 싣는다(판매주문당 많아야 하나). 옛 응답엔 없다 */
  fulfillmentOrder?: { id: string; status: string } | null;
  /** 목록을 include=detail 로 부를 때만 싣는다 — 채널 취소 요청 최신 1건 */
  cancelRequest?: unknown;
  /** 목록을 include=detail 로 부를 때만 싣는다 — 환불 링크(상세 businessTimeline 의 환불 링크와 같은 모양) */
  refundLinks?: SalesOrderBusinessTimelineItemDto[];
  /** 상세 조회에만 싣는다 — 창고(출고주문에 들어감)·인쇄·디지털 라인 수. 옛 응답엔 없다 */
  lineRouteCounts?: { warehouse: number; outsourced: number; digital: number };
  lines: {
    id?: string;
    variantId: string;
    matchingResolved?: boolean;
    productName?: string;
    quantity: number;
    unitPrice?: number;
    totalPrice?: number;
    /** Core가 만든 추가 발송 줄이면 원주문 재발송 대상으로 다시 고를 수 없다. */
    extraSendReason?: string | null;
    /** 교환으로 만든 줄도 원주문 재발송 대상에서 제외한다. */
    exchangeReturnLineId?: string | null;
    /** 아몬드템플릿 인쇄 라인이면 디자인 id */
    almondDesignId?: string | null;
    /** 현장에서 상자가 빠지기를 기다리는 취소 수량. 상세 또는 include=detail 목록에만 있다 */
    warehouseCancelPendingQty?: number;
  }[];
  businessTimeline?: SalesOrderBusinessTimelineItemDto[];
  createdAt: string;
  updatedAt: string;
}

export interface BusinessLinkReferenceDto {
  type: string;
  id: string | null;
  externalRef: string | null;
}

export interface SalesOrderBusinessTimelineItemDto {
  id: string;
  relationName: string;
  direction: 'outbound' | 'inbound';
  source: BusinessLinkReferenceDto;
  target: BusinessLinkReferenceDto;
  linkedEntity: BusinessLinkReferenceDto;
  metadata: Record<string, unknown>;
  occurredAt: string;
  createdAt: string;
}

export interface SalesOrderShipmentOperationDto {
  operationId: string;
  type: string;
  status: FulfillmentOperationStatus;
  shipmentIds: string[];
  fulfillmentOrderId: string | null;
  otherOrdersInBox: boolean;
  reasonCode: string | null;
  reason: string | null;
  requestChannel: string | null;
  note: string | null;
  operatorId: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface SalesOrderShipmentOperationsDto {
  salesOrderId: string;
  items: SalesOrderShipmentOperationDto[];
}

export interface CreateBusinessLinkDto {
  relationName: string;
  source?: {
    type: string;
    id?: string;
    externalRef?: string;
  };
  target: {
    type: string;
    id?: string;
    externalRef?: string;
  };
  occurredAt?: string;
  metadata?: Record<string, unknown>;
}

export interface OrderSalesChannel {
  id: string;
  type: string;
  name: string;
}

export type OrderKeywordScope = 'full' | 'order-product';

export interface SalesOrdersResponseDto {
  data: SalesOrderDto[];
  total: number;
  /** 통합검색에서 서버가 실제로 검사한 범위. 이전 Core 응답에는 없다. */
  keywordScope?: OrderKeywordScope;
  /** 필터 결과 전체 상품 라인 수 (전 페이지 합계) */
  lineTotal?: number;
  page: number;
  limit: number;
  totalPages: number;
  /** include=work 일 때만 — 이 페이지 주문들의 상자 정보 */
  works?: OrderWork[];
  /** include=work 의 부가 정보만 읽지 못했을 때 주문 결과는 유지한다. */
  workReadError?: boolean;
}

// ===== 아웃바운드 배치 =====
export interface CreateOutboundBatchDto {
  warehouseId: string;
  pickingMethod: 'individual' | 'wave' | 'batch';
  name: string;
  scheduledPickingAt?: string;
}

export interface OutboundBatchDto {
  id: string;
  warehouseId: string;
  pickingMethod: 'individual' | 'wave' | 'batch';
  name: string;
  status: 'created' | 'picking_started' | 'completed' | 'canceled';
  fulfillmentOrders: string[];
  scheduledPickingAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateOutboundBatchResponseDto {
  id: string;
  warehouseId: string;
  pickingMethod: 'individual' | 'wave' | 'batch';
  name: string;
  status: 'created';
  fulfillmentOrders: string[];
  scheduledPickingAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface OutboundBatchesResponseDto {
  data: OutboundBatchDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

// ===== Fulfillment =====
export interface FulfillmentLineDto {
  skuId: string;
  quantity: number;
  reserved: number;
}

export interface FulfillmentDto {
  id: string;
  salesOrderId: string;
  warehouseId: string;
  status: FulfillmentStatus;
  shippingAddress: string;
  lines: FulfillmentLineDto[];
  createdAt: string;
}

export interface CreateFulfillmentDto {
  salesOrderId: string;
  warehouseId: string;
  ownerId: string;
  shippingAddress: string;
  lines: Array<{
    skuId: string;
    quantity: number;
  }>;
}

export interface FulfillmentsResponseDto {
  data: FulfillmentDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

// ===== 발주 (레거시 — 통합 서버 이전 전 WMS API 스펙, 신규 코드는 inventory.ts의 PurchaseOrderDto 사용) =====
export interface LegacyPurchaseOrderLineDto {
  skuId: string;
  quantity: number;
  unitPrice: number;
}

export interface CreatePurchaseOrderDto {
  type: 'domestic' | 'foreign';
  supplierId: string;
  expectedArrival?: string;
  destinationWarehouseId: string;
  lines: LegacyPurchaseOrderLineDto[];
}

export interface CreatePurchaseOrderLineDto {
  skuId: string;
  quantity: number;
  unitPrice: number;
}

export interface CreatePurchaseOrderResponseDto {
  id: string;
  type: 'domestic' | 'foreign';
  supplierId: string;
  expectedArrival?: string;
  destinationWarehouseId: string;
  status: 'created';
  lines: LegacyPurchaseOrderLineDto[];
  createdAt: string;
  updatedAt: string;
}

export interface LegacyPurchaseOrderDto {
  id: string;
  type: 'domestic' | 'foreign';
  supplierId: string;
  expectedArrival?: string;
  destinationWarehouseId: string;
  status: LegacyPurchaseOrderStatus;
  lines: LegacyPurchaseOrderLineDto[];
  createdAt: string;
  updatedAt: string;
}

export interface LegacyPurchaseOrdersResponseDto {
  data: LegacyPurchaseOrderDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

// ===== 인보이스 =====
export interface InvoiceItemDto {
  skuId: string;
  quantity: number;
  unitPrice: number;
}

export interface CreateInvoiceDto {
  orderId: string;
  warehouseId: string;
  items: InvoiceItemDto[];
}

export interface InvoiceDto {
  id: string;
  orderId: string;
  warehouseId: string;
  status: InvoiceStatus;
  items: InvoiceItemDto[];
  totalAmount: number;
  trackingNumber?: string;
  shippingDate?: string;
  createdAt: string;
  updatedAt: string;
}

export interface InvoicesResponseDto {
  data: InvoiceDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

// ===== 누락된 타입들 추가 =====
export interface UpdateSalesOrderDto {
  processedAt?: string;
  memo?: string;
  /** 보고 있던 메모. 그 사이 바뀌었으면 서버가 409 로 거절한다 */
  expectedMemo?: string;
}

export interface UpdateSalesOrderResponseDto {
  id: string;
  status: SalesOrderStatus;
}

export interface ConfirmSalesOrderResponseDto {
  id: string;
  status: 'confirmed';
}

export interface CancelSalesOrderLineDto {
  salesOrderLineId: string;
  quantity: number;
}

export interface CancelSalesOrderDto {
  lines?: CancelSalesOrderLineDto[];
  reasonCode?: string;
  reasonDetail?: string;
  cancelledBy?: string;
  /** 고객 요청 취소일 때 고객이 요청한 경로 */
  requestChannel?: string;
  alreadyRefundedAmount?: number;
}

export interface CancelSalesOrderResponseDto {
  id: string;
  status: 'cancelled';
}

export interface MergeSalesOrdersDto {
  orderIds: string[];
  targetOrderId?: string;
}

export interface MergeSalesOrdersResponseDto {
  mergedOrderId: string;
  mergedOrderIds: string[];
}

// ===== Fulfillment Order 관련 =====
export interface CreateFulfillmentOrderDto {
  orderId: string;
  warehouseId: string;
  priority?: number;
}

export interface CreateFulfillmentOrderResponse {
  id: string;
  status: 'created';
}

export interface DeleteFulfillmentOrderResponse {
  id: string;
  status: 'deleted';
}

export interface UpdatePriorityDto {
  priority: number;
}

export interface UpdatePriorityResponse {
  id: string;
  priority: number;
}

export interface AllocateInventoryDto {
  skuId: string;
  quantity: number;
  locationId?: string;
}

export interface AllocateInventoryResponse {
  id: string;
  allocatedQuantity: number;
}

// ===== 주문 통계 =====
export interface DailyOrderStatusDto {
  range: { from: string; to: string };
  series: Array<{
    bucket: string;
    pending: number;
    preparing: number;
    shipping: number;
    delivered: number;
    /** 외부(셀메이트 등)에서 출고·배송완료 처리된 주문 — 준비중·배송중·배송완료에는 세지 않는다 */
    externalShipped: number;
    cancelled: number;
    /** 줄이 전부 디지털인 주문(다운로드 대기·가능·완료) */
    digital: number;
    /** 그날(KST) 접수된 반품 예정 기록 수(K8 PR 10) */
    return: number;
    total: number;
  }>;
}

export interface OrderStatsDto {
  todayCount: number;
  outboundRequested: number;
  directShip: number;
  cannotShip: number;
  partialOutbound: number;
  waitingMatching: number;
  outboundComplete: number;
}

// ===== 쿼리 타입들 =====
/** WMS SalesOrderFilterDto와 일치 */
export type OrderTypeGroup = 'all' | 'pending' | 'unmatched' | 'direct';
export type OrderKeywordType =
  | 'all'
  | 'orderNo'
  | 'receiver'
  | 'phone'
  | 'product'
  | 'trackingNo';
export type OrderSecondaryKeywordType = Extract<
  OrderKeywordType,
  'orderNo' | 'product' | 'trackingNo'
>;

export interface SalesOrdersQuery {
  /** 없으면 최신순 */
  sort?: 'newest' | 'oldest';
  status?: SalesOrderStatus;
  channels?: string[];
  manualVendorId?: string;
  manualInputBatchId?: string;
  /** 송장 출력 표 한 줄(분류 또는 all)의 상자에 든 주문만. 나머지 넷은 송장 출력 화면의 검색 조건 */
  preparationWarehouseId?: string;
  preparationRow?: PreparationBucket | 'all';
  preparationOrderedFrom?: string;
  preparationOrderedTo?: string;
  preparationChannels?: string[];
  preparationHolders?: string[];
  preparationKind?: PreparationKind;
  preparationShipmentIds?: string[];
  /** 이 결제(wallet intent)들의 주문만 */
  walletIntentIds?: string[];
  startDate?: string;
  endDate?: string;
  /** 구분 (재고/매칭 상태) — 서버측 필터 */
  typeGroup?: OrderTypeGroup;
  /** 취소/타임아웃 제외 (typeGroup='all'일 때) */
  excludeTerminal?: boolean;
  /** 환불 실패/수동처리 주문만 */
  refundIssueOnly?: boolean;
  /** 직배 주문 중 아직 송장이 안 들어온 것만 (typeGroup='direct'일 때) */
  directAwaitingInvoice?: boolean;
  unshippedOnly?: boolean;
  missingWaybillOnly?: boolean;
  csExactOrderNoFirst?: boolean;
  keyword?: string;
  keywordType?: OrderKeywordType;
  secondaryKeyword?: string;
  secondaryKeywordType?: OrderSecondaryKeywordType;
  limit?: number;
  offset?: number;
  /** 함께 실을 값(쉼표 목록). detail: 취소 요청·환불 링크·현장 취소 대기 수량, work: 상자 정보 */
  include?: string;
}
