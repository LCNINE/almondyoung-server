import type { LedgerBin, LedgerZoom } from '@/lib/api/domains/analytics/ledger';

const KEY = ['analytics', 'ledger'] as const;

/** 묶음이 없으면 null 로 적는다 — undefined 가 든 키는 무효화가 조용히 안 먹는다. */
export const ledgerQueryKeys = {
  examples: () => [...KEY, 'examples'] as const,
  /** 내가 글로 물어 통과한 질문(새것부터) */
  recent: () => [...KEY, 'recent'] as const,
  run: (specId: string, zoom: LedgerZoom, bin: LedgerBin | null) =>
    [...KEY, 'run', specId, zoom, bin] as const,
  matched: (specId: string) => [...KEY, 'matched', specId] as const,
  cell: (key: string, period: string, zoom: LedgerZoom) =>
    [...KEY, 'cell', key, period, zoom] as const,
};
