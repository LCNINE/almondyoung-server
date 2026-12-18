import { permissionNames } from '../auth/permissionNames';
import { ApiError, ConflictError, NetworkError } from './httpClient';

/** 같은 상태 코드라도 화면 문맥에 따라 현장에 필요한 문구가 다르다. */
export type ErrorContext =
  | 'adjust'
  | 'barcode'
  | 'location'
  | 'stocktaking'
  | 'movement'
  | 'inbound'
  | 'inbound-cancel'
  | 'po-receive'
  | 'putaway'
  | 'outbound'
  | 'returns'
  // 되돌림 적치 화면 — 'returns' 와 같되 이 화면에만 맞는 문구를 덧씌운다.
  | 'return-putaway';

/** 관리자가 «기기 확인할 일»에서 버린 작업 — 서버가 그 요청을 다시 받지 않는다 */
export const OPERATION_ABANDONED_MESSAGE =
  '관리자가 이 작업을 버렸어요. 반영되지 않았으니 필요하면 새로 해 주세요.';

export const STOCK_ADJUST_PERMISSION_MESSAGE =
  '재고 조정 권한이 없어요. 관리자에게 요청해 주세요.';

const INBOUND_CANCEL_CONFLICT_MESSAGE =
  '이 재고를 잡은 주문 때문에 취소하지 못했어요. 입고내역에서 다시 열어 확인해 주세요.';

const CONTEXTUAL: Record<ErrorContext, Partial<Record<number, string>>> = {
  adjust: { 403: STOCK_ADJUST_PERMISSION_MESSAGE },
  'return-putaway': { 404: '등록되지 않은 선반 복귀 대기예요.' },
  returns: { 404: '등록되지 않은 되돌림 바구니예요.' },
  barcode: { 404: '등록되지 않은 바코드예요.' },
  location: { 404: '로케이션을 찾을 수 없어요.' },
  stocktaking: { 400: '실사가 진행 중이 아니에요. 세션 상태를 확인해 주세요.' },
  movement: { 400: '출발지 재고가 부족해요. 다시 확인해 주세요.' },
  inbound: { 400: '입고기본존 재고가 부족해요. 새로고침 후 확인해 주세요.' },
  // 취소는 서버가 "적치 존재"·"이미 취소"·"전량 아님"을 모두 400 으로 낸다.
  // 현장에서 실제로 부딪히는 건 앞의 둘이고, 앱은 전량만 보내므로 셋째는 안 난다.
  'inbound-cancel': {
    400: '이미 적치했거나 취소된 입고라 취소할 수 없어요. 목록을 다시 확인해 주세요.',
    409: INBOUND_CANCEL_CONFLICT_MESSAGE,
  },
  'po-receive': {
    400: '이 발주는 다른 창고에서 받습니다. 창고 선택을 확인해 주세요.',
    404: '발주를 찾을 수 없어요. 목록을 새로고침 해주세요.',
  },
  // 적치는 출발지가 입고기본존이 아닐 수 있다(반품기본존·재작업존도 시스템 존이다).
  // inbound 문맥의 "입고기본존 재고가 부족해요" 를 그대로 쓰면 거짓말이 된다.
  putaway: {
    400: '출발지 재고가 부족하거나 이미 적치됐어요. 새로고침 후 확인해 주세요.',
    404: '입고 라인을 찾을 수 없어요. 새로고침 해주세요.',
  },
  // 409(낙관락 충돌)는 안 넣는다 — httpClient 가 409 를 ConflictError 로 먼저
  // 던지므로(아래 errorMessage 의 첫 분기) 문맥 표까지 내려오지 않는 죽은
  // 분기가 된다.
  // 403 은 넣지 않는다 — 출고 문맥은 배치 시작·검수·빼기까지 넓어 «강제출고 권한»으로 묶으면 틀린 권한을
  // 안내한다. 서버가 준 요구 권한 이름(강제출고면 ‘강제 출고’)이나 일반 권한 문구로 간다.
  outbound: {
    404: '이 운송장을 찾을 수 없어요. 번호를 확인해 주세요.',
  },
};

