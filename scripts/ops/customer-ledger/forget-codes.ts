import type postgres from 'postgres';

export type ForgetReason = 'member-deleted' | 'five-years';
export type ForgetRow = { customerCode: string; forgetOn: string; reason: ForgetReason };

const SEOUL_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 한국 날짜의 오늘(YYYY-MM-DD). */
export function seoulToday(now: Date): string {
  return new Date(now.getTime() + SEOUL_OFFSET_MS).toISOString().slice(0, 10);
}

/** 두 갈래를 코드 하나에 한 줄로. 둘 다에 있으면 member-deleted 를 남긴다. 코드순. */
export function mergeForgetRows(deleted: ForgetRow[], old: ForgetRow[]): ForgetRow[] {
  const byCode = new Map<string, ForgetRow>();
  for (const row of old) byCode.set(row.customerCode, row);
  for (const row of deleted) byCode.set(row.customerCode, row);
  // 코드는 영문 대문자·숫자뿐이라 글자 값 순서로 충분하다 — 로캘 비교는 실행 환경마다 달라질 수 있다.
  return [...byCode.values()].sort((a, b) => (a.customerCode < b.customerCode ? -1 : a.customerCode > b.customerCode ? 1 : 0));
}

/** «지울 코드» 파일 — 로컬의 대응표 정리가 읽는다. 이름·번호는 없다. */
export function toForgetCsv(rows: ForgetRow[]): string {
  return ['customer_code,forget_on,reason', ...rows.map((row) => `${row.customerCode},${row.forgetOn},${row.reason}`)].join('\n') + '\n';
}

type Found = { customer_code: string; forget_on: string };

/**
 * 대응표에서 지울 고객 코드를 고른다. 조회만 한다.
 * 두 갈래 모두 지금 짝이 있는 코드는 뺀다 — 살아 있는 회원의 코드다.
 *   - member-deleted: 영구 삭제된 회원의 코드. 지운 날(한국 날짜)보다 늦은 과거 줄이 있으면 뺀다 — 지운 뒤 다시 주문한 사람이다.
 *   - five-years: 과거 줄의 마지막 주문일이 오늘 − 5년보다 앞선 코드.
 */
export async function selectForgetRows(sql: postgres.Sql, today: string): Promise<ForgetRow[]> {
  // forgotten_at 은 UTC 벽시계다.
  const deleted = await sql<Found[]>`
    select f.customer_code, to_char(f.forget_on, 'YYYY-MM-DD') as forget_on
    from (
      select customer_code, ((forgotten_at at time zone 'UTC') at time zone 'Asia/Seoul')::date as forget_on
      from ledger_forgotten_codes
    ) f
    where not exists (select 1 from ledger_customer_links k where k.customer_code = f.customer_code)
      and not exists (select 1 from ledger_import_lines l where l.customer_code = f.customer_code and l.ordered_on > f.forget_on)`;
  const old = await sql<Found[]>`
    select l.customer_code, to_char(max(l.ordered_on), 'YYYY-MM-DD') as forget_on
    from ledger_import_lines l
    where not exists (select 1 from ledger_customer_links k where k.customer_code = l.customer_code)
    group by l.customer_code
    having max(l.ordered_on) < (${today}::date - interval '5 years')::date`;
  const rows = (found: Found[], reason: ForgetReason): ForgetRow[] =>
    found.map((row) => ({ customerCode: row.customer_code, forgetOn: row.forget_on, reason }));
  return mergeForgetRows(rows(deleted, 'member-deleted'), rows(old, 'five-years'));
}
