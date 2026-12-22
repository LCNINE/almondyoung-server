import type { LabelItemChange, LabelState } from './waybillLabel';

export interface SimpleOutboundLineProgress {
  shipmentLineId: string;
  skuId: string;
  qty: number;
  pickedQty: number;
  inspectedQty: number;
}

export interface SimpleOutboundState {
  shipmentId: string;
  workItemStatus: string;
  status: 'in_progress' | 'shipped';
  dispatchAttemptId: string | null;
  lines: SimpleOutboundLineProgress[];
}

/** 줄의 배정 위치 하나 — 송장 품목 줄과 같은 순서(로케이션 코드 순, core A5) */
export interface ShipmentLineAllocation {
  sourceLocationId: string;
  locationCode: string;
  qty: number;
  /** 이 위치에 귀속된 집은 수량(서버 귀속 그대로). 옛 core 에는 없다 */
  pickedQty?: number;
}

export interface ShipmentByWaybillLine {
  shipmentLineId: string;
  skuId: string;
  skuCode: string;
  skuName: string;
  /** 이 SKU 에 등록된 바코드 — 찍은 바코드의 상품 이름을 응답 없이 알아본다. 옛 core 면 없다 */
  barcodes?: string[];
  imageFileIds?: string[];
  qty: number;
  pickedQty: number;
  inspectedQty: number;
  /** core A5(스테이션 UI PR A)부터 싣는다 — 옛 core 면 없다. 결품 보고의 줄 버전 */
  lineVersion?: number;
  /** core A5 부터. 시작 안 된 배치·작업 항목 없음이면 [] */
  allocations?: ShipmentLineAllocation[];
}

/** 결품 보고(POST shipments/:id/short-picks)에 보낼 버전들(core A5). 스캔마다 낡으므로 보내기 직전에 다시 조회한다 */
export interface ShortPickContext {
  workItemLeaseVersion: number;
  sessionId: string;
  sessionVersion: number;
  manifestVersion: number;
}

export interface WithdrawalRemoval {
  shipmentLineId: string;
  skuId: string;
  skuCode: string;
  skuName: string;
  sourceLocationId: string;
  locationCode: string;
  boxQty: number;
  cartQty: number;
}

export interface SplitShare {
  /** 이 상자에 담긴 수량 */
  boxQty: number;
  /** 나눈 상자들(이미 나간 상자 포함)의 수량 합 */
  orderQty: number;
  /** 만든 순서로 매긴 번호(1부터) */
  boxNo: number;
  boxCount: number;
}

export interface ShipmentByWaybill {
  warehouseId?: string;
  outboundContract?: 'legacy' | 'location';
  shipmentId: string;
  trackingNo: string;
  carrier: string;
  waybillStatus: string;
  shipmentStatus: string;
  /** recovery_required 의 사유(core 가 실을 때만). 부분 취소 대기는 CANCEL_REPLAN_PENDING */
  recoveryCode?: string | null;
  /** 부분 취소를 기다리는 박스면 줄마다 취소될 수량(core 가 실을 때만) */
  pendingCancellation?: Array<{ shipmentLineId: string; qty: number }> | null;
  batchId: string | null;
  workItemId: string | null;
  workItemStatus: string | null;
  recipientMasked: string;
  lines: ShipmentByWaybillLine[];
  labelState: LabelState | null;
  labelChanges: LabelItemChange[];
  labelIssue: string | null;
  removals: WithdrawalRemoval[];
  exitTo: 'draft' | 'canceled' | null;
  /** 배송메모(core A5). 없으면 null, 옛 core 면 필드가 없다 */
  deliveryNote?: string | null;
  /** 받는 분 주소·연락처의 가린 값. 스냅샷에 없으면 null, 옛 core 면 필드가 없다 */
  recipientAddressMasked?: string | null;
  recipientPhoneMasked?: string | null;
  /** 상자에 담긴 주문들의 금액 합. 모르면 null, 옛 core 면 필드가 없다 */
  orderAmount?: number | null;
  /** 위탁 업체(3pl) 박스면 그 화주 이름. 자사 박스는 null, 옛 core 면 필드가 없다 */
  ownerName?: string | null;
  /** 나눈 상자면 묶음 안의 이 상자 번호와 수량. 나누지 않은 상자는 null, 옛 core 면 필드가 없다 */
  split?: SplitShare | null;
  /** 결품 보고 버전(core A5). 활성 작업 항목과 active 세션이 둘 다 있을 때만 값이 있다 */
  shortPickContext?: ShortPickContext | null;
}

export interface OutboundBatchSummary {
  id: string;
  batchNumber: string;
  name: string;
  status: string;
  /** 상자마다 줄 수를 더한 값 — 상자 수가 아니다 */
  totalItems: number;
  /** 빠진 상자를 뺀 상자 수. 옛 core 면 없다 */
  totalBoxes?: number;
  totalQty: number;
  /** 「작업 시작」을 누른 시각. null 이면 아직 시작 전이다. */
  startedAt: string | null;
  /** 이 배치에서 빼는 중인 박스 수 — 배치 카드의 «빠지는 중 N». */
  withdrawingItems: number;
  createdAt?: string;
}

export interface SimpleOutboundScanInput {
  shipmentId: string;
  barcode: string;
  quantity: number;
  idempotencyKey: string;
}

export interface ForceSimpleOutboundInput {
  shipmentId: string;
  reason: string;
  idempotencyKey: string;
}

export interface ResetSimpleOutboundInput {
  shipmentId: string;
  idempotencyKey: string;
}

export interface OutboundSourceLine {
  shipmentLineId: string;
  skuId: string;
  sourceLocationId: string;
  sourceLocationCode: string;
  allocatedQty: number;
  pickedQty: number;
  remainingQty: number;
}
export interface LocationOutboundState extends SimpleOutboundState {
  warehouseId: string;
  sources: OutboundSourceLine[];
}

export type StationWaybillCommand = 'void' | 'recall';

export interface StationWaybillInput {
  trackingNo: string;
  warehouseId: string;
  idempotencyKey: string;
}

export interface StationWaybillResult {
  trackingNo: string;
  recipientMasked: string;
}