// SimpleOutboundService 의 도메인 409 코드 → 현장 문구 (design spec §6.3). GlobalExceptionFilter
// 는 이 서비스가 실어 보낸 `error` 코드를 그대로 응답에 담고, httpClient 의 ConflictError 가 그
// 코드를 들고 온다(둘 다 이 리뷰에서 함께 고침). outbound 문맥에서만 적용 — 다른 화면(적치·이동
// 등)의 409 는 지금처럼 공용 문구를 유지한다. 목록에 없는 코드도 공용 문구로 떨어진다.
export const WAYBILL_STALE_MESSAGE =
  '주문(주소·상품)이 바뀌어 이 송장은 쓸 수 없어요. 관리자에게 재발급을 요청해 주세요.';
export const WAYBILL_NOT_DISPATCHABLE_MESSAGE =
  '한진 등록이 끝나지 않은 송장이에요. 관리자에게 운송장 발급 상태를 확인해 달라고 해 주세요.';
export const WAYBILL_LABEL_NOT_ALLOCATED_MESSAGE =
  '작업이 시작되지 않은 상자예요. 배치 화면에서 「작업 시작」을 먼저 눌러 주세요.';

export const SHIPMENT_WITHDRAWN_MESSAGE = '빠진 상자예요. 송장은 버려 주세요.';

export const SHIPMENT_HANDED_OVER_TO_SELLMATE_MESSAGE =
  '셀메이트가 내보내는 주문의 상자예요. 이 상자는 두고 다음으로 넘어가 주세요.';

/** 재고 배정 잠금 다툼·교착(409 STOCK_ALLOCATION_BUSY·DEADLOCK_RETRY) — 반영된 것이 없다 */
export const STOCK_ALLOCATION_BUSY_MESSAGE =
  '다른 작업과 겹쳐 반영하지 못했어요. 잠시 뒤 다시 시도해 주세요.';
const STOCK_ALLOCATION_BUSY_CODES = ['STOCK_ALLOCATION_BUSY', 'DEADLOCK_RETRY'];

// 출고 저장 경로(스캔·강제출고)가 저장점 안에서 거절한 코드를 현장이 할 일로 묶는다.
const RETRY_OUTBOUND_MESSAGE =
  '방금 상자 상태가 바뀌어 반영하지 못했어요. 한 번 더 해 주세요.';
const BATCH_RECORD_MISSING_MESSAGE =
  '이 상자의 배치 작업 기록을 찾지 못했어요. 송장을 다시 스캔하고, 같으면 관리자에게 확인해 주세요.';
const INSPECTION_MISMATCH_MESSAGE =
  '검수 기록이 맞지 않아 반영하지 못했어요. 담은 상품은 그대로 두고 관리자에게 확인해 주세요.';
const DISPATCH_MISMATCH_MESSAGE =
  '출고 수량과 재고 기록이 맞지 않아 출고하지 못했어요. 담은 상품은 그대로 두고 관리자에게 확인해 주세요.';
const PICKING_METHOD_MESSAGE =
  '이 배치의 피킹 방식을 확인해야 해요. 관리자에게 문의해 주세요.';
const SESSION_RECORD_MESSAGE =
  '배치 재고 기록을 확인해야 해요. 관리자에게 문의해 주세요.';
const WAITING_OPERATION_MESSAGE =
  '이 상자에 처리 중인 변경(취소·묶음 등)이 있어요. 관리자에게 확인해 주세요.';

