import type { InspectionReason } from './inspectionState';

import type { ReceiptActionBlockReason } from './receiptState';
export interface ExpectedArrivalLine {
  skuId: string;
  skuName: string;
  skuCode: string;
  orderedQty: number;
  receivedQty: number;
  outstandingQty: number;
  expectedArrival: string | null;
  /** 옛 서버는 보내지 않는다. */
  barcode?: string | null;
  /** 옛 서버는 보내지 않는다. */
  imageFileIds?: string[];
  /** 발주 창고의 평소 선반. 옛 서버는 보내지 않는다. */
  usualLocationCode?: string | null;
}

export interface PurchaseOrderArrival {
  source: 'purchase_order';
  documentId: string;
  type: 'domestic' | 'foreign';
  supplier: { id: string; name: string } | null;
  expectedDate: string | null;
  totalOutstandingQuantity: number;
  lines: ExpectedArrivalLine[];
}

/** 중국 등에서 오는 선적 — 상자 입고는 스테이션에서 한다. */
export interface InboundShipmentArrival {
  source: 'inbound_shipment';
  documentId: string;
  name: string;
  expectedDate: string | null;
  totalOutstandingQuantity: number;
  receivedBoxes: number;
  stockBoxes: number;
}

export type ExpectedArrival = PurchaseOrderArrival | InboundShipmentArrival;

export interface ExpectedArrivalsResult {
  warehouseId: string;
  totalDocuments: number;
  totalOutstandingQuantity: number;
  arrivals: ExpectedArrival[];
}

export interface InspectPurchaseOrderInput {
  poId: string;
  warehouseId: string;
  lines: Array<{
    skuId: string;
    countedQty: number;
    reason?: InspectionReason;
  }>;
  idempotencyKey: string;
}

export interface InspectPurchaseOrderResult {
  inspectionId: string;
  poId: string;
  receiptId: string | null;
  extraReceiptId: string | null;
  lines: Array<{
    skuId: string;
    receivedQty: number;
    extraQty: number;
    discrepancy: {
      kind: 'short' | 'over';
      reason: InspectionReason;
      quantity: number;
    } | null;
  }>;
}

export interface CancelPurchaseOrderReceiptInput {
  receiptLineId: string;
  quantity: number;
  /** 창을 연 때의 창고. 옛 서버는 받지 않고 버린다 */
  expectedWarehouseId?: string;
  idempotencyKey: string;
}

export interface CancelPurchaseOrderReceiptResult {
  poId: string;
  skuId: string;
  quantity: number;
  receiptLineId: string;
}

export interface SimpleInboundInput {
  warehouseId: string;
  items: Array<{
    skuId: string;
    quantity: number;
    /** 없으면 입고존에 들어가 적치 대기로 남는다. */
    locationId?: string;
    rememberAsUsual?: boolean;
    memo?: string;
  }>;
  idempotencyKey: string;
}

/** SimpleInboundResponseDto 의 lines[] 한 행 중 적치에 필요한 필드만. */
export interface SimpleInboundLine {
  id: string;
  skuId: string;
  quantity: number;
}

/** SimpleInboundResponseDto — 회차 헤더 필드는 id 로 온다(receiptId 아님). */
export interface SimpleInboundResult {
  id: string;
  lines: SimpleInboundLine[];
}

export interface PutawayInput {
  lineId: string;
  toLocationId: string;
  quantity: number;
  /** 평소 선반이 비어 있으면 이 목적지로 정한다(서버가 비어 있을 때만 채운다). */
  rememberAsUsual?: boolean;
  /** 선반을 어떻게 골랐는지 — 찍음·입력·목록에서 고름. 옛 서버는 무시한다. */
  shelfInput?: ShelfInput;
  idempotencyKey: string;
}

/** 같은 상품의 여러 입고 줄을 한 선반에 넣는다. 다시 보낼 때는 줄 순서까지 같아야 한다. */
export interface PutawayBatchInput {
  lines: Array<{ lineId: string; quantity: number }>;
  toLocationId: string;
  rememberAsUsual?: boolean;
  /** 그 선반에 있던 다른 상품들. 새 선반으로 옮긴 뒤 넣는다 */
  displaced?: Array<{ skuId: string; toLocationId: string; quantity: number }>;
  idempotencyKey: string;
}

