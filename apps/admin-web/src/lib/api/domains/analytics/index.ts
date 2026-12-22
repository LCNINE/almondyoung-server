import { client } from '@/lib/api/client';
import { ANALYTICS_SERVICE_BASE_URL } from '@/const/api-const';

export type Granularity = 'day' | 'month' | 'year';

export interface StatisticsRangeQuery {
  from: string;
  to: string;
  channel?: string;
  granularity?: Granularity;
}

export interface RevenueTotals {
  grossRevenue: number;
  cancelledAmount: number;
  refundedAmount: number;
  /** 취소가 취소일에 귀속되므로 음수가 될 수 있다 — 화면에서 숨기지 말고 표기한다 */
  netRevenue: number;
  ordersCount: number;
}

export interface SalesKpis extends RevenueTotals {
  avgOrderValue: number | null;
  cancelRefundRate: number | null;
}

export interface SalesStatistics {
  range: { from: string; to: string };
  previousRange: { from: string; to: string };
  kpis: SalesKpis;
  previousKpis: SalesKpis;
  series: Array<{ bucket: string } & RevenueTotals>;
  channels: Array<{ salesChannel: string } & RevenueTotals>;
  cancelReasons: Array<{ reason: string; count: number }>;
}

export interface ProductRankingRow extends RevenueTotals {
  masterId: string;
  name: string | null;
  quantitySold: number;
  previousNetRevenue: number;
}

export interface ProductStatistics {
  range: { from: string; to: string };
  previousRange: { from: string; to: string };
  page: number;
  variantPage: number;
  limit: number;
  rankingTotalItems: number;
  variantTotalItems: number;
  ranking: ProductRankingRow[];
  categories: Array<{ categoryId: string; categoryName: string | null; grossRevenue: number; quantitySold: number }>;
  variants: Array<{
    variantId: string;
    variantName: string | null;
    isDefault: boolean;
    masterId: string;
    masterName: string | null;
    quantitySold: number;
    grossRevenue: number;
  }>;
}

export type ProductSort = 'revenue' | 'quantity' | 'orders';
export type ProductSortOrder = 'desc' | 'asc';

export interface ProductStatisticsQuery extends StatisticsRangeQuery {
  sort?: ProductSort;
  limit?: number;
  order?: ProductSortOrder;
  page?: number;
  variantPage?: number;
}

export interface UnsoldProductRow {
  masterId: string;
  name: string | null;
  /** 전 기간 통틀어 마지막 판매일. null 이면 집계 이래 판매 기록 없음 */
  lastSoldDate: string | null;
}

export interface UnsoldProductsResult {
  range: { from: string; to: string };
  total: number;
  page: number;
  limit: number;
  items: UnsoldProductRow[];
}

export interface CustomerStatistics {
  range: { from: string; to: string };
  lifetime: {
    customersTotal: number;
    repeatCustomers: number;
    repurchaseRate: number | null;
    ordersTotal: number;
    totalRevenue: number;
    avgRevenuePerCustomer: number | null;
  };
  newCustomers: Array<{ bucket: string; count: number }>;
  lifetimeDistribution: Array<{ bucket: string; count: number }>;
  membershipTrend: Array<{ aggDate: string; tierId: string; membersCount: number }>;
  cancellationReasons: Array<{ reasonCode: string; count: number }>;
  tierRevenue: Array<{
    tierId: string;
    grossRevenue: number;
    ordersCount: number;
    customersCount: number;
    avgOrderValue: number | null;
  }>;
}

export interface CustomerInsightsQuery {
  from: string;
  to: string;
  limit?: number;
  minBuyers?: number;
  page?: number;
}

export interface CohortRow {
  cohortMonth: string;
  size: number;
  /** 경과 개월별 재구매 고객 비율. 아직 오지 않은 달은 null */
  retention: Array<number | null>;
}

export interface RfmCell {
  recency: string;
  frequency: string;
  customers: number;
  totalRevenue: number;
}

export interface CustomerInsights {
  range: { from: string; to: string };
  /** to 기준 최근 12개월 첫구매 코호트 — from 과 무관 */
  cohorts: { rows: CohortRow[]; maxOffset: number };
  rfm: {
    recencyBuckets: string[];
    frequencyBuckets: string[];
    cells: RfmCell[];
    segments: Array<{ key: string; label: string; customers: number }>;
    totalCustomers: number;
  };
  repurchase: {
    minBuyers: number;
    page: number;
    limit: number;
    totalItems: number;
    items: Array<{
      masterId: string;
      name: string | null;
      buyers: number;
      repeatBuyers: number;
      repurchaseRate: number;
      avgCycleDays: number | null;
    }>;
  };
  tierFlow: {
    transitions: Array<{ fromTier: string; toTier: string; count: number }>;
    currentDistribution: Array<{ tierId: string; count: number }>;
  };
}

