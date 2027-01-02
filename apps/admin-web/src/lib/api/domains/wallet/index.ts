'use client';

import { WALLET_SERVICE_BASE_URL } from '@/const';
import type { RefundKind } from './refund-kind';
import {
  PaymentIntentListItem,
  PaymentIntentDetail,
  PaymentIntentListQuery,
  RefundDto,
  RefundListQuery,
  StateTransitionDto,
  PendingBankTransferDto,
  RefundRequestDto,
  PointsBalanceDto,
  PointsEventDto,
  PointsStatsDto,
  BatchEarnResultDto,
  TopPointUserDto,
  PaginatedResponse,
  AdminRecurringBillingOverview,
  RecurringBillingFinanceMonth,
  AdminRecurringBillingRow,
  AdminRecurringBillingListQuery,
  AdminRecurringInvoiceRow,
  AdminRecurringInvoiceListQuery,
  PaymentMethodCatalogDto,
  UpdateCatalogPayload,
  RegionDto,
  CreateRegionPayload,
  UpdateRegionPayload,
  RegionMethodMatrixResponse,
  PutRegionMethodItem,
  AdminCashReceiptDto,
  IssueCashReceiptPayload,
  CashReceiptAttentionList,
  CashReceiptRetryResult,
  CashReceiptAuditRetryResult,
  FeeRateDto,
  CreateFeeRatePayload,
  FeeSummaryDto,
  DailyPaymentsDto,
  DailyPointsDto,
  MembershipRevenueDto,
  OrderRefundsDto,
} from '@/lib/types/dto/wallet';
import { client } from '../../client';

const BASE = WALLET_SERVICE_BASE_URL;

function buildQueryString(query: Record<string, unknown>): string {
  const params = new URLSearchParams();
  Object.entries(query).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      params.append(key, String(value));
    }
  });
  return params.toString();
}

function noRetryIdempotencyConfig() {
  return { ...idempotencyConfig(), retry: 0 };
}

function idempotencyConfig() {
  return {
    headers: { 'Idempotency-Key': crypto.randomUUID() },
  };
}