export interface UndoPutawayInput {
  /** 되돌릴 묶음 적치들의 멱등 키 */
  putawayKeys: string[];
  idempotencyKey: string;
}

export interface PutawayBatchResult {
  success: boolean;
  usualShelfSet: boolean;
  workLogIds: string[];
}

export type ShelfInput = 'scan' | 'typed' | 'picked';

/** GET /inbound/putaway/today 의 한 줄 */
export interface TodayPutaway {
  workLogId: string;
  at: string;
  lineId: string;
  skuId: string;
  skuName: string;
  skuCode: string;
  quantity: number;
  toLocationId: string;
  toLocationCode: string;
  shelfInput: ShelfInput | null;
  canceled: boolean;
  canCancel: boolean;
}

export interface CancelPutawayInput {
  workLogId: string;
  idempotencyKey: string;
}

export interface CancelInboundInput {
  lineId: string;
  quantity: number;
  /** 창을 연 때의 창고. 옛 서버는 받지 않고 버린다 */
  expectedWarehouseId?: string;
  idempotencyKey: string;
}

/** 입고 직후 화면에 남는 "방금 만든 라인" — 적치·취소의 대상. */
export interface FreshLine {
  canceledQty?: number;
  returnedQty?: number;
  lineId: string;
  skuId: string;
  skuName: string;
  skuCode: string;
  quantity: number;
  /**
   * 지금까지 적치한 누계. boolean 이 아닌 이유는 부분 적치가 가능해졌기 때문이다 —
   * 50개 중 30개만 적치한 라인에 다시 50개를 제안하면 서버가 400 을 낸다.
   */
  putawayDoneQty: number;
}

/** 입고 줄의 출처. 선적 입고는 스테이션 상자 화면에서 받는다(#1239). */
export type ReceiptSource = 'direct' | 'purchase_order' | 'inbound_shipment';

/** GET /inbound/putaway/pending 의 items[] 한 행. */
export interface PutawayPendingItem {
  source: ReceiptSource;
  canPutaway: boolean;
  putawayBlockReason: ReceiptActionBlockReason | null;
  lineId: string;
  skuId: string;
  /** 옛 서버는 보내지 않는다. */
  productName?: string;
  skuName: string;
  skuCode: string;
  pendingQty: number;
  originLocationId: string | null;
  originLocationCode: string | null;
  /** ISO 문자열. */
  receivedAt: string;
  /** 옛 서버는 보내지 않는다. */
  imageFileIds?: string[];
  /** 이 창고의 평소 선반. 옛 서버는 보내지 않는다. */
  usualLocationCode?: string | null;
  /** 옛 서버는 보내지 않는다. */
  barcode?: string | null;
  /** 평소 선반이 비어 있어 이번 적치로 정할 수 있다. 옛 서버는 보내지 않는다. */
  canRememberUsual?: boolean;
  requestedAt?: number;
  respondedAt?: number;
}

export interface PutawayPendingResult {
  /** Opaque continuation token. Absent only on older servers. */
  nextCursor?: string | null;
  total: number;
  /** LIMIT(200)에 걸려 잘렸는지 여부. true 면 백로그가 더 있다. */
  truncated: boolean;
  items: PutawayPendingItem[];
}

/** Actionable sheet snapshot; the detail read revalidates it before submission. */
export interface PutawayTarget {
  lineId: string;
  skuId: string;
  source: ReceiptSource;
  skuName: string;
  skuCode: string;
  pendingQty: number;
  originLocationCode: string;
  originLocationId: string;
}

/** Only an explicit server policy and identifiable origin can open a sheet. */
export function isActionablePutaway(
  item: PutawayPendingItem
): item is PutawayPendingItem & PutawayTarget {
  return (
    item.canPutaway === true &&
    item.putawayBlockReason === null &&
    (item.source === 'direct' ||
      item.source === 'purchase_order' ||
      item.source === 'inbound_shipment') &&
    typeof item.originLocationId === 'string' &&
    item.originLocationId.length > 0 &&
    typeof item.originLocationCode === 'string' &&
    item.originLocationCode.length > 0 &&
    Number.isSafeInteger(item.pendingQty) &&
    item.pendingQty > 0
  );
}
