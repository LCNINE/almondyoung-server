/** file-service 의 비공개 캡처 컨텍스트 — `apps/file-service/src/database/default-file-contexts.ts` 와 같은 값. */
export const PRIVACY_INCIDENT_REPORT_FILE_CONTEXT_ID = 'privacy-incident-report';

/** 캡처를 올리고 여는 주체 id. file-service 의 업로드 소유자(uuid)로 남으므로 바꾸지 않는다. */
export const PRIVACY_INCIDENT_REPORT_SERVICE_SUBJECT = '00000000-0000-4000-8000-000000a1d002';

export const MAX_IMAGES = 3;
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
/** 스토어프론트 서버가 한 요청으로 받을 수 있는 크기에 맞춘 합계 상한. */
export const MAX_TOTAL_IMAGE_BYTES = 4 * 1024 * 1024;
export const NAME_MAX = 50;
export const DAMAGE_MAX = 2000;

/** 같은 번호가 24시간에 낼 수 있는 제보 수. */
export const PER_PHONE_DAILY_LIMIT = 5;
/** 전체가 1시간에 낼 수 있는 제보 수 — 쏟아붓기 차단용. */
export const GLOBAL_HOURLY_LIMIT = 1000;

export const IMAGE_LINK_EXPIRES_SEC = 300;
