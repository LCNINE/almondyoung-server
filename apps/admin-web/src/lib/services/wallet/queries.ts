'use client';

import { walletApi } from '@/lib/api/domains/wallet';
import { analyticsApi } from '@/lib/api/domains/analytics';
import { salesOrders } from '@/lib/api/domains/orders';
import { medusaOrderApi } from '@/lib/api/domains/medusa';
import type {
  PaymentIntentListQuery,
  RefundListQuery,
} from '@/lib/types/dto/wallet';
import {
  keepPreviousData,
  useQuery,
  useSuspenseQuery,
} from '@tanstack/react-query';
import { subtractReflectedRefunds } from './order-refunds';
import { walletQueryKeys } from './query-keys';

// ── Payment Intents ────────────────────────────────────────────────────────

export const usePaymentIntentList = (
  query: PaymentIntentListQuery,
  options?: { enabled?: boolean },
) => {
  return useQuery({
    queryKey: walletQueryKeys.intentList(query),
    queryFn: () => walletApi.listPaymentIntents(query),
    staleTime: 30 * 1000,
    placeholderData: keepPreviousData,
    enabled: options?.enabled ?? true,
  });
};

export const usePaymentIntentDetail = (id: string) => {
  return useSuspenseQuery({
    queryKey: walletQueryKeys.intentDetail(id),
    queryFn: () => walletApi.getPaymentIntentDetail(id),
    staleTime: 30 * 1000,
  });
};

export const useStateTransitions = (id: string) => {
  return useSuspenseQuery({
    queryKey: walletQueryKeys.stateTransitions(id),
    queryFn: () => walletApi.getStateTransitions(id),
    staleTime: 30 * 1000,
  });
};

// ── Refunds ────────────────────────────────────────────────────────────────

export const useRefundList = (query: RefundListQuery) => {
  return useQuery({
    queryKey: walletQueryKeys.refundList(query),
    queryFn: () => walletApi.listRefunds(query),
    staleTime: 30 * 1000,
    placeholderData: keepPreviousData,
  });
};

/**
 * 정체 보드의 «송금 대기» — 대기 환불 한 쪽(최대 PENDING_TRANSFER_LIMIT). 키가 환불 목록과 같은 갈래라 [완료 처리]가 같이 다시 읽힌다.
 * 송금 대기 행은 취소가 반영될 때(보드 밖에서) 생기므로 보드 목록과 같은 주기로 다시 읽는다.
 */
export const PENDING_TRANSFER_LIMIT = 100;
export const usePendingRefunds = (options: { enabled: boolean }) => {
  const query: RefundListQuery = { status: 'PENDING', page: 1, limit: PENDING_TRANSFER_LIMIT };
  return useQuery({
    queryKey: walletQueryKeys.refundList(query),
    queryFn: () => walletApi.listRefunds(query),
    staleTime: 30 * 1000,
    refetchInterval: 60_000,
    enabled: options.enabled,
  });
};

// ── Refund Requests (무통장 환불 요청 큐) ────────────────────────────────────

export const useRefundRequests = (page?: number, limit?: number, options: { enabled?: boolean } = {}) => {
  return useQuery({
    enabled: options.enabled ?? true,
    queryKey: walletQueryKeys.refundRequestList(page, limit),
    queryFn: () => walletApi.listRefundRequests(page, limit),
    staleTime: 30 * 1000,
    placeholderData: keepPreviousData,
  });
};

// ── 효성 현금영수증 확인 필요 ────────────────────────────────────────────────

export const useCashReceiptAttention = (options: { enabled?: boolean } = {}) => {
  return useQuery({
    enabled: options.enabled ?? true,
    queryKey: walletQueryKeys.cashReceiptAttentionList(),
    queryFn: () => walletApi.listCashReceiptAttention(),
    staleTime: 30 * 1000,
  });
};

export const useCashReceiptAttentionCount = (options: { enabled?: boolean } = {}) => {
  return useQuery({
    enabled: options.enabled ?? true,
    queryKey: walletQueryKeys.cashReceiptAttentionCount(),
    queryFn: () => walletApi.countCashReceiptAttention(),
    staleTime: 30 * 1000,
  });
};

// ── Bank Transfers ─────────────────────────────────────────────────────────

export const usePendingBankTransfers = (page?: number, limit?: number, options: { enabled?: boolean } = {}) => {
  return useQuery({
    enabled: options.enabled ?? true,
    queryKey: walletQueryKeys.bankTransferList(page, limit),
    queryFn: () => walletApi.listPendingBankTransfers(page, limit),
    staleTime: 30 * 1000,
    placeholderData: keepPreviousData,
  });
};

// ── Points ─────────────────────────────────────────────────────────────────

export const usePointsBalance = (userId: string) => {
  return useQuery({
    queryKey: walletQueryKeys.pointsBalance(userId),
    queryFn: () => walletApi.getPointsBalance(userId),
    staleTime: 30 * 1000,
    enabled: !!userId,
  });
};

export const usePointsEvents = (
  userId: string,
  page?: number,
  limit?: number
) => {
  return useQuery({
    queryKey: walletQueryKeys.pointsEvents(userId, page, limit),
    queryFn: () => walletApi.getPointsEvents(userId, page, limit),
    staleTime: 30 * 1000,
    enabled: !!userId,
    placeholderData: keepPreviousData,
  });
};