export const walletApi = {
  // ── Cash Receipts (현금영수증, 관리자) ─────────────────────────────────────

  getCashReceipts: async (intentId: string): Promise<AdminCashReceiptDto[]> => {
    const res = await client.get(
      `${BASE}/v1/admin/cash-receipts?intentId=${encodeURIComponent(intentId)}`
    );
    return res.data;
  },

  issueCashReceipt: async (
    payload: IssueCashReceiptPayload
  ): Promise<AdminCashReceiptDto> => {
    const res = await client.post(
      `${BASE}/v1/admin/cash-receipts`,
      payload,
      idempotencyConfig()
    );
    return res.data;
  },

  listCashReceiptAttention: async (): Promise<CashReceiptAttentionList> => {
    const res = await client.get(`${BASE}/v1/admin/cash-receipts/attention`);

    return res.data;
  },

  countCashReceiptAttention: async (): Promise<{ count: number }> => {
    const res = await client.get(
      `${BASE}/v1/admin/cash-receipts/attention/count`
    );

    return res.data;
  },

  retryCashReceipt: async (
    receiptId: string
  ): Promise<CashReceiptRetryResult> => {
    const res = await client.post(
      `${BASE}/v1/admin/cash-receipts/${encodeURIComponent(receiptId)}/retry`,
      undefined,
      noRetryIdempotencyConfig()
    );

    return res.data;
  },

  retryCashReceiptAudit: async (
    providerReceiptId: string
  ): Promise<CashReceiptAuditRetryResult> => {
    const res = await client.post(
      `${BASE}/v1/admin/cash-receipts/audits/${encodeURIComponent(providerReceiptId)}/retry`,
      undefined,
      noRetryIdempotencyConfig()
    );

    return res.data;
  },

  // ── Payment Intents ──────────────────────────────────────────────────────

  listPaymentIntents: async (
    query: PaymentIntentListQuery
  ): Promise<PaginatedResponse<PaymentIntentListItem>> => {
    const qs = buildQueryString(query as Record<string, unknown>);
    const res = await client.get(
      `${BASE}/v1/admin/payment-intents${qs ? `?${qs}` : ''}`
    );
    return res.data;
  },

  getPaymentIntentDetail: async (id: string): Promise<PaymentIntentDetail> => {
    const res = await client.get(`${BASE}/v1/admin/payment-intents/${id}`);
    return res.data;
  },

  getStateTransitions: async (id: string): Promise<StateTransitionDto[]> => {
    const res = await client.get(
      `${BASE}/v1/admin/payment-intents/${id}/state-transitions`
    );
    return res.data;
  },

  captureIntent: async (id: string): Promise<void> => {
    await client.post(
      `${BASE}/v1/admin/payment-intents/${id}/capture`,
      undefined,
      {
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      }
    );
  },

  cancelIntent: async (id: string): Promise<void> => {
    await client.post(
      `${BASE}/v1/admin/payment-intents/${id}/cancel`,
      undefined,
      {
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      }
    );
  },

  refundIntent: async (
    id: string,
    dto: {
      chargeId: string;
      amount: number;
      kind?: RefundKind;
      reasonMessage?: string;
      refundReceiveAccount?: { bank: string; accountNumber: string; holderName: string };
    }
  ): Promise<RefundDto> => {
    const res = await client.post(
      `${BASE}/v1/admin/payment-intents/${id}/refund`,
      dto,
      {
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      }
    );
    return res.data;
  },

  // ── Refunds ──────────────────────────────────────────────────────────────

  executeBankRefund: async (
    id: string,
    account: NonNullable<RefundDto['refundReceiveAccount']>
  ): Promise<RefundDto & { rejectedCode: string | null }> => {
    const res = await client.post(
      `${BASE}/v1/admin/refunds/${encodeURIComponent(id)}/execute-bank-refund`,
      account,
      idempotencyConfig()
    );

    return res.data;
  },

  confirmRefund: async (id: string): Promise<RefundDto> => {
    const res = await client.post(
      `${BASE}/v1/admin/refunds/${encodeURIComponent(id)}/confirm`,
      undefined,
      { headers: { 'Idempotency-Key': crypto.randomUUID() } }
    );
    return res.data;
  },

  changeRefundKind: async (id: string, kind: RefundKind | null): Promise<RefundDto> => {
    const res = await client.patch(
      `${BASE}/v1/admin/refunds/${encodeURIComponent(id)}/kind`,
      { kind },
      idempotencyConfig()
    );
    return res.data;
  },

  listRefunds: async (
    query: RefundListQuery
  ): Promise<PaginatedResponse<RefundDto>> => {
    const qs = buildQueryString(query as Record<string, unknown>);
    const res = await client.get(
      `${BASE}/v1/admin/refunds${qs ? `?${qs}` : ''}`
    );
    return res.data;
  },

  // ── Bank Transfers ───────────────────────────────────────────────────────

  listPendingBankTransfers: async (
    page?: number,
    limit?: number
  ): Promise<PaginatedResponse<PendingBankTransferDto>> => {
    const qs = buildQueryString({ page, limit });
    const res = await client.get(
      `${BASE}/v1/admin/payment-intents/pending-bank-transfers${qs ? `?${qs}` : ''}`
    );
    return res.data;
  },

  confirmBankTransfer: async (
    id: string,
    depositorNote?: string
  ): Promise<void> => {
    await client.post(
      `${BASE}/v1/admin/payment-intents/${id}/bank-transfer-confirm`,
      { depositorNote },
      { headers: { 'Idempotency-Key': crypto.randomUUID() } }
    );
  },

  // ── Refund requests (무통장 환불 요청 큐) ──────────────────────────────────
  listRefundRequests: async (page?: number, limit?: number): Promise<PaginatedResponse<RefundRequestDto>> => {
    const qs = buildQueryString({ page, limit });
    const res = await client.get(`${BASE}/v1/admin/refund-requests${qs ? `?${qs}` : ''}`);
    return res.data;
  },

  approveRefundRequest: async (id: string, adminNote?: string): Promise<void> => {
    await client.post(
      `${BASE}/v1/admin/refund-requests/${id}/approve`,
      { adminNote },
      { headers: { 'Idempotency-Key': crypto.randomUUID() } }
    );
  },

  rejectRefundRequest: async (id: string, adminNote?: string): Promise<void> => {
    await client.post(
      `${BASE}/v1/admin/refund-requests/${id}/reject`,
      { adminNote },
      idempotencyConfig()
    );
  },

  // ── Points ───────────────────────────────────────────────────────────────

  getPointsStats: async (params?: {
    dateFrom?: string;
    dateTo?: string;
  }): Promise<PointsStatsDto> => {
    const res = await client.get(`${BASE}/v1/admin/points/stats`, { params });
    return res.data;
  },

  getAllPointsEvents: async (params: {
    page?: number;
    limit?: number;
    userId?: string;
    eventType?: string;
    dateFrom?: string;
    dateTo?: string;
  }): Promise<PaginatedResponse<PointsEventDto>> => {
    const res = await client.get(`${BASE}/v1/admin/points/events/all`, {
      params,
    });
    return res.data;
  },

  batchEarnPoints: async (
    userIds: string[],
    amount: number,
    reasonCode?: string,
    expiresAt?: string
  ): Promise<BatchEarnResultDto> => {
    const res = await client.post(
      `${BASE}/v1/admin/points/earn/batch`,
      { userIds, amount, reasonCode, expiresAt },
      {
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      }
    );
    return res.data;
  },

  getTopPointUsers: async (limit?: number): Promise<TopPointUserDto[]> => {
    const res = await client.get(`${BASE}/v1/admin/points/users/top`, {
      params: { limit },
    });
    return res.data;
  },

  processExpiredPoints: async (): Promise<{
    processed: number;
    cancelled: number;
  }> => {
    const res = await client.post(`${BASE}/v1/admin/points/expire`, undefined, {
      headers: { 'Idempotency-Key': crypto.randomUUID() },
    });
    return res.data;
  },

  getPointsBalance: async (userId: string): Promise<PointsBalanceDto> => {
    const res = await client.get(`${BASE}/v1/admin/points/balance`, {
      params: { user_id: userId },
    });
    return res.data;
  },

  getPointsEvents: async (
    userId: string,
    page?: number,
    limit?: number
  ): Promise<PaginatedResponse<PointsEventDto>> => {
    const qs = buildQueryString({ userId, page, limit });
    const res = await client.get(
      `${BASE}/v1/admin/points/events${qs ? `?${qs}` : ''}`
    );
    return res.data;
  },

  earnPoints: async (
    userId: string,
    amount: number,
    reasonCode?: string,
    expiresAt?: string
  ): Promise<void> => {
    await client.post(
      `${BASE}/v1/admin/points/earn`,
      { userId, amount, reasonCode, expiresAt },
      {
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      }
    );
  },

  deductPoints: async (
    userId: string,
    amount: number,
    reasonCode?: string
  ): Promise<void> => {
    await client.post(
      `${BASE}/v1/admin/points/deduct`,
      { userId, amount, reasonCode },
      {
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      }
    );
  },

  cancelEarnPoints: async (
    userId: string,
    earnEventId: string,
    amount?: number,
    reasonCode?: string
  ): Promise<void> => {
    await client.post(
      `${BASE}/v1/admin/points/earn-cancel`,
      {
        userId,
        earnEventId,
        ...(amount !== undefined && { amount }),
        ...(reasonCode && { reasonCode }),
      },
      {
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      }
    );
  },

  // ── Recurring Billing Admin ──────────────────────────────────────────────────

  getRecurringBillingOverview:
    async (): Promise<AdminRecurringBillingOverview> => {
      const res = await client.get(
        `${BASE}/v1/admin/recurring-billing/overview`
      );
      return res.data;
    },

  getRecurringBillingFinance: async (
    month: string,
    months: number
  ): Promise<{ months: RecurringBillingFinanceMonth[] }> => {
    const res = await client.get(
      `${BASE}/v1/admin/recurring-billing/finance?month=${month}&months=${months}`
    );
    return res.data;
  },

  listRecurringBillingItems: async (
    query: AdminRecurringBillingListQuery
  ): Promise<PaginatedResponse<AdminRecurringBillingRow>> => {
    const qs = buildQueryString(query as Record<string, unknown>);
    const res = await client.get(
      `${BASE}/v1/admin/recurring-billing/items${qs ? `?${qs}` : ''}`
    );
    return res.data;
  },

  pollCmsMember: async (id: string): Promise<AdminRecurringBillingRow> => {
    const res = await client.post(
      `${BASE}/v1/admin/recurring-billing/providers/cms/members/${id}/poll`,
      undefined,
      {
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      }
    );
    return res.data;
  },

  pollCmsWithdrawal: async (id: string): Promise<AdminRecurringBillingRow> => {
    const res = await client.post(
      `${BASE}/v1/admin/recurring-billing/providers/cms/withdrawals/${id}/poll`,
      undefined,
      {
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      }
    );
    return res.data;
  },

  // 인보이스(ADR-0027) — 청구 권위 상태 목록 / 수동 집행
  listRecurringInvoices: async (
    query: AdminRecurringInvoiceListQuery
  ): Promise<PaginatedResponse<AdminRecurringInvoiceRow>> => {
    const qs = buildQueryString(query as Record<string, unknown>);
    const res = await client.get(
      `${BASE}/v1/admin/recurring-billing/invoices${qs ? `?${qs}` : ''}`
    );
    return res.data;
  },

  runDueInvoices: async (): Promise<{ message: string }> => {
    const res = await client.post(
      `${BASE}/v1/admin/recurring-billing/invoices/run-due`,
      undefined,
      idempotencyConfig()
    );
    return res.data;
  },

  executeInvoice: async (id: string): Promise<{ message: string }> => {
    const res = await client.post(
      `${BASE}/v1/admin/recurring-billing/invoices/${id}/execute`,
      undefined,
      idempotencyConfig()
    );
    return res.data;
  },

  getAgreementStateByRefs: async (
    refs: string[]
  ): Promise<
    Record<
      string,
      import('@/lib/types/dto/membership').AgreementStateEntry | null
    >
  > => {
    if (!refs.length) return {};
    const params = new URLSearchParams();
    refs.forEach((r) => params.append('refs', r));
    const res = await client.get(
      `${BASE}/v1/admin/recurring-billing/agreement-state-by-refs?${params.toString()}`
    );
    return res.data;
  },

  // ── Payment method catalog (글로벌) ──────────────────────────────────────────

  listPaymentMethodCatalog: async (): Promise<PaymentMethodCatalogDto[]> => {
    const res = await client.get(`${BASE}/v1/admin/payment-methods`);
    return res.data;
  },

  updatePaymentMethodCatalog: async (
    code: string,
    payload: UpdateCatalogPayload
  ): Promise<PaymentMethodCatalogDto> => {
    const res = await client.patch(
      `${BASE}/v1/admin/payment-methods/${encodeURIComponent(code)}`,
      payload,
      idempotencyConfig()
    );
    return res.data;
  },

  // ── Regions ──────────────────────────────────────────────────────────────────

  listRegions: async (): Promise<RegionDto[]> => {
    const res = await client.get(`${BASE}/v1/admin/regions`);
    return res.data;
  },

  createRegion: async (payload: CreateRegionPayload): Promise<RegionDto> => {
    const res = await client.post(
      `${BASE}/v1/admin/regions`,
      payload,
      idempotencyConfig()
    );
    return res.data;
  },

  updateRegion: async (
    code: string,
    payload: UpdateRegionPayload
  ): Promise<RegionDto> => {
    const res = await client.patch(
      `${BASE}/v1/admin/regions/${encodeURIComponent(code)}`,
      payload,
      idempotencyConfig()
    );
    return res.data;
  },

  // ── Region ↔ 결제수단 매핑 ───────────────────────────────────────────────────

  getRegionPaymentMethods: async (
    code: string
  ): Promise<RegionMethodMatrixResponse> => {
    const res = await client.get(
      `${BASE}/v1/admin/regions/${encodeURIComponent(code)}/payment-methods`
    );
    return res.data;
  },

  putRegionPaymentMethods: async (
    code: string,
    items: PutRegionMethodItem[]
  ): Promise<RegionMethodMatrixResponse> => {
    const res = await client.put(
      `${BASE}/v1/admin/regions/${encodeURIComponent(code)}/payment-methods`,
      { items },
      idempotencyConfig()
    );
    return res.data;
  },

  // ── 통계 (수수료율·수수료 요약·멤버십 수입) ─────────────────────────────────

  listFeeRates: async (): Promise<{ items: FeeRateDto[] }> => {
    const res = await client.get(`${BASE}/v1/admin/statistics/fee-rates`);
    return res.data;
  },

  createFeeRate: async (payload: CreateFeeRatePayload): Promise<{ id: string }> => {
    const res = await client.post(
      `${BASE}/v1/admin/statistics/fee-rates`,
      payload,
      idempotencyConfig()
    );
    return res.data;
  },

  deleteFeeRate: async (id: string): Promise<{ deleted: true }> => {
    const res = await client.delete(
      `${BASE}/v1/admin/statistics/fee-rates/${encodeURIComponent(id)}`,
      idempotencyConfig()
    );
    return res.data;
  },

  getFeeSummary: async (from: string, to: string): Promise<FeeSummaryDto> => {
    const res = await client.get(
      `${BASE}/v1/admin/statistics/fees?${buildQueryString({ from, to })}`
    );
    return res.data;
  },

  getDailyPayments: async (from: string, to: string): Promise<DailyPaymentsDto> => {
    const res = await client.get(
      `${BASE}/v1/admin/statistics/payments/daily?${buildQueryString({ from, to })}`
    );
    return res.data;
  },

  getDailyPoints: async (from: string, to: string): Promise<DailyPointsDto> => {
    const res = await client.get(`${BASE}/v1/admin/statistics/points/daily?${buildQueryString({ from, to })}`);
    return res.data;
  },

  getOrderRefunds: async (from: string, to: string): Promise<OrderRefundsDto> => {
    const res = await client.get(`${BASE}/v1/admin/statistics/order-refunds?${buildQueryString({ from, to })}`);
    return res.data;
  },

  getMembershipRevenue: async (from: string, to: string): Promise<MembershipRevenueDto> => {
    const res = await client.get(
      `${BASE}/v1/admin/statistics/membership-revenue?${buildQueryString({ from, to })}`
    );
    return res.data;
  },
};