export type TrafficChannelGroup = 'organic' | 'all';

export interface TrafficStatisticsQuery {
  from: string;
  to: string;
  channelGroup?: TrafficChannelGroup;
  limit?: number;
}

export interface TrafficTotals {
  sessions: number;
  totalUsers: number;
  pageViews: number;
  /** 참여 세션 ÷ 전체 세션. GA4 bounceRate(UA 와 정의가 다름)의 역수 */
  engagementRate: number | null;
}

export interface TrafficStatistics {
  /** false 면 GA4 env 미배선 — 화면은 "연동 대기"를 보여준다 */
  enabled: boolean;
  range: { from: string; to: string };
  channelGroup: TrafficChannelGroup;
  totals: TrafficTotals | null;
  series: Array<{ date: string; sessions: number; users: number; engagementRate: number | null }>;
  landingPages: Array<{ path: string; sessions: number; engagementRate: number | null }>;
  devices: Array<{ label: string; sessions: number }>;
  countries: Array<{ label: string; sessions: number }>;
}

/** 실시간 축의 지표는 세션이 아니라 활성 사용자다 — 이름을 세션과 섞지 않는다. */
export interface RealtimeDimensionRow {
  label: string;
  activeUsers: number;
}

export interface RealtimeTraffic {
  /** false 면 GA4 env 미배선 — 화면은 "연동 대기"를 보여준다 */
  enabled: boolean;
  /** 최근 30분 활성 사용자. GA4 실시간 창이 30분 고정이라 기간을 고를 수 없다. */
  activeUsers: number;
  /** 응답을 만든 순간(UTC ISO). 화면은 KST 로 바꿔 표기한다. */
  observedAt: string;
  byMinute: Array<{ minutesAgo: number; activeUsers: number }>;
  pages: RealtimeDimensionRow[];
  devices: RealtimeDimensionRow[];
  /** 화면 종류별(메인·상품목록·상품상세…) 최근 30분 활성 사용자 */
  pageTypes: Array<{ key: string; label: string; mobile: number; desktop: number; total: number }>;
}

export interface OperatingCost {
  id: string;
  monthlyFixedCost: number;
  effectiveFrom: string;
  memo: string | null;
}

export interface BehaviorStatisticsQuery {
  from: string;
  to: string;
  limit?: number;
}

export interface BehaviorTotals {
  sessions: number;
  totalUsers: number;
  viewItem: number;
  addToCart: number;
  beginCheckout: number;
  addPaymentInfo: number;
  purchase: number;
}

export interface BehaviorStatistics {
  /** false 면 GA4 env 미배선 — 화면은 "연동 대기"를 보여준다 */
  enabled: boolean;
  range: { from: string; to: string };
  totals: BehaviorTotals | null;
  series: Array<{
    date: string;
    sessions: number;
    viewItem: number;
    addToCart: number;
    purchase: number;
    conversionRate: number | null;
  }>;
  items: Array<{
    name: string;
    viewed: number;
    addedToCart: number;
    purchased: number;
    revenue: number;
    cartRate: number | null;
    purchaseRate: number | null;
  }>;
  devices: Array<{
    device: string;
    viewItem: number;
    addToCart: number;
    purchase: number;
    conversionRate: number | null;
  }>;
  /** 랜딩페이지별 매출 — SEO/유입 투자가 매출로 이어졌는지 (매출 내림차순) */
  landingRevenue: Array<{
    path: string;
    sessions: number;
    transactions: number;
    revenue: number;
    conversionRate: number | null;
  }>;
}

export type ProfitSort = 'revenue' | 'margin' | 'marginRate' | 'quantity';

export interface ProfitStatisticsQuery extends StatisticsRangeQuery {
  sort?: ProfitSort;
  order?: 'desc' | 'asc';
  page?: number;
  limit?: number;
}

export interface ProfitTotals {
  grossRevenue: number;
  cancelledAmount: number;
  refundedAmount: number;
  netRevenue: number;
  quantitySold: number;
  productsCount: number;
  computedNetRevenue: number;
  estimatedCost: number;
  estimatedMargin: number;
  marginRate: number | null;
  uncomputedNetRevenue: number;
  uncomputedProductsCount: number;
  costCoverageRate: number | null;
}

