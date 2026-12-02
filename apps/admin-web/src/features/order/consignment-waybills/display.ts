import { isCustomError } from '@/lib/api/customError';
import type {
  ConsignmentMixedShipment,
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
  shipmentId: string;
  orderNos: string[];
  attempts: ConsignmentWaybillRow[];
  hasCurrent: boolean;
  hasOld: boolean;
}

/** 서버가 준 순서(상자 → 출고 순)를 지키며 상자별로 묶는다 */
export function groupByShipment(
  rows: ConsignmentWaybillRow[]
): ShipmentGroup[] {
  const groups: ShipmentGroup[] = [];
  const byId = new Map<string, ShipmentGroup>();

  for (const row of rows) {
    let group = byId.get(row.shipmentId);

    if (!group) {
      group = {
        shipmentId: row.shipmentId,
        orderNos: row.orderNos,
        attempts: [],
        hasCurrent: false,
        hasOld: false,
      };
      byId.set(row.shipmentId, group);
      groups.push(group);
    }

    group.attempts.push(row);
    group.hasCurrent ||= row.number.state === 'current';
    group.hasOld ||= row.number.state === 'old';
  }

  return groups;
}

export function orderNosText(orderNos: string[]): string {
  return orderNos.length > 0 ? orderNos.join(', ') : '주문번호 없음';
}

/**
 * 번호가 바뀐 상자. 옛 번호를 업체에 알렸는지는 아직 기록하지 않으므로 «알렸다면»으로 말하고,
 * 옛 번호의 택배사 접수가 취소됐다고도 말하지 않는다.
 */
export function changedText(group: ShipmentGroup): string | null {
  if (!group.hasCurrent) return '업체에 알릴 현재 번호가 없어요';

  if (group.hasOld) {
    return '번호가 바뀐 상자 — 옛 번호를 이미 알렸다면 현재 번호로 정정해 주세요';
  }

  return null;
}

/** 업체에 보낼 목록 — 현재 번호만, 상자 순서대로. 탭으로 나눠 표에 그대로 붙일 수 있다 */
export function handoverText(rows: ConsignmentWaybillRow[]): string {
  const lines = rows
    .filter((row) => row.number.state === 'current')
    .map((row) =>
      [
        orderNosText(row.orderNos),
        row.carrier,
        row.trackingNo,
        pickupText(row),
      ].join('\t')
    );

  return ['주문번호\t택배사\t송장번호\t택배사 접수', ...lines].join('\n');
}

export function currentCount(rows: ConsignmentWaybillRow[]): number {
  return rows.filter((row) => row.number.state === 'current').length;
}

export function numberText(row: ConsignmentWaybillRow): string {
  if (row.number.state === 'current') return '현재 번호';

  if (row.number.reason === 'recalled') return '옛 번호 · 출고를 되돌림';

  if (row.number.reason === 'waybill_not_used')
    return '옛 번호 · 쓰지 않는 송장';

  return '옛 번호';
}

export function pickupText(row: ConsignmentWaybillRow): string {
  return row.pickup === 'scanned' ? '택배사 접수 확인' : '접수 미확인';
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
