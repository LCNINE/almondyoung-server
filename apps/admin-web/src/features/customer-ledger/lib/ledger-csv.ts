import { buildCsv } from '@/lib/csv/build-csv';
import type { LedgerList } from '@/lib/api/domains/analytics/ledger';

/** 명단 파일. 연락처는 없다 — 첫 칸의 고객 키로 로컬 추출기가 붙인다. */
export function ledgerListCsv(list: LedgerList): string {
  return buildCsv(['고객 키', ...list.columns.slice(1)], list.rows);
}

export function ledgerListFileName(today: string): string {
  return `고객명단-${today.replaceAll('-', '')}.csv`;
}