const SAVE_POINT_OUTBOUND_MESSAGES: Record<string, string> = {
  PICKING_COMPONENT_CHANGED_RETRY: RETRY_OUTBOUND_MESSAGE,
  SHIPMENT_COMPONENT_CHANGED_RETRY: RETRY_OUTBOUND_MESSAGE,
  SHIPMENT_WORK_ITEM_CHANGED: RETRY_OUTBOUND_MESSAGE,
  SHIPMENT_SESSION_CHANGED: RETRY_OUTBOUND_MESSAGE,
  FULFILLMENT_INVARIANT_COMPONENT_CHANGED_RETRY: RETRY_OUTBOUND_MESSAGE,
  WORK_ITEM_STALE_LEASE_VERSION: RETRY_OUTBOUND_MESSAGE,
  SHIPMENT_WORK_ITEM_MISSING: BATCH_RECORD_MISSING_MESSAGE,
  SHIPMENT_SESSION_MISSING: SESSION_RECORD_MESSAGE,
  WORK_ITEM_NOT_CLAIMABLE: BATCH_RECORD_MISSING_MESSAGE,
  SHIPMENT_INSPECTION_LINE_UNKNOWN: INSPECTION_MISMATCH_MESSAGE,
  SHIPMENT_LINE_OVER_INSPECTED: INSPECTION_MISMATCH_MESSAGE,
  SHIPMENT_INSPECTION_BARCODE_UNKNOWN: INSPECTION_MISMATCH_MESSAGE,
  SHIPMENT_INSPECTION_SKU_MISMATCH: INSPECTION_MISMATCH_MESSAGE,
  SHIPMENT_INSPECTION_CUSTODY_SHORT: INSPECTION_MISMATCH_MESSAGE,
  SHIPMENT_INSPECTION_INCOMPLETE: INSPECTION_MISMATCH_MESSAGE,
  SHIPMENT_DISPATCH_ALLOCATION_MISMATCH: DISPATCH_MISMATCH_MESSAGE,
  SHIPMENT_DISPATCH_CUSTODY_MISMATCH: DISPATCH_MISMATCH_MESSAGE,
  SHIPMENT_TOTE_NOT_RELEASED:
    '바구니 배정이 남아 있어 출고하지 못했어요. 관리자에게 바구니 배정을 풀어 달라고 해 주세요.',
  SHIPMENT_INVOICE_NOT_READY:
    '이 상자의 송장이 출고할 상태가 아니에요. 관리자에게 송장 상태를 확인해 달라고 해 주세요.',
  WORK_ITEM_HANDOFF_REQUIRED:
    '다른 작업자가 맡은 상자예요. 관리자에게 넘겨 달라고 해 주세요.',
  PICKING_BATCH_STRATEGY_MISMATCH: PICKING_METHOD_MESSAGE,
  PICKING_STRATEGY_PROVIDER_MISMATCH: PICKING_METHOD_MESSAGE,
  PICKING_STRATEGY_REGISTRY_UNAVAILABLE: PICKING_METHOD_MESSAGE,
  WORK_ITEM_WAITING_OPERATION_CONFLICT: WAITING_OPERATION_MESSAGE,
  WORK_ITEM_WAITING_OPERATION_INVALID: WAITING_OPERATION_MESSAGE,
  WORK_ITEM_WAITING_OPERATION_MISSING: WAITING_OPERATION_MESSAGE,
  WORK_ITEM_WAITING_OPERATION_UNSUPPORTED: WAITING_OPERATION_MESSAGE,
};

