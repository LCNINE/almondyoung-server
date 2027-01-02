'use client';

// src/lib/services/channel/queries.ts
// 주문 수집 실패(미매핑 주문) 격리 큐 쿼리 훅

import { useQuery } from '@tanstack/react-query';
import { channelQueryKeys } from './query-keys';
import {
  QUARANTINE_LIST_LIMIT,
  orderCollectionFailuresClient,
  type FailureListFilter,
} from '@/lib/api/domains/channel/order-collection-failures.client';
import { orderCollectionClient } from '@/lib/api/domains/channel/order-collection.client';
import { marketStockIssuesClient } from '@/lib/api/domains/channel/market-stock-issues.client';
import { orderReconcileFindingsClient } from '@/lib/api/domains/channel/order-reconcile-findings.client';
import { reservationReconcileRunsClient } from '@/lib/api/domains/channel/reservation-reconcile-runs.client';
import { reservationRunsRefetchInterval } from '@/features/order/channel-mismatches/display';
import type { MismatchListScope } from '@/lib/api/domains/channel/order-reconcile-findings.shape';

/**
 * 격리 목록. 반환값은 `{ count, data, limit, truncated }` — 표와 배지가 같은 판을 공유한다.
 *
 * `limit` 을 명시해 보낸다: 서버 기본값 50 을 그대로 쓰면 개통 직후 수백 건이 격리되는 구간에서
 * 말없이 앞의 50건만 보인다. 상한에 닿으면 `truncated` 가 서고, 화면이 그 사실을 그린다.
 */
export function useQuarantinedFailures(
  params: FailureListFilter & { limit?: number; offset?: number } = {},
  enabled = true
) {
  const query = {
    status: 'quarantined',
    limit: QUARANTINE_LIST_LIMIT,
    ...params,
  };
  return useQuery({
    queryKey: channelQueryKeys.failuresList(query),
    queryFn: () => orderCollectionFailuresClient.list(query),
    enabled,
  });
}

export function useQuarantineCount(filter: FailureListFilter, enabled = true) {
  const query = { status: 'quarantined', ...filter };
  return useQuery({
    queryKey: channelQueryKeys.failuresCount(query),
    queryFn: () => orderCollectionFailuresClient.count(query),
    enabled,
  });
}

// `useFailureDetail` 은 삭제했다. 호출부가 한 곳도 없었고(상세 다이얼로그는 목록 행을 그대로
// 받는다), 목록과 같은 이중 unwrap 버그를 안고 있어 되살아나면 같은 사고를 다시 낸다.
// 상세 단건 조회가 필요해지면 `orderCollectionFailuresClient.get` 위에 새로 쓰면 된다.

/** 정체 보드 0단계 — 격리 건수. 목록(상한 200)과 달리 진짜 건수다. */
export function useQuarantineSummary(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: channelQueryKeys.summary,
    queryFn: () => orderCollectionFailuresClient.summary(),
    enabled: options?.enabled ?? true,
    refetchInterval: 60_000,
  });
}

/** 정체 보드 0단계 — 열린 «채널과 어긋남» 요약. 못 읽으면 isError 로 남는다(0 으로 보지 않는다). */
export function useMismatchSummary(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: channelQueryKeys.mismatchSummary,
    queryFn: () => orderReconcileFindingsClient.summary(),
    refetchInterval: 60_000,
    enabled: options.enabled ?? true,
  });
}

/**
 * «채널과 어긋남» 목록. 기본은 열린 것만, 토글로 해소·종결까지.
 * 전역 기본(staleTime 5분·포커스 재조회 끔)이면 대사 주기가 해소한 행이 버튼을 단 채 남고,
 * 504(서버는 계속 처리) 뒤에도 새로 읽지 않는다 — 요약과 같은 60초로 스스로 따라잡게 한다.
 */
export function useMismatches(scope: MismatchListScope) {
  return useQuery({
    queryKey: channelQueryKeys.mismatchList(scope),
    queryFn: () => orderReconcileFindingsClient.list(scope),
    refetchInterval: 60_000,
  });
}

/** «Medusa 예약 대사가 멈췄어요»(#1247) — 열린 멈춘 회차와 마지막 회차. 대사 주기가 따라잡도록 60초로 다시 읽는다. */
/** 회차가 도는 중이면(고치기 직후 포함) 10초, 아니면 1분마다 다시 읽는다 */
export function useReservationReconcileRuns() {
  return useQuery({
    queryKey: channelQueryKeys.reservationRuns,
    queryFn: () => reservationReconcileRunsClient.overview(),
    refetchInterval: (query) =>
      reservationRunsRefetchInterval(query.state.data),
  });
}

/** 마켓 재고 전송 문제(#1246). 전송은 매분 다시 하므로 1분마다 다시 읽는다 */
export function useMarketStockIssues(enabled: boolean) {
  return useQuery({
    queryKey: channelQueryKeys.marketStockIssues,
    queryFn: () => marketStockIssuesClient.list(),
    refetchInterval: 60_000,
    enabled,
  });
}

/** 채널별 주문 수집 상태. 수집이 도는 동안은 짧게 다시 읽는다 */
export function useOrderCollectionStatus(options: { following: boolean }) {
  return useQuery({
    queryKey: channelQueryKeys.orderCollection,
    queryFn: () => orderCollectionClient.status(),
    staleTime: 0,
    refetchInterval: (query) =>
      options.following || query.state.data?.some((row) => row.running)
        ? 3_000
        : 60_000,
  });
}
