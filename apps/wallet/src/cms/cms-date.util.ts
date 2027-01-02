const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const CMS_CUTOFF_HOUR_KST = 17;

/**
 * 출금일에서 빼는 공휴일. 우주항공청이 해마다 6월 말쯤 내는 다음 해 «월력요항»의 «관공서의 공휴일» 표를 그대로 옮긴다.
 * 다음 해 목록은 9월 말까지 넣는다 — 10월 1일부터 cms-date.util.spec.ts 가 실패한다.
 * 임시공휴일은 월력요항에 없다. 지정되면 여기에 더한다.
 */
const DEFAULT_KR_HOLIDAYS = new Set([
  // 2026 public/bank holidays relevant to CMS business-day settlement.
  '20260101',
  '20260216',
  '20260217',
  '20260218',
  '20260301',
  '20260302',
  '20260501',
  '20260505',
  '20260524',
  '20260525',
  '20260603',
  '20260606',
  '20260815',
  '20260817',
  '20260924',
  '20260925',
  '20260926',
  '20260927',
  '20261003',
  '20261005',
  '20261009',
  '20261225',
  // 2027 월력요항(2026-06-29 발표)
  '20270101',
  '20270206',
  '20270207',
  '20270208',
  '20270209',
  '20270301',
  '20270501',
  '20270503',
  '20270505',
  '20270513',
  '20270606',
  '20270717',
  '20270719',
  '20270815',
  '20270816',
  '20270914',
  '20270915',
  '20270916',
  '20271003',
  '20271004',
  '20271009',
  '20271011',
  '20271225',
  '20271227',
]);

export function kstNow(): Date {
  const now = new Date();
  return new Date(now.getTime() + KST_OFFSET_MS);
}

export function formatYyyymmdd(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}${month}${day}`;
}

function configuredHolidaySet(): Set<string> {
  const extra = (process.env.HYOSUNG_CMS_HOLIDAYS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => /^\d{8}$/.test(value));

  return new Set([...DEFAULT_KR_HOLIDAYS, ...extra]);
}

export function isCmsBusinessDay(date: Date, holidays = configuredHolidaySet()): boolean {
  const day = date.getUTCDay();
  if (day === 0 || day === 6) return false;
  return !holidays.has(formatYyyymmdd(date));
}

function startOfKstDate(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function addUtcDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function previousCmsBusinessDay(date: Date, holidays: Set<string>): Date {
  let previous = addUtcDays(date, -1);
  while (!isCmsBusinessDay(previous, holidays)) {
    previous = addUtcDays(previous, -1);
  }
  return previous;
}

function cmsCutoffForPaymentDate(paymentDate: Date, holidays: Set<string>): Date {
  const previousBusinessDay = previousCmsBusinessDay(paymentDate, holidays);
  const cutoff = new Date(previousBusinessDay);
  cutoff.setUTCHours(CMS_CUTOFF_HOUR_KST, 0, 0, 0);
  return cutoff;
}

/** 다음 CMS 출금 가능 영업일 YYYYMMDD. 출금일 전 영업일 17:00 마감을 함께 검증한다. */
export function nextCmsPaymentDate(now = kstNow()): string {
  const holidays = configuredHolidaySet();
  let candidate = addUtcDays(startOfKstDate(now), 1);

  while (!isCmsBusinessDay(candidate, holidays) || now >= cmsCutoffForPaymentDate(candidate, holidays)) {
    candidate = addUtcDays(candidate, 1);
  }

  return formatYyyymmdd(candidate);
}

/** 오늘 날짜를 YYYYMMDD (KST 기준). */
export function kstTodayYyyymmdd(): string {
  return formatYyyymmdd(kstNow());
}

/** D-1 날짜를 YYYYMMDD (KST 기준). 조회 지연을 «확정 실패»로 읽어도 되는 경계. */
export function kstYesterdayYyyymmdd(): string {
  const yesterday = kstNow();
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  return formatYyyymmdd(yesterday);
}