const OUTBOUND_CONFLICT_MESSAGES: Record<string, string> = {
  STATION_WAYBILL_NOT_DISPATCHED: '발송되지 않은 송장이에요',
  STATION_WAYBILL_ALREADY_DISPATCHED:
    '이미 발송된 송장이에요. 발송취소를 쓰세요',
  SHIPMENT_HANDED_OVER_TO_SELLMATE: SHIPMENT_HANDED_OVER_TO_SELLMATE_MESSAGE,
  LOCATION_OUTBOUND_FORCE_PERMISSION_UNAVAILABLE:
    '강제출고 권한을 확인하지 못했어요. 연결과 로그인을 확인해 주세요.',
  LOCATION_OUTBOUND_FORCE_PERMISSION_REQUIRED:
    '스캔 생략 출고는 관리자 권한이 필요해요. 상품 스캔으로 일반 출고를 계속해 주세요.',
  LOCATION_OUTBOUND_FORCE_NOT_APPLIED:
    '스캔 생략 출고가 반영되지 않았어요. 상품을 스캔해 일반 출고를 계속해 주세요.',
  LOCATION_OUTBOUND_WAREHOUSE_MISMATCH:
    '송장의 창고와 선택 창고가 달라요. 창고를 확인해 주세요.',
  LOCATION_OUTBOUND_SOURCE_MISMATCH:
    '선택 위치에 이 상품의 출고 할당이 없어요. 표시된 위치를 확인해 주세요.',
  LOCATION_OUTBOUND_OVERSCAN:
    '선택 위치의 남은 수량을 초과했어요. 수량과 위치를 확인해 주세요.',
  LOCATION_OUTBOUND_PROGRESS_CHANGED:
    '출고 진행이 바뀌었어요. 최신 위치별 수량을 다시 확인해 주세요.',
  SIMPLE_OUTBOUND_BARCODE_UNKNOWN:
    '등록되지 않은 바코드예요. 상품을 확인해 주세요.',
  SIMPLE_OUTBOUND_PLAN_INVALIDATED:
    '출고 계획이 바뀌었어요. 송장을 다시 확인해 주세요.',
  SIMPLE_OUTBOUND_SKU_NOT_IN_SHIPMENT: '이 송장에 없는 상품이에요',
  SIMPLE_OUTBOUND_OVERSCAN: '이 상품은 이미 필요한 수량을 다 채웠어요',
  SIMPLE_OUTBOUND_WORK_ITEM_MISSING:
    '이 송장은 오늘 배치에 없어요 — 관리자에게 문의해 주세요',
  SIMPLE_OUTBOUND_CLAIMED_BY_OTHER: '다른 작업자가 이 상자를 작업 중이에요',
  SIMPLE_OUTBOUND_ALREADY_SHIPPED: '이미 출고된 상자예요',
  SIMPLE_OUTBOUND_RESET_NOT_ALLOWED:
    '이 상자는 지금 스캔목록을 지울 수 없어요. 관리자에게 문의해 주세요.',
  WORKER_ACTIVE_CLAIM_EXISTS:
    '다른 상자를 아직 작업 중이에요. 그 상자를 마치거나 내려놓은 뒤 다시 찍어 주세요.',
  SIMPLE_OUTBOUND_METHOD_UNSUPPORTED:
    '이 배치는 개별 피킹이 아니라 앱에서 처리할 수 없어요 — 관리자에게 문의해 주세요',
  LABEL_REPRINT_REQUIRED:
    '송장이 바뀌었거나 아직 출력하지 않았어요. 송장을 다시 스캔해 출력한 뒤 계속해 주세요.',
  WAYBILL_STALE: WAYBILL_STALE_MESSAGE,
  WAYBILL_NOT_DISPATCHABLE: WAYBILL_NOT_DISPATCHABLE_MESSAGE,
  WAYBILL_LABEL_NOT_ALLOCATED: WAYBILL_LABEL_NOT_ALLOCATED_MESSAGE,
  BATCH_NOT_JOINABLE:
    '이 배치에는 더 넣을 수 없어요(끝났거나 멈춘 배치). 다른 배치를 골라 주세요.',
  PICKING_BATCH_EMPTY:
    '배치에 상자가 없어서 시작할 수 없어요. 관리자 화면에서 상자를 먼저 넣어 주세요.',
  SHIPMENT_WITHDRAWN: SHIPMENT_WITHDRAWN_MESSAGE,
  SHIPMENT_ALREADY_WITHDRAWING:
    '이미 빼는 중인 상자예요. 송장을 스캔해 뺄 상품을 되돌림 바구니에 넣어 주세요.',
  SHIPMENT_NOT_WITHDRAWING:
    '빼는 중인 상자가 아니에요. 송장을 다시 스캔해 주세요.',
  REMOVAL_NOT_PENDING: '이 상품은 이 상자에서 뺄 게 없어요.',
  WITHDRAWAL_WAYBILL_NOT_VOIDABLE:
    '이 상자의 송장을 지금 처리할 수 없어요. 이 상품은 아직 빠지지 않았어요. 관리자에게 송장 처리를 요청해 주세요.',
  SHIPMENT_LINE_INSPECTION_STALE:
    '검수 기록이 맞지 않아요. 관리자에게 문의해 주세요.',
  SHIPMENT_ACTIVE_WORK_ITEM: '이미 다른 배치에 들어 있는 상자예요.',
  OUTBOUND_BATCH_CART_CAPACITY_EXCEEDED: '이 배치의 카트 바구니가 다 찼어요.',
  WORK_ITEM_TOTE_RELEASE_REQUIRED:
    '바구니 배정을 먼저 풀어야 뺄 수 있어요. 관리자에게 문의해 주세요.',
  WORK_ITEM_DISPATCH_EXISTS: '이미 출고 처리된 상자라 뺄 수 없어요.',
  WORK_ITEM_ALLOCATED: '결품 처리 중인 상자예요. 관리자에게 문의해 주세요.',
  OUTBOUND_BATCH_STARTED_RETRY:
    '방금 작업이 시작된 배치예요. 다시 넣어 주세요.',
  PICKING_SESSION_NOT_ACTIVE: SESSION_RECORD_MESSAGE,
  SHIPMENT_NOT_DISPATCHABLE:
    '지금 출고할 수 없는 상자예요. 주문이 취소되거나 바뀌었을 수 있어요. 담은 상품은 그대로 두고 관리자에게 확인해 주세요.',
  SHIPMENT_NOT_INSPECTION_READY:
    '아직 검수할 수 없는 상자예요. 관리자에게 확인해 주세요.',
  SHIPMENT_SESSION_NOT_ACTIVE: SESSION_RECORD_MESSAGE,
  SHIPMENT_PACKER_LEASE_REQUIRED:
    '이 상자의 작업자 확인이 맞지 않아요. 관리자에게 확인해 주세요.',
};

