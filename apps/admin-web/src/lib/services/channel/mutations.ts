'use client';

// src/lib/services/channel/mutations.ts
// 주문 수집 실패(미매핑 주문) 격리 큐 뮤테이션 훅

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { channelQueryKeys } from './query-keys';
import { orderCollectionFailuresClient } from '@/lib/api/domains/channel/order-collection-failures.client';
import { orderCollectionClient } from '@/lib/api/domains/channel/order-collection.client';
import { orderReconcileFindingsClient } from '@/lib/api/domains/channel/order-reconcile-findings.client';
import { reservationReconcileRunsClient } from '@/lib/api/domains/channel/reservation-reconcile-runs.client';
import type { PermissionRequirement } from '@/lib/auth/mutation-permission';

export function useReplayFailure() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => orderCollectionFailuresClient.replay(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: channelQueryKeys.failures,
      });
    },
  });
}
useReplayFailure.permission = ['order.order.write'] as const satisfies PermissionRequirement;

/**
 * [다시 배달]. 성공·실패와 무관하게 무효화한다 — 서버는 실패(500)도 시도로 기록하므로
 * (`recordAttempt(id, 'error: …')`) 성공일 때만 갱신하면 시도 수·마지막 결과가 옛 값으로 남는다.
 */
export function useRedeliverMismatch() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => orderReconcileFindingsClient.redeliver(id),
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: channelQueryKeys.mismatches,
      });
    },
  });
}
useRedeliverMismatch.permission = ['order.order.write'] as const satisfies PermissionRequirement;

/** 종결. 실패(404 — 그 사이 해소·종결됨)여도 무효화해 그 행이 버튼을 단 채 남지 않게 한다 */
export function useCloseMismatch() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, memo }: { id: string; memo: string }) =>
      orderReconcileFindingsClient.close(id, memo),
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: channelQueryKeys.mismatches,
      });
    },
  });
}
useCloseMismatch.permission = ['order.order.write'] as const satisfies PermissionRequirement;

/** [확인했으니 고치기]. 실패(409 — 그 사이 닫힘)여도 무효화해 닫힌 회차가 버튼을 단 채 남지 않게 한다 */
export function useApplyReservationRun() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => reservationReconcileRunsClient.apply(id),
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: channelQueryKeys.reservationRuns,
      });
    },
  });
}
useApplyReservationRun.permission = ['order.order.write'] as const satisfies PermissionRequirement;

export function useCloseReservationRun() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      reservationReconcileRunsClient.close(id, reason),
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: channelQueryKeys.reservationRuns,
      });
    },
  });
}
useCloseReservationRun.permission = ['order.order.write'] as const satisfies PermissionRequirement;

/** 채널 하나의 주문을 지금 가져온다. 끝났는지는 수집 상태로 본다 */
export function useRunOrderCollection() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: orderCollectionClient.run,
    onSettled: async () => {
      // 실행 전에 보낸 조회가 늦게 와 끝난 것으로 읽히지 않게 한다
      await queryClient.cancelQueries({
        queryKey: channelQueryKeys.orderCollection,
      });
      void queryClient.invalidateQueries({
        queryKey: channelQueryKeys.orderCollection,
      });
    },
  });
}
useRunOrderCollection.permission = ['order.order.write'] as const satisfies PermissionRequirement;
