export const WAYBILL = {
  CUST_ORD_NO_PREFIX: 'AY',
  // 반품 회수(R) 예약의 custOrdNo 접두사. 출고(AY)와 이름공간을 가른다 — 한진 주문번호는 S/R 구분 없이 하나다.
  RETURN_CUST_ORD_NO_PREFIX: 'AR',
  PENDING_ATTEMPTS_CAP: 5, // pending unknown_outcome 지속 시 자동 abandon 임계(§8). allocated 는 무제한.
  // 일시적 거절(ERROR-05/06) 전용 임계. PENDING_ATTEMPTS_CAP 과 «별도 카운터»를 쓴다 — 섞으면
  // 「시간이 지나면 풀리는 사유」가 「결과를 모르는 사유」의 자동 abandon 을 앞당긴다.
  // 초과하면 사유를 명시해 failed 로 종료한다. 탈출구 없는 무한 pending 은 만들지 않는다(#914).
  TRANSIENT_ATTEMPTS_CAP: 3,
  // 게이트웨이가 retryAfter 힌트를 주지 않은 일시적 거절의 기본 백오프.
  TRANSIENT_DEFAULT_BACKOFF_MS: 60 * 60 * 1000,
  BATCH_CONCURRENCY: 8, // issueBatch bounded 병렬(§10).
  BATCH_TIME_BUDGET_MS: 45_000, // 동기 배치 시간예산(< ALB 60s). 초과 시 미완건 조기반환(§10).
  // 운송장 라벨 ^GF 의 ZPL ACS 압축. 창고 XP-DT108B 실물 출력에서 비압축과 같은 결과였다(2026-09-28). 압축을 못 읽는 프린터면 끈다.
  LABEL_ZPL_COMPRESS: true,
  ERROR: {
    NOT_FOUND: 'WAYBILL_NOT_FOUND',
    SHIPMENT_NOT_FOUND: 'WAYBILL_SHIPMENT_NOT_FOUND',
    ACTIVE_EXISTS: 'WAYBILL_ACTIVE_EXISTS',
    // 멈춘 활성 행이 지금 상자 내용(manifestVersion·수하인)과 달라 이어 갈 수 없다 — 운영자가 abandon 후 재발급한다.
    NEEDS_REVIEW: 'WAYBILL_NEEDS_REVIEW',
    RECIPIENT_INCOMPLETE: 'WAYBILL_RECIPIENT_INCOMPLETE',
    STALE_MANIFEST_VERSION: 'WAYBILL_STALE_MANIFEST_VERSION',
    NOT_DISPATCHABLE: 'WAYBILL_NOT_DISPATCHABLE',
    STALE: 'WAYBILL_STALE',
    ALREADY_DISPATCHED: 'WAYBILL_ALREADY_DISPATCHED',
    NOT_VOIDABLE: 'WAYBILL_NOT_VOIDABLE',
    TRACKING_EXISTS: 'WAYBILL_TRACKING_EXISTS',
    // 셀메이트 발송파일로 송장이 올라간 주문의 상자 — 셀메이트가 이미 보냈으니 WMS 송장을 새로 내지 않는다
    EXTERNAL_SHIPPED: 'WAYBILL_EXTERNAL_SHIPPED',
    CARRIER_NOT_CONFIGURED: 'WAYBILL_CARRIER_NOT_CONFIGURED',
    ABANDON_NOT_ALLOWED: 'WAYBILL_ABANDON_NOT_ALLOWED',
    TRANSIENT_CAP_EXCEEDED: 'WAYBILL_TRANSIENT_CAP_EXCEEDED',
    LABEL_UNAVAILABLE: 'WAYBILL_LABEL_UNAVAILABLE',
    // 시작된 배치의 활성 작업 항목이면서 배정이 줄 수량을 덮은 박스만 송장을 그린다(스펙 I4).
    LABEL_NOT_ALLOCATED: 'WAYBILL_LABEL_NOT_ALLOCATED',
    // 출력 확인의 지문이 현재 내용과 다르다 — 앱은 다시 렌더한다(스펙 §10.3).
    LABEL_CONTENT_CHANGED: 'LABEL_CONTENT_CHANGED',
    // FS 송장의 품목 줄에 로케이션 코드가 겹치지 않고 들어가지 않는다 — 코드를 자르지 않고 거절한다.
    LABEL_LOCATION_TOO_LONG: 'WAYBILL_LABEL_LOCATION_TOO_LONG',
    PRINT_REQUEST_NOT_FOUND: 'WAYBILL_PRINT_REQUEST_NOT_FOUND',
    // 창고 PC 가 없는 상자(입점사 직배송)라 출력을 요청할 곳이 없다.
    PRINT_REQUEST_NO_WAREHOUSE: 'WAYBILL_PRINT_REQUEST_NO_WAREHOUSE',
    // 같은 요청 키가 다른 상자에 이미 쓰였다.
    PRINT_REQUEST_KEY_REUSED: 'WAYBILL_PRINT_REQUEST_KEY_REUSED',
    // 화면이 본 뒤 다른 사람이 출력을 눌렀거나, 이미 닫힌 요청이다 — 목록을 다시 읽는다.
    PRINT_REQUEST_CHANGED: 'WAYBILL_PRINT_REQUEST_CHANGED',
    PRINT_REQUEST_CLOSED: 'WAYBILL_PRINT_REQUEST_CLOSED',
    // 창고가 이미 출력을 눌러 종이가 나왔을 수 있다 — CS 가 거둘 수 없다.
    PRINT_REQUEST_STARTED: 'WAYBILL_PRINT_REQUEST_STARTED',
    PRINT_REQUEST_NOT_STARTED: 'WAYBILL_PRINT_REQUEST_NOT_STARTED',
  },
} as const;

// 종료(슬롯 해제) 상태. 활성 유니크 WHERE 와 동치.
export const WAYBILL_TERMINAL_STATUSES = ['voided', 'failed', 'abandoned'] as const;
// 디스패치 가능 상태.
export const WAYBILL_DISPATCHABLE_STATUSES = ['registered', 'used'] as const;