const INBOUND_WORKFLOW_MESSAGES: Record<string, string> = {
  INBOUND_ORIGIN_STOCK_PROTECTED:
    '이 상품은 적치 대기 중이에요. 적치에서 처리해 주세요.',
  INBOUND_ORIGIN_STOCK_INCONSISTENT:
    '입고 기록과 현재 재고가 맞지 않아요. 입고내역과 실물을 확인해 주세요.',
  INBOUND_PUTAWAY_DESTINATION_INVALID:
    '같은 창고의 일반 로케이션을 선택해 주세요.',
};

const MOVEMENT_WORKFLOW_MESSAGES: Record<string, string> = {
  MOVEMENT_DESTINATION_INACTIVE:
    '사용 중지된 위치예요. 다른 도착 위치를 선택해 주세요.',
};

/** 되돌림 바구니 — «뺄 상품»(출고)과 «되돌림 적치»·설정(returns) 화면이 같은 문구를 쓴다. */
const RETURN_CONFLICT_MESSAGES: Record<string, string> = {
  RETURN_BIN_UNKNOWN:
    '되돌림 바구니를 사용할 수 없어요. 관리자에게 문의해 주세요.',
  RETURN_BIN_WAREHOUSE_MISMATCH: '다른 창고의 되돌림 바구니예요.',
  RETURN_BIN_ITEM_NOT_FOUND: '이 바구니에 없는 상품이에요.',
  RETURN_BIN_ITEM_SHORT: '바구니에 남은 수량보다 많아요.',
  RETURN_LOCATION_REQUIRED:
    '원래 로케이션이 여러 곳이에요. 로케이션을 스캔해 주세요.',
  RETURN_LOCATION_MISMATCH:
    '원래 로케이션이 아니에요. 화면에 보이는 로케이션에 넣어 주세요.',
};

/** 되돌림 적치 전용 — 같은 코드의 출고 문구와 뜻이 달라 RETURN_CONFLICT_MESSAGES(출고와 공유)에 못 넣는다. */
const RETURN_PUTAWAY_MESSAGES: Record<string, string> = {
  PICKING_SESSION_NOT_ACTIVE:
    '이 물건의 배치가 복구 중이에요. 복구가 끝날 때까지 바구니에 두고 관리자에게 문의해 주세요.',
  SIMPLE_OUTBOUND_BARCODE_UNKNOWN:
    '등록되지 않은 바코드예요. 상품을 확인해 주세요.',
};