export interface ProfitProductRow {
  masterId: string;
  name: string | null;
  quantitySold: number;
  grossRevenue: number;
  cancelledAmount: number;
  refundedAmount: number;
  netRevenue: number;
  supplyPrice: number | null;
  estimatedCost: number | null;
  estimatedMargin: number | null;
  marginRate: number | null;
}

export interface ProfitSeriesPoint {
  bucket: string;
  netRevenue: number;
  computedNetRevenue: number;
  estimatedCost: number;
  estimatedMargin: number;
}

/**
 * 고정비를 반영한 기간 손익. 고정비가 미설정이면 전부 null 이다 —
 * 0 으로 두면 적자를 흑자로 보이게 만든다.
 * 결제 수수료는 wallet 소유라 여기 없다. 화면이 마지막에 뺀다.
 */
export interface OperatingResult {
  fixedCost: number | null;
  fixedCostUncoveredDays: number;
  operatingProfit: number | null;
  breakEvenNetRevenue: number | null;
  breakEvenAchievementRate: number | null;
}

export interface ProfitStatistics {
  range: { from: string; to: string };
  previousRange: { from: string; to: string };
  totals: ProfitTotals;
  previousTotals: ProfitTotals;
  operating: OperatingResult;
  series: ProfitSeriesPoint[];
  items: ProfitProductRow[];
  page: number;
  limit: number;
  totalItems: number;
}

export interface DailyRevenueSummary extends RevenueTotals {
  date: string;
  avgOrderValue: number | null;
}

export interface AnalyticsOverview {
  today: DailyRevenueSummary;
  yesterday: DailyRevenueSummary;
  activeMembers: number | null;
  activeMembersAsOf: string | null;
  /** 매출 집계가 마지막으로 갱신된 순간(UTC ISO). 화면은 KST 로 바꿔 "언제 기준"을 표기한다. */
  dataAsOf: string | null;
}

function rangeQs(query: StatisticsRangeQuery): string {
  const params = new URLSearchParams({ from: query.from, to: query.to });
  if (query.channel) params.set('channel', query.channel);
  if (query.granularity) params.set('granularity', query.granularity);
  return params.toString();
}


/* ───────────── 성장 3축 + 연간 목표 ───────────── */

export type GrowthGranularity = 'day' | 'week' | 'month';

export interface GrowthRangeQuery {
  from: string;
  to: string;
  granularity: GrowthGranularity;
}

export interface GrowthRevenueTotals {
  orders: number;
  grossRevenue: number;
  cancelledAmount: number;
  refundedAmount: number;
  netRevenue: number;
}

export interface GrowthPeriodCustomers {
  buyers: number;
  newBuyers: number;
  returningBuyers: number;
  repeatBuyers: number;
  newBuyerRevenue: number;
  returningBuyerRevenue: number;
}

export interface GrowthAccounting {
  newCustomers: number;
  retained: number;
  resurrected: number;
  churned: number;
  quickRatio: number | null;
}

export interface RepeatHeadline {
  days: number;
  current: { firstBuyers: number; repeaters: number; from: string; to: string };
  previous: { firstBuyers: number; repeaters: number; from: string; to: string };
}

export interface RepurchaseDue {
  customers: number;
  fromDays: number | null;
  toDays: number | null;
}

export interface TimeToSecond {
  p25: number | null;
  p50: number | null;
  p75: number | null;
  n: number;
}

export type Ga4Status = 'ok' | 'disabled' | 'failed';

export interface Ga4SplitRow {
  label: string;
  current: { sessions: number; transactions: number };
  previous: { sessions: number; transactions: number };
}

export interface Ga4Totals {
  sessions: number;
  totalUsers: number;
  newUsers: number;
  transactions: number;
}

export interface GrowthAnalysis {
  range: { from: string; to: string };
  granularity: GrowthGranularity;
  today: string;
  revenue: {
    previousRange: { from: string; to: string };
    ownMall: { series: Array<{ bucket: string } & GrowthRevenueTotals>; current: GrowthRevenueTotals; previous: GrowthRevenueTotals };
    channels: Array<{ salesChannel: string; current: GrowthRevenueTotals; previous: GrowthRevenueTotals }>;
  };
  customers: {
    previousRange: { from: string; to: string };
    series: Array<{ bucket: string; buyers: number; newBuyers: number; returningBuyers: number }>;
    current: GrowthPeriodCustomers;
    previous: GrowthPeriodCustomers;
    growthAccounting: { current: GrowthAccounting; previous: GrowthAccounting };
    repeatHeadline: RepeatHeadline;
    cohorts: Array<{
      cohortMonth: string;
      size: number;
      windows: Array<{ days: number; matured: number; repeaters: number; immature: number }>;
    }>;
    timeToSecond: TimeToSecond;
    repurchaseDue: RepurchaseDue;
    coverage: { ownMallOrders: number; memberOrders: number };
  };
  ga4: {
    status: Ga4Status;
    previousRange: { from: string; to: string };
    totals: { current: Ga4Totals; previous: Ga4Totals } | null;
    series: Array<{ bucket: string; sessions: number; newUsers: number; transactions: number }>;
    channelSeries: Array<{ bucket: string; channel: string; sessions: number }>;
    channels: Ga4SplitRow[];
    devices: Ga4SplitRow[];
    visitorTypes: Ga4SplitRow[];
    funnel: { current: Record<string, number>; previous: Record<string, number> } | null;
    paymentReturns: {
      current: { sessions: number; transactions: number };
      previous: { sessions: number; transactions: number };
    } | null;
  };
}

