'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { askLedger } from '@/features/customer-ledger/lib/ask-flow';
import { recentQuestions } from '@/features/customer-ledger/lib/recent-questions';
import { ledgerAskApi } from '@/lib/api/domains/ai/ledger-ask';
import {
  ledgerApi,
  type LedgerBin,
  type LedgerExample,
  type LedgerResult,
  type LedgerZoom,
} from '@/lib/api/domains/analytics/ledger';
import type { PermissionRequirement } from '@/lib/auth/mutation-permission';
import { ledgerQueryKeys } from './ledger-keys';

const STALE_MS = 5 * 60 * 1000;

/**
 * 답과, 그 답이 어느 질문·단위·묶음의 것인지. 단위나 묶음을 바꾸는 동안 화면은 앞 답을 남겨 두는데,
 * 앞 답은 앞 단위로 그려야 하므로 답이 자기 조건을 들고 있는다.
 */
export interface LedgerRun {
  specId: string;
  zoom: LedgerZoom;
  bin: LedgerBin | null;
  result: LedgerResult;
}

export function useLedgerExamples() {
  return useQuery({
    queryKey: ledgerQueryKeys.examples(),
    queryFn: ledgerApi.examples,
    staleTime: STALE_MS,
  });
}

/** 내가 글로 물어 통과한 질문 — 예시와 같은 모양으로 바꿔 화면이 같은 길로 답을 그린다. 같은 질문은 하나만. */
export function useLedgerRecent() {
  return useQuery({
    queryKey: ledgerQueryKeys.recent(),
    queryFn: async (): Promise<LedgerExample[]> =>
      recentQuestions(await ledgerApi.recent()),
    staleTime: STALE_MS,
  });
}

/**
 * 글로 묻는다. 틀린 명세의 다시 묻기는 askLedger 가 한 번만 한다 — 여기서 또 재시도하면 AI 를 더 부른다.
 * 통과한 질문은 최근 질문에 새로 들어가므로 그 목록을 다시 읽는다.
 */
export function useLedgerAsk() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (question: string) => askLedger(ledgerAskApi.ask, question),
    onSuccess: (outcome) => {
      if (outcome.kind === 'ok')
        void queryClient.invalidateQueries({
          queryKey: ledgerQueryKeys.recent(),
        });
    },
    retry: false,
  });
}
useLedgerAsk.permission = [
  'analytics.ledger.read',
] as const satisfies PermissionRequirement;

/** 한 번에 하나만 도는 서버라 다시 시도하거나 창을 오갈 때 다시 묻지 않는다. */
export function useLedgerRun(
  example: LedgerExample | null,
  zoom: LedgerZoom,
  bin: LedgerBin | null
) {
  return useQuery({
    queryKey: ledgerQueryKeys.run(example?.id ?? '', zoom, bin),
    queryFn: async (): Promise<LedgerRun> => {
      if (!example) throw new Error('질문이 없습니다');
      return {
        specId: example.id,
        zoom,
        bin,
        result: await ledgerApi.run(example.spec, zoom, bin),
      };
    },
    enabled: example !== null,
    staleTime: STALE_MS,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function useLedgerMatched(
  example: LedgerExample | null,
  enabled: boolean
) {
  return useQuery({
    queryKey: ledgerQueryKeys.matched(example?.id ?? ''),
    queryFn: async () => {
      if (!example) throw new Error('질문이 없습니다');
      return ledgerApi.matched(example.spec);
    },
    enabled: enabled && example !== null,
    staleTime: STALE_MS,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function useLedgerCell(
  key: string,
  period: string,
  zoom: LedgerZoom,
  enabled: boolean
) {
  return useQuery({
    queryKey: ledgerQueryKeys.cell(key, period, zoom),
    queryFn: () => ledgerApi.cell(key, period, zoom),
    enabled,
    staleTime: STALE_MS,
    retry: false,
    refetchOnWindowFocus: false,
  });
}