// 출고 저장 거절을 서버가 관리자 화면에 남겼으면, 관리자에게 무엇을 말할지 대신 그 사실을 알린다.
// 작업자가 그 자리에서 할 일이 정해진 코드(한 번 더·두고 넘어가기 등)는 여기 없으니 원래 안내를 둔다.
const RECORDED_NOTICE =
  '관리자 화면에 이 상자가 표시됐어요. 관리자를 불러 주세요.';
const KEEP_GOODS = '담은 상품은 그대로 두세요.';
const RECORDED_BATCH_RECORD = '이 상자의 배치 작업 기록을 찾지 못했어요.';
const RECORDED_INSPECTION = `검수 기록이 맞지 않아 반영하지 못했어요. ${KEEP_GOODS}`;
const RECORDED_DISPATCH = `출고 수량과 재고 기록이 맞지 않아 출고하지 못했어요. ${KEEP_GOODS}`;
const RECORDED_PICKING_METHOD = '이 배치의 피킹 방식을 확인해야 해요.';
const RECORDED_WAITING_OPERATION =
  '이 상자에 처리 중인 변경(취소·묶음 등)이 있어요.';
const RECORDED_HANDOFF = '다른 작업자가 맡은 상자예요.';
const RECORDED_SESSION = '배치 재고 기록을 확인해야 해요.';

const RECORDED_REASONS: Record<string, string> = {
  SHIPMENT_WORK_ITEM_MISSING: RECORDED_BATCH_RECORD,
  WORK_ITEM_NOT_CLAIMABLE: RECORDED_BATCH_RECORD,
  SIMPLE_OUTBOUND_WORK_ITEM_MISSING: RECORDED_BATCH_RECORD,
  SHIPMENT_INSPECTION_LINE_UNKNOWN: RECORDED_INSPECTION,
  SHIPMENT_LINE_OVER_INSPECTED: RECORDED_INSPECTION,
  SHIPMENT_INSPECTION_BARCODE_UNKNOWN: RECORDED_INSPECTION,
  SHIPMENT_INSPECTION_SKU_MISMATCH: RECORDED_INSPECTION,
  SHIPMENT_INSPECTION_CUSTODY_SHORT: RECORDED_INSPECTION,
  SHIPMENT_INSPECTION_INCOMPLETE: RECORDED_INSPECTION,
  SHIPMENT_DISPATCH_ALLOCATION_MISMATCH: RECORDED_DISPATCH,
  SHIPMENT_DISPATCH_CUSTODY_MISMATCH: RECORDED_DISPATCH,
  SHIPMENT_TOTE_NOT_RELEASED: '바구니 배정이 남아 있어 출고하지 못했어요.',
  SHIPMENT_INVOICE_NOT_READY: '이 상자의 송장이 출고할 상태가 아니에요.',
  WAYBILL_STALE: '주문(주소·상품)이 바뀌어 이 송장은 쓸 수 없어요.',
  WAYBILL_NOT_DISPATCHABLE: '한진 등록이 끝나지 않은 송장이에요.',
  WORK_ITEM_HANDOFF_REQUIRED: RECORDED_HANDOFF,
  SIMPLE_OUTBOUND_CLAIMED_BY_OTHER: RECORDED_HANDOFF,
  SHIPMENT_PACKER_LEASE_REQUIRED: '이 상자의 작업자 확인이 맞지 않아요.',
  PICKING_BATCH_STRATEGY_MISMATCH: RECORDED_PICKING_METHOD,
  PICKING_STRATEGY_PROVIDER_MISMATCH: RECORDED_PICKING_METHOD,
  PICKING_STRATEGY_REGISTRY_UNAVAILABLE: RECORDED_PICKING_METHOD,
  SIMPLE_OUTBOUND_METHOD_UNSUPPORTED: RECORDED_PICKING_METHOD,
  WORK_ITEM_WAITING_OPERATION_CONFLICT: RECORDED_WAITING_OPERATION,
  WORK_ITEM_WAITING_OPERATION_INVALID: RECORDED_WAITING_OPERATION,
  WORK_ITEM_WAITING_OPERATION_MISSING: RECORDED_WAITING_OPERATION,
  WORK_ITEM_WAITING_OPERATION_UNSUPPORTED: RECORDED_WAITING_OPERATION,
  SHIPMENT_NOT_DISPATCHABLE: `지금 출고할 수 없는 상자예요. 주문이 취소되거나 바뀌었을 수 있어요. ${KEEP_GOODS}`,
  SHIPMENT_NOT_INSPECTION_READY: '아직 검수할 수 없는 상자예요.',
  SHIPMENT_SESSION_MISSING: RECORDED_SESSION,
  SHIPMENT_SESSION_NOT_ACTIVE: RECORDED_SESSION,
  PICKING_SESSION_NOT_ACTIVE: RECORDED_SESSION,
  SIMPLE_OUTBOUND_PLAN_INVALIDATED: '출고 계획이 바뀌었어요.',
};

