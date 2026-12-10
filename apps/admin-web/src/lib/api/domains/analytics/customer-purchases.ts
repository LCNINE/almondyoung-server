import { client } from '@/lib/api/client';
import { ANALYTICS_SERVICE_BASE_URL } from '@/const/api-const';
import { parsePiiHeaders, type PiiMeta } from '@/lib/pii/pii-notices';

export const CUSTOMER_PURCHASE_SORT_KEYS = [
  'netAmount',
  'grossAmount',
  'refundedAmount',
  'orderCount',
  'averageOrderValue',
  'lastPurchaseOn',
  'firstPurchaseOn',
  'daysSinceLastPurchase',
  'averageRepurchaseCycleDays',
] as const;
export type CustomerPurchaseSortKey = (typeof CUSTOMER_PURCHASE_SORT_KEYS)[number];

export interface CustomerPurchaseFilter {
  sort?: CustomerPurchaseSortKey;
  order?: 'asc' | 'desc';
  q?: string;
  minNet?: number;
  maxNet?: number;
  minOrders?: number;
  repeat?: boolean;
  minDaysSince?: number;
  maxDaysSince?: number;
  marketingOnly?: boolean;
}

export interface CustomerPurchaseListQuery extends CustomerPurchaseFilter {
  page: number;
  limit: number;
}

/** 한 고객의 구매 지표. 금액은 최초 주문금액 − 성공 환불, 구매일은 한국 날짜, 같은 날 여러 번은 한 번의 구매일이다. */
export interface CustomerPurchaseMetrics {
  userId: string;
  grossAmount: number;
  refundedAmount: number;
  netAmount: number;
  orderCount: number;
  averageOrderValue: number;
  purchaseDays: number;
  isRepeatCustomer: boolean;
  averageRepurchaseCycleDays: number | null;
  firstPurchaseOn: string;
  lastPurchaseOn: string;
  daysSinceLastPurchase: number;
}

export interface CustomerPurchaseRow extends CustomerPurchaseMetrics {
  loginId: string;
  /** 원문 보기 권한이 없으면 가려진 값 */
  username: string;
  phoneNumber: string | null;
  marketingConsent: boolean;
}

export interface CustomerPurchasePage {
  data: CustomerPurchaseRow[];
  total: number;
  page: number;
  limit: number;
}

export interface CustomerPurchaseSummary {
  buyers: number;
  repeatBuyers: number;
  repurchaseRate: number | null;
  netAmount: number;
  orderCount: number;
  averageOrderValue: number | null;
  medianRepurchaseCycleDays: number | null;
}

function toParams(query: CustomerPurchaseFilter & { page?: number; limit?: number }): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  return params;
}

const BASE = `${ANALYTICS_SERVICE_BASE_URL}/customer-purchases`;

export const customerPurchasesApi = {
  list: async (query: CustomerPurchaseListQuery): Promise<CustomerPurchasePage> => {
    const response = await client.get<CustomerPurchasePage>(`${BASE}?${toParams(query).toString()}`);
    return response.data;
  },

  /** 같은 필터의 전체 행. 사유는 접속기록에 남는다(서버가 5~200자를 다시 본다). */
  exportRows: async (filter: CustomerPurchaseFilter, reason: string): Promise<{ rows: CustomerPurchaseRow[]; pii: PiiMeta | null }> => {
    const response = await client.get<{ rows: CustomerPurchaseRow[] }>(`${BASE}/export?${toParams(filter).toString()}`, {
      headers: { 'x-pii-export-reason': encodeURIComponent(reason) },
    });
    const pii = parsePiiHeaders((name) => {
      const value: unknown = response.headers[name];
      return typeof value === 'string' ? value : undefined;
    });
    return { rows: response.data.rows, pii };
  },

  detail: async (userId: string): Promise<CustomerPurchaseMetrics | null> => {
    const response = await client.get<CustomerPurchaseMetrics | null>(`${BASE}/${encodeURIComponent(userId)}`);
    return response.data || null;
  },

  summary: async (): Promise<CustomerPurchaseSummary> => {
    const response = await client.get<CustomerPurchaseSummary>(
      `${ANALYTICS_SERVICE_BASE_URL}/statistics/customers/purchase-summary`,
    );
    return response.data;
  },
};
