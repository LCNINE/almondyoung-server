import { isCustomError } from '@/lib/api/customError';
import { parseServerError } from '@/lib/api/server-error';
import type {
  ConsignmentHandoverMethod,
  ConsignmentHandoverRecord,
  ConsignmentHandoverState,
  ConsignmentMixedShipment,
  ConsignmentShipmentSummary,
  ConsignmentWaybillPage,
  ConsignmentWaybillRow,
} from '@/lib/api/domains/orders/carrier-tracking.client';

export const MAX_PERIOD_DAYS = 31;
export const PAGE_SIZE = 50;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

const seoulDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const seoulMinute = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** 한국 날짜 YYYY-MM-DD — 브라우저 시간대와 상관없이 */
export function seoulToday(now: Date): string {
  return seoulDate.format(now);
}

export function addDays(date: string, days: number): string {
  const utc = Date.parse(`${date}T00:00:00Z`) + days * DAY_MS;

  return new Date(utc).toISOString().slice(0, 10);
}

export function defaultPeriod(now: Date): { fromDate: string; toDate: string } {
  const toDate = seoulToday(now);

  return { fromDate: addDays(toDate, -6), toDate };
}

export type PeriodResult =
  | { ok: true; from: string; to: string }
  | { ok: false; message: string };

/** 고른 날짜(끝 날 포함)를 서버 계약(시작 포함·끝 미포함, 시간대 포함)으로 바꾼다 */
export function periodQuery(fromDate: string, toDate: string): PeriodResult {
  if (!DATE.test(fromDate) || !DATE.test(toDate)) {
    return { ok: false, message: '시작일과 종료일을 모두 골라 주세요.' };
  }

  const days =
    (Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`)) /
      DAY_MS +
    1;

  if (days < 1) {
    return { ok: false, message: '종료일이 시작일보다 빨라요.' };
  }

  if (days > MAX_PERIOD_DAYS) {
    return {
      ok: false,
      message: `기간은 ${MAX_PERIOD_DAYS}일까지 볼 수 있어요. 기간을 나눠서 조회해 주세요.`,
    };
  }

  return {
    ok: true,
    from: `${fromDate}T00:00:00+09:00`,
    to: `${addDays(toDate, 1)}T00:00:00+09:00`,
  };
}

export interface ShipmentGroup {
  summary: ConsignmentShipmentSummary;
  attempts: ConsignmentWaybillRow[];
}

/** 서버가 준 상자 순서와 상자 판정을 그대로 쓰고, 출고 줄만 상자 밑에 붙인다 */
export function groupByShipment(
  page: Pick<ConsignmentWaybillPage, 'rows' | 'shipments'>
): ShipmentGroup[] {
  return page.shipments.map((summary) => ({
    summary,
    attempts: page.rows.filter((row) => row.shipmentId === summary.shipmentId),
  }));
}

export function orderNosText(orderNos: string[]): string {
  return orderNos.length > 0 ? orderNos.join(', ') : '주문번호 없음';
}

/**
 * 화면이 알릴 판정 — 번호가 바뀌었어도 지금 번호까지 알린 상자는 정정이 끝나 할 일이 없다.
 * 기록이 없는 상자는 남긴다: 기록을 남기기 전에 옛 번호를 알렸을 수 있다.
 */
export function openAttention(
  summary: Pick<ConsignmentShipmentSummary, 'attention' | 'handover'>
): ConsignmentShipmentSummary['attention'] {
  return summary.attention === 'number_changed' &&
    summary.handover.state === 'handed'
    ? null
    : summary.attention;
}

/** 서버 판정을 문구로만 바꾼다. 옛 번호 접수가 취소됐다고는 말하지 않는다 */
export function attentionText(
  attention: ConsignmentShipmentSummary['attention']
): string | null {
  if (attention === 'no_current_number') {
    return '업체에 알릴 현재 번호가 없어요 — 옛 번호를 이미 알렸다면 그 번호는 지금 쓰지 않는 번호예요';
  }

  if (attention === 'multiple_current_numbers') {
    return '현재 번호가 둘 이상이라 알릴 번호를 정할 수 없어요 — 상자를 확인해 주세요';
  }

  if (attention === 'number_changed') {
    return '번호가 바뀐 상자 — 옛 번호를 이미 알렸다면 현재 번호로 정정해 주세요';
  }

  return null;
}

/** 업체에 보낼 줄 — 서버가 정한 알릴 번호만, 상자 순서대로 */
function handoverRows(
  page: Pick<ConsignmentWaybillPage, 'rows' | 'shipments'>
): { summary: ConsignmentShipmentSummary; row: ConsignmentWaybillRow }[] {
  return page.shipments.flatMap((summary) => {
    const row = page.rows.find(
      (r) => r.dispatchAttemptId === summary.handoverDispatchAttemptId
    );

    return row ? [{ summary, row }] : [];
  });
}

/** 탭으로 나눠 표에 그대로 붙일 수 있다 */
export function handoverText(
  page: Pick<ConsignmentWaybillPage, 'rows' | 'shipments'>
): string {
  const lines = handoverRows(page).map(({ summary, row }) =>
    [
      orderNosText(summary.orderNos),
      row.carrierName,
      row.trackingNo,
      pickupText(row),
    ].join('\t')
  );

  return ['주문번호\t택배사\t송장번호\t택배사 접수', ...lines].join('\n');
}

export function handoverCount(
  page: Pick<ConsignmentWaybillPage, 'rows' | 'shipments'>
): number {
  return handoverRows(page).length;
}

/** 복사 목록과 같은 출고 — «알렸음» 기록은 복사한 줄 그대로 남긴다 */
export function handoverTargetIds(
  page: Pick<ConsignmentWaybillPage, 'rows' | 'shipments'>
): string[] {
  return handoverRows(page).map(({ row }) => row.dispatchAttemptId);
}

export const HANDOVER_METHODS: {
  value: ConsignmentHandoverMethod;
  label: string;
}[] = [
  { value: 'excel', label: '엑셀' },
  { value: 'messenger', label: '메신저' },
  { value: 'email', label: '이메일' },
  { value: 'phone', label: '전화' },
  { value: 'other', label: '기타' },
];

export function methodText(method: ConsignmentHandoverMethod): string {
  return HANDOVER_METHODS.find((m) => m.value === method)?.label ?? '기타';
}

export type HandoverTone = 'muted' | 'ok' | 'warn' | 'danger';

/** 서버가 정한 전달 상태를 표시로만 바꾼다. 택배사 접수 취소와는 섞지 않는다 */
export function handoverStateBadge(
  handover: ConsignmentHandoverState
): { label: string; tone: HandoverTone } | null {
  switch (handover.state) {
    case 'not_handed':
      return { label: '미전달', tone: 'muted' };
    case 'handed':
      return { label: '전달함', tone: 'ok' };
    case 'correction_needed':
      return { label: '정정 필요', tone: 'warn' };
    case 'handed_number_invalid':
      return { label: '알린 번호 무효', tone: 'danger' };
    case 'revoked':
      return { label: '무효 알림함', tone: 'muted' };
    default:
      return null;
  }
}

/** 기록 한 줄 — 이름을 모르면(직원 이름 권한 없음 포함) 모른다고 쓴다 */
export function handoverRecordText(
  record: ConsignmentHandoverRecord,
  name: string
): string {
  return [
    name || '이름 모름',
    dispatchedText(record.handedOverAt),
    methodText(record.method),
    `${record.trackingNo} ${record.kind === 'revoke' ? '무효 알림' : '알림'}`,
  ].join(' · ');
}

export type RecordFailure =
  /** 응답을 못 받았거나 서버 오류 — 남았는지 모른다 */
  | { kind: 'unknown' }
  /** 같은 키의 첫 요청을 서버가 아직 처리하는 중 — 남았는지 아직 모른다 */
  | { kind: 'in_progress' }
  /** 같은 키가 다른 내용(다른 담당자 포함)으로 쓰였다 — 이 화면에서는 결과를 확인할 수 없다 */
  | { kind: 'mismatch' }
  /** 서버가 거절해 아무것도 남지 않았다 */
  | { kind: 'rejected'; message: string };

/**
 * 응답을 못 받았거나 서버 오류면 기록됐는지 모른다 — 같은 키·같은 내용으로 다시 보내 결과를 확인한다.
 * 같은 키의 처리 중·내용 불일치(409)도 남았는지 모르는 쪽이다. 그 밖의 거절은 아무것도 남지 않았다.
 */
export function recordFailure(error: unknown): RecordFailure {
  const { status, code, message } = parseServerError(error);

  if (status === null || status >= 500) return { kind: 'unknown' };

  if (code === 'FULFILLMENT_COMMAND_IN_PROGRESS')
    return { kind: 'in_progress' };

  if (code === 'FULFILLMENT_IDEMPOTENCY_MISMATCH') return { kind: 'mismatch' };

  if (status === 409) {
    return {
      kind: 'rejected',
      message:
        '그사이 번호나 상태가 바뀐 상자가 있어 아무것도 남기지 않았어요. 다시 조회한 뒤 복사·기록해 주세요.',
    };
  }

  if (status === 403) {
    return {
      kind: 'rejected',
      message:
        '기록할 권한(위탁 송장 전달 기록)이 없어요. 관리자에게 권한을 요청해 주세요.',
    };
  }

  return { kind: 'rejected', message: `기록하지 못했어요 — ${message}` };
}

export function numberText(row: ConsignmentWaybillRow): string {
  if (row.number.state === 'current') return '현재 번호';

  if (row.number.reason === 'recalled') return '옛 번호 · 출고를 되돌림';

  if (row.number.reason === 'waybill_not_used')
    return '옛 번호 · 쓰지 않는 송장';

  return '옛 번호';
}

export function pickupText(row: ConsignmentWaybillRow): string {
  if (row.pickup === 'scanned') return '택배사 접수 확인';

  return row.carrierAnsweredAt === null
    ? '접수 미확인 · 택배사 답 아직 없음'
    : '접수 미확인';
}

export function mixedText(item: ConsignmentMixedShipment): string {
  return item.reason === 'mixed_holder'
    ? '다른 화주 상품이 함께 든 상자'
    : '위탁이 아닌 주문이 함께 든 상자';
}

export function dispatchedText(iso: string): string {
  return seoulMinute.format(new Date(iso));
}

export function shortId(id: string): string {
  return id.slice(0, 8);
}

export function rangeText(
  total: number,
  offset: number,
  count: number
): string {
  if (count === 0) return `전체 ${total}개 상자`;

  return `전체 ${total}개 상자 중 ${offset + 1}–${offset + count}`;
}

/** 실패를 0건처럼 보이지 않게, 누가 무엇을 하면 되는지까지 말한다 */
export function waybillErrorText(error: unknown): string {
  if (isCustomError(error)) {
    if (error.statusCode === 403) {
      return '위탁 송장을 볼 권한(출고 상자 조회)이 없어요. 관리자에게 권한을 요청해 주세요.';
    }

    if (error.statusCode === 404) {
      return '이 화주를 찾지 못했어요. 화주 목록을 새로 불러 다시 골라 주세요.';
    }

    if (error.statusCode === 400) {
      return `조회 조건을 확인해 주세요 — ${error.message}`;
    }
  }

  return '송장 목록을 불러오지 못했어요. 잠시 뒤 다시 조회해 주세요.';
}

export function holderErrorText(error: unknown): string {
  if (isCustomError(error) && error.statusCode === 403) {
    return '화주 목록을 볼 권한(재고 조회)이 없어요. 관리자에게 권한을 요청해 주세요.';
  }

  return '화주 목록을 불러오지 못했어요. 새로고침해 주세요.';
}