function recordedReason(error: ApiError): string | undefined {
  if (error.preparation) {
    if (error.preparation.recovery === 'review_batch')
      return '출고 대상이나 작업 상태가 바뀌었어요.';
    if (error.preparation.reasonCode === 'SOURCE_INSUFFICIENT')
      return '출고할 재고가 부족해요.';
    if (error.preparation.reasonCode === 'REPLAN_LIMIT_REACHED')
      return '출고 준비를 여러 번 다시 했지만 맞추지 못했어요.';
    return '재고가 변경됐어요.';
  }
  if (!error.code) return undefined;
  if (RECORDED_REASONS[error.code]) return RECORDED_REASONS[error.code];
  if (
    SAVE_POINT_OUTBOUND_MESSAGES[error.code] ||
    OUTBOUND_CONFLICT_MESSAGES[error.code] ||
    RETURN_CONFLICT_MESSAGES[error.code]
  )
    return undefined;
  return '반영되지 않았어요.';
}

export const NETWORK_FAILURE_MESSAGE =
  '서버에 연결하지 못했어요. 네트워크를 확인해 주세요.';

export function errorMessage(error: unknown, context?: ErrorContext): string {
  if (error instanceof NetworkError) return NETWORK_FAILURE_MESSAGE;
  if (error instanceof ApiError && error.code === 'OPERATION_ABANDONED')
    return OPERATION_ABANDONED_MESSAGE;
  if (
    error instanceof ApiError &&
    error.code &&
    STOCK_ALLOCATION_BUSY_CODES.includes(error.code)
  )
    return STOCK_ALLOCATION_BUSY_MESSAGE;
  if (context === 'return-putaway') {
    if (
      error instanceof ApiError &&
      error.code &&
      RETURN_PUTAWAY_MESSAGES[error.code]
    )
      return RETURN_PUTAWAY_MESSAGES[error.code];
    return errorMessage(error, 'returns');
  }
  if (
    error instanceof ApiError &&
    context === 'outbound' &&
    error.rejectionRecorded
  ) {
    const reason = recordedReason(error);
    if (reason) return `${reason} ${RECORDED_NOTICE}`;
  }
  if (
    error instanceof ApiError &&
    error.outcome === 'rejected' &&
    context === 'outbound' &&
    error.preparation
  ) {
    if (error.preparation.reasonCode === 'BATCH_NOT_STARTED')
      return '배치 화면에서 「작업 시작」을 먼저 눌러 주세요.';
    if (error.preparation.recovery === 'review_batch')
      return '출고 대상이나 작업 상태가 바뀌었어요. 배치와 송장을 확인해 주세요.';
    if (error.preparation.reasonCode === 'SOURCE_INSUFFICIENT')
      return '출고할 재고가 부족해요. 재고를 확인한 뒤 다시 준비해 주세요.';
    return '재고가 변경됐어요. 현재 재고를 확인한 뒤 다시 준비해 주세요.';
  }
  if (
    error instanceof ApiError &&
    error.outcome === 'rejected' &&
    context === 'movement' &&
    error.code &&
    MOVEMENT_WORKFLOW_MESSAGES[error.code]
  )
    return MOVEMENT_WORKFLOW_MESSAGES[error.code];
  if (
    error instanceof ApiError &&
    error.outcome === 'rejected' &&
    error.code &&
    INBOUND_WORKFLOW_MESSAGES[error.code]
  )
    return INBOUND_WORKFLOW_MESSAGES[error.code];
  if (
    error instanceof ApiError &&
    (context === 'outbound' || context === 'returns') &&
    error.code &&
    RETURN_CONFLICT_MESSAGES[error.code]
  )
    return RETURN_CONFLICT_MESSAGES[error.code];
  if (
    error instanceof ApiError &&
    context === 'outbound' &&
    error.code &&
    OUTBOUND_CONFLICT_MESSAGES[error.code]
  )
    return OUTBOUND_CONFLICT_MESSAGES[error.code];
  if (
    error instanceof ApiError &&
    context === 'outbound' &&
    error.notApplied &&
    error.code
  )
    return (
      SAVE_POINT_OUTBOUND_MESSAGES[error.code] ??
      `반영되지 않았어요. 관리자에게 이 코드를 알려 주세요: ${error.code}`
    );
  if (error instanceof ConflictError) {
    if (error.code === 'STOCKTAKING_COUNT_REQUIRED')
      return '아직 세지 않은 상품이 있어요. 모든 수량을 확인해 주세요.';
    if (error.code === 'STOCKTAKING_RECOUNT_REQUIRED')
      return '실사 중 재고가 바뀌었어요. 해당 상품을 다시 세어 주세요.';
    if (error.code === 'STOCKTAKING_REVISION_CONFLICT')
      return '다른 작업자가 수량을 변경했어요. 최신 수량을 확인해 주세요.';
    if (error.code === 'STOCKTAKING_PREVIEW_STALE')
      return '검토한 뒤 수량이 바뀌었어요. 조정 내용을 다시 확인해 주세요.';
    if (context === 'outbound' && error.code) {
      const specific = OUTBOUND_CONFLICT_MESSAGES[error.code];
      if (specific) return specific;
    }
    if (context === 'inbound-cancel') return INBOUND_CANCEL_CONFLICT_MESSAGE;
    // (작업 중인) 주문이 잡아 둔 재고는 다시 해도 같다 — 서버가 실사로 맞추는 길까지 말한다.
    if (context === 'adjust' && error.message.includes('주문이 잡아 둔 재고'))
      return error.message;
    return '다른 작업자가 먼저 변경했어요. 새로고침 후 다시 시도해 주세요.';
  }
  if (error instanceof Error) {
    const match = /→\s*(\d{3})/.exec(error.message);
    const status =
      error instanceof ApiError
        ? error.status
        : match
          ? Number(match[1])
          : undefined;
    // 문맥 문구가 일반 문구보다 먼저다 — 재고 조정 권한 부족처럼 화면이 더 정확히 안다.
    if (status !== undefined && context) {
      const specific = CONTEXTUAL[context][status];
      if (specific) return specific;
    }
    // 권한 부족은 다시 로그인해도 풀리지 않는다 — 만료(401)와 나눠 안내한다.
    if (status === 401) return '로그인이 만료됐어요. 다시 로그인해 주세요.';
    if (status === 403) {
      const required =
        error instanceof ApiError ? (error.requiredPermissions ?? []) : [];
      return required.length
        ? `이 작업에는 ${permissionNames(required)} 권한이 필요해요. 관리자에게 권한을 요청해 주세요.`
        : '이 작업을 할 권한이 없어요. 관리자에게 확인해 주세요.';
    }
    if (status !== undefined && status >= 500) {
      return '서버에 문제가 있어요. 잠시 후 다시 시도해 주세요.';
    }
    if (status === 404) return '찾을 수 없어요.';
    if (status === 400) return '요청이 올바르지 않아요.';
  }
  return '알 수 없는 오류가 발생했어요.';
}