export interface PlanAssumptions {
  dailySessions: number;
  orderConversionRate: number;
  averageOrderValue: number;
  externalDailyRevenue: number;
}

export type GoalScope = 'own_mall' | 'all_channels';

export interface RevenueGoal {
  id: string;
  year: number;
  scope: GoalScope;
  annualTarget: number;
  monthlyTargets: number[];
  preCoverageActual: number | null;
  planAssumptions: PlanAssumptions | null;
  memo: string | null;
  createdAt: string;
}

export interface GrowthDailyRevenue {
  date: string;
  allChannels: number;
  ownMall: number;
  ownMallOrders: number;
}

export interface GrowthSummary {
  today: string;
  year: number;
  dataAsOf: string | null;
  coverageStart: string | null;
  channels: string[];
  goal: RevenueGoal | null;
  ytdDaily: GrowthDailyRevenue[];
  monitorDaily: GrowthDailyRevenue[];
  ga4Daily: { status: Ga4Status; points: Array<{ date: string; sessions: number; transactions: number }> };
  buyersDaily: Array<{ date: string; buyers: number }>;
  customers: {
    range: { from: string; to: string };
    previousRange: { from: string; to: string };
    current: GrowthPeriodCustomers;
    previous: GrowthPeriodCustomers;
    growthAccounting: { current: GrowthAccounting; previous: GrowthAccounting };
    repeatHeadline: RepeatHeadline;
    repurchaseDue: RepurchaseDue;
    timeToSecond: TimeToSecond;
  };
}

export interface CreateRevenueGoalPayload {
  year: number;
  scope?: GoalScope;
  annualTarget: number;
  monthlyTargets?: number[];
  preCoverageActual?: number;
  planAssumptions?: PlanAssumptions;
  memo?: string;
}

