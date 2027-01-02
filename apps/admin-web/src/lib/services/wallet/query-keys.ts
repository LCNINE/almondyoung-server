import type {
  PaymentIntentListQuery,
  RefundListQuery,
} from '@/lib/types/dto/wallet';

export const walletQueryKeys = {
  all: ['wallet'] as const,

  // Payment intents
  intents: () => [...walletQueryKeys.all, 'intents'] as const,
  intentList: (query: PaymentIntentListQuery) =>
    [...walletQueryKeys.intents(), 'list', query] as const,
  intentDetail: (id: string) => [...walletQueryKeys.intents(), id] as const,
  refundWait: (id: string) =>
    [...walletQueryKeys.intentDetail(id), 'refund-wait'] as const,
  stateTransitions: (id: string) =>
    [...walletQueryKeys.intents(), id, 'state-transitions'] as const,

  // Refunds
  refunds: () => [...walletQueryKeys.all, 'refunds'] as const,
  refundList: (query: RefundListQuery) =>
    [...walletQueryKeys.refunds(), 'list', query] as const,

  // Refund requests (무통장 환불 요청 큐)
  refundRequests: () => [...walletQueryKeys.all, 'refund-requests'] as const,
  refundRequestList: (page?: number, limit?: number) =>
    [...walletQueryKeys.refundRequests(), 'list', { page, limit }] as const,

  // 효성 현금영수증 확인 필요
  cashReceiptAttention: () =>
    [...walletQueryKeys.all, 'cash-receipt-attention'] as const,
  cashReceiptAttentionList: () =>
    [...walletQueryKeys.cashReceiptAttention(), 'list'] as const,
  cashReceiptAttentionCount: () =>
    [...walletQueryKeys.cashReceiptAttention(), 'count'] as const,

  // Bank transfers
  bankTransfers: () => [...walletQueryKeys.all, 'bank-transfers'] as const,
  bankTransferList: (page?: number, limit?: number) =>
    [...walletQueryKeys.bankTransfers(), 'list', { page, limit }] as const,

  // Points
  points: () => [...walletQueryKeys.all, 'points'] as const,
  pointsBalance: (userId: string) =>
    [...walletQueryKeys.points(), 'balance', userId] as const,
  pointsEvents: (userId: string, page?: number, limit?: number) =>
    [...walletQueryKeys.points(), 'events', userId, { page, limit }] as const,
  pointsStats: (params?: { dateFrom?: string; dateTo?: string }) =>
    [...walletQueryKeys.points(), 'stats', params] as const,
  allPointsEvents: (params: object) =>
    [...walletQueryKeys.points(), 'events', 'all', params] as const,
  topUsers: (limit?: number) =>
    [...walletQueryKeys.points(), 'users', 'top', { limit }] as const,

  // Payment method catalog
  catalog: () => [...walletQueryKeys.all, 'catalog'] as const,

  // Regions
  regions: () => [...walletQueryKeys.all, 'regions'] as const,
  regionMethods: (code: string) =>
    [...walletQueryKeys.regions(), code, 'payment-methods'] as const,

  // 통계 (수수료율·수수료 요약·멤버십 수입)
  statistics: () => [...walletQueryKeys.all, 'statistics'] as const,
  feeRates: () => [...walletQueryKeys.statistics(), 'fee-rates'] as const,
  feeSummary: (from: string, to: string) =>
    [...walletQueryKeys.statistics(), 'fees', { from, to }] as const,
  dailyPayments: (from: string, to: string) =>
    [...walletQueryKeys.statistics(), 'payments-daily', { from, to }] as const,
  dailyPoints: (from: string, to: string) =>
    [...walletQueryKeys.statistics(), 'points-daily', { from, to }] as const,
  orderRefunds: (from: string, to: string) =>
    [...walletQueryKeys.all, 'statistics', 'order-refunds', { from, to }] as const,
  membershipRevenue: (from: string, to: string) =>
    [...walletQueryKeys.statistics(), 'membership-revenue', { from, to }] as const,
} as const;