export const usePointsStats = (params?: {
  dateFrom?: string;
  dateTo?: string;
}) => {
  return useQuery({
    queryKey: walletQueryKeys.pointsStats(params),
    queryFn: () => walletApi.getPointsStats(params),
    staleTime: 60 * 1000,
  });
};

export const useAllPointsEvents = (params: {
  page?: number;
  limit?: number;
  userId?: string;
  eventType?: string;
  dateFrom?: string;
  dateTo?: string;
}) => {
  return useQuery({
    queryKey: walletQueryKeys.allPointsEvents(params),
    queryFn: () => walletApi.getAllPointsEvents(params),
    staleTime: 30 * 1000,
    placeholderData: keepPreviousData,
  });
};

export const useTopPointUsers = (limit?: number) => {
  return useQuery({
    queryKey: walletQueryKeys.topUsers(limit),
    queryFn: () => walletApi.getTopPointUsers(limit),
    staleTime: 60 * 1000,
  });
};

// ── Payment method catalog & regions ─────────────────────────────────────────

export const usePaymentMethodCatalog = () => {
  return useQuery({
    queryKey: walletQueryKeys.catalog(),
    queryFn: () => walletApi.listPaymentMethodCatalog(),
    staleTime: 30 * 1000,
  });
};

export const useRegions = () => {
  return useQuery({
    queryKey: walletQueryKeys.regions(),
    queryFn: () => walletApi.listRegions(),
    staleTime: 30 * 1000,
  });
};

// ── 통계 (수수료율·수수료 요약·멤버십 수입) ─────────────────────────────────

export const useFeeRates = () => {
  return useQuery({
    queryKey: walletQueryKeys.feeRates(),
    queryFn: () => walletApi.listFeeRates(),
    staleTime: 30 * 1000,
  });
};

export const useFeeSummary = (from: string, to: string, options?: { enabled?: boolean }) => {
  return useQuery({
    queryKey: walletQueryKeys.feeSummary(from, to),
    queryFn: () => walletApi.getFeeSummary(from, to),
    enabled: options?.enabled ?? true,
    staleTime: 60 * 1000,
    placeholderData: keepPreviousData,
  });
};

export const useDailyPoints = (from: string, to: string) => {
  return useQuery({
    queryKey: walletQueryKeys.dailyPoints(from, to),
    queryFn: () => walletApi.getDailyPoints(from, to),
    staleTime: 60 * 1000,
  });
};

export const useDailyPayments = (from: string, to: string) => {
  return useQuery({
    queryKey: walletQueryKeys.dailyPayments(from, to),
    queryFn: () => walletApi.getDailyPayments(from, to),
    staleTime: 60 * 1000,
    placeholderData: keepPreviousData,
  });
};

/**
 * 상품 주문 환불 중 순매출에서 아직 빠지지 않은 몫 — 목표 달성액·회사 매출 차감용.
 * 주문 취소·환불로 이미 빠진 몫은 덜어 낸다. 실패해도 화면은 «환불 미반영»으로 계속 그린다.
 */
export const useOrderRefunds = (from: string, to: string, enabled = true) => {
  return useQuery({
    queryKey: walletQueryKeys.orderRefunds(from, to),
    queryFn: async () => {
      const [refunds, reflected] = await Promise.all([
        walletApi.getOrderRefunds(from, to),
        analyticsApi.getReflectedOrderRefunds(from, to),
      ]);

      return subtractReflectedRefunds(refunds, reflected.series);
    },
    staleTime: 60 * 1000,
    enabled,
    retry: 1,
  });
};

export const useMembershipRevenue = (from: string, to: string) => {
  return useQuery({
    queryKey: walletQueryKeys.membershipRevenue(from, to),
    queryFn: () => walletApi.getMembershipRevenue(from, to),
    staleTime: 60 * 1000,
    placeholderData: keepPreviousData,
  });
};

export const useRegionPaymentMethods = (code: string | null) => {
  return useQuery({
    queryKey: walletQueryKeys.regionMethods(code ?? ''),
    queryFn: () => walletApi.getRegionPaymentMethods(code as string),
    staleTime: 30 * 1000,
    enabled: !!code,
  });
};

// 결제 상세의 환불·결제취소 제한 판단. 결제 상태가 바뀌면 다시 읽도록 결제 키 아래에 둔다
export const usePrintStatusByIntent = (intentId: string) => {
  return useQuery({
    queryKey: [...walletQueryKeys.intentDetail(intentId), 'print-status'],
    queryFn: () => salesOrders.printStatusByIntent(intentId),
    staleTime: 30 * 1000,
  });
};

// 전액 환불을 기다리는 주문. 기다리는 동안만 1분마다 다시 읽는다
export const useRefundWait = (intentId: string) => {
  return useQuery({
    queryKey: walletQueryKeys.refundWait(intentId),
    queryFn: () => salesOrders.refundWait(intentId),
    staleTime: 30 * 1000,
    refetchInterval: (query) =>
      query.state.data && query.state.data.outcome === null ? 60_000 : false,
  });
};

// 수집 전 결제에만 켠다. Medusa 를 부르는 건 그 드문 화면에서뿐이다
export const useMedusaOrderBySession = (sessionId: string | null, enabled: boolean) => {
  return useQuery({
    queryKey: ['medusa', 'payment-session-order', sessionId],
    queryFn: () => medusaOrderApi.getOrderByPaymentSession(sessionId as string),
    staleTime: 60 * 1000,
    retry: false,
    enabled: enabled && sessionId !== null,
  });
};