export const analyticsApi = {
  getOverview: async (): Promise<AnalyticsOverview> => {
    const res = await client.get(`${ANALYTICS_SERVICE_BASE_URL}/summary`);
    return res.data;
  },

  getSalesStatistics: async (query: StatisticsRangeQuery): Promise<SalesStatistics> => {
    const res = await client.get(`${ANALYTICS_SERVICE_BASE_URL}/statistics/sales?${rangeQs(query)}`);
    return res.data;
  },

  getProductStatistics: async (query: ProductStatisticsQuery): Promise<ProductStatistics> => {
    const params = new URLSearchParams(rangeQs(query));
    if (query.sort) params.set('sort', query.sort);
    if (query.limit) params.set('limit', String(query.limit));
    if (query.order) params.set('order', query.order);
    if (query.page) params.set('page', String(query.page));
    if (query.variantPage) params.set('variantPage', String(query.variantPage));
    const res = await client.get(`${ANALYTICS_SERVICE_BASE_URL}/statistics/products?${params.toString()}`);
    return res.data;
  },

  getUnsoldProducts: async (
    query: StatisticsRangeQuery & { limit?: number; page?: number }
  ): Promise<UnsoldProductsResult> => {
    const params = new URLSearchParams(rangeQs(query));
    if (query.limit) params.set('limit', String(query.limit));
    if (query.page) params.set('page', String(query.page));
    const res = await client.get(`${ANALYTICS_SERVICE_BASE_URL}/statistics/products/unsold?${params.toString()}`);
    return res.data;
  },

  getProfitStatistics: async (query: ProfitStatisticsQuery): Promise<ProfitStatistics> => {
    const params = new URLSearchParams({ from: query.from, to: query.to });
    if (query.channel) params.set('channel', query.channel);
    if (query.sort) params.set('sort', query.sort);
    if (query.order) params.set('order', query.order);
    if (query.page) params.set('page', String(query.page));
    if (query.limit) params.set('limit', String(query.limit));
    const res = await client.get(`${ANALYTICS_SERVICE_BASE_URL}/statistics/profit?${params.toString()}`);
    return res.data;
  },

  getCustomerStatistics: async (query: StatisticsRangeQuery): Promise<CustomerStatistics> => {
    const res = await client.get(`${ANALYTICS_SERVICE_BASE_URL}/statistics/customers?${rangeQs(query)}`);
    return res.data;
  },

  getCustomerInsights: async (query: CustomerInsightsQuery): Promise<CustomerInsights> => {
    const params = new URLSearchParams({ from: query.from, to: query.to });
    if (query.limit) params.set('limit', String(query.limit));
    if (query.minBuyers) params.set('minBuyers', String(query.minBuyers));
    if (query.page) params.set('page', String(query.page));
    const res = await client.get(`${ANALYTICS_SERVICE_BASE_URL}/statistics/customers/insights?${params.toString()}`);
    return res.data;
  },

  getTrafficStatistics: async (query: TrafficStatisticsQuery): Promise<TrafficStatistics> => {
    const params = new URLSearchParams({ from: query.from, to: query.to });
    if (query.channelGroup) params.set('channelGroup', query.channelGroup);
    if (query.limit) params.set('limit', String(query.limit));
    const res = await client.get(`${ANALYTICS_SERVICE_BASE_URL}/statistics/traffic?${params.toString()}`);
    return res.data;
  },

  getRealtimeTraffic: async (limit = 10): Promise<RealtimeTraffic> => {
    const res = await client.get(`${ANALYTICS_SERVICE_BASE_URL}/statistics/traffic/realtime?limit=${limit}`);
    return res.data;
  },

  listOperatingCosts: async (): Promise<{ items: OperatingCost[] }> => {
    const res = await client.get(`${ANALYTICS_SERVICE_BASE_URL}/statistics/operating-costs`);
    return res.data;
  },

  createOperatingCost: async (payload: {
    monthlyFixedCost: number;
    effectiveFrom: string;
    memo?: string;
  }): Promise<{ id: string }> => {
    const res = await client.post(`${ANALYTICS_SERVICE_BASE_URL}/statistics/operating-costs`, payload);
    return res.data;
  },

  deleteOperatingCost: async (id: string): Promise<{ deleted: true }> => {
    const res = await client.delete(
      `${ANALYTICS_SERVICE_BASE_URL}/statistics/operating-costs/${encodeURIComponent(id)}`,
    );
    return res.data;
  },

  getBehaviorStatistics: async (query: BehaviorStatisticsQuery): Promise<BehaviorStatistics> => {
    const params = new URLSearchParams({ from: query.from, to: query.to });
    if (query.limit) params.set('limit', String(query.limit));
    const res = await client.get(`${ANALYTICS_SERVICE_BASE_URL}/statistics/behavior?${params.toString()}`);
    return res.data;
  },

  getGrowth: async (query: GrowthRangeQuery): Promise<GrowthAnalysis> => {
    const params = new URLSearchParams({ from: query.from, to: query.to, granularity: query.granularity });
    const res = await client.get(`${ANALYTICS_SERVICE_BASE_URL}/statistics/growth?${params.toString()}`);
    return res.data;
  },

  getReflectedOrderRefunds: async (from: string, to: string): Promise<{ series: Array<{ day: string; amount: number }> }> => {
    const params = new URLSearchParams({ from, to });
    const res = await client.get(`${ANALYTICS_SERVICE_BASE_URL}/statistics/growth/reflected-order-refunds?${params.toString()}`);
    return res.data;
  },

  getGrowthSummary: async (): Promise<GrowthSummary> => {
    const res = await client.get(`${ANALYTICS_SERVICE_BASE_URL}/statistics/growth/summary`);
    return res.data;
  },

  listRevenueGoals: async (year: number): Promise<{ year: number; current: RevenueGoal | null; history: RevenueGoal[] }> => {
    const res = await client.get(`${ANALYTICS_SERVICE_BASE_URL}/statistics/revenue-goals?year=${year}`);
    return res.data;
  },

  createRevenueGoal: async (payload: CreateRevenueGoalPayload): Promise<{ id: string }> => {
    const res = await client.post(`${ANALYTICS_SERVICE_BASE_URL}/statistics/revenue-goals`, payload);
    return res.data;
  },

  deleteRevenueGoal: async (id: string): Promise<{ deleted: true }> => {
    const res = await client.delete(`${ANALYTICS_SERVICE_BASE_URL}/statistics/revenue-goals/${encodeURIComponent(id)}`);
    return res.data;
  },
};
