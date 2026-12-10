/** 취소되지 않은 주문 한 건. 날짜는 한국 날짜(yyyy-MM-dd), 환불은 그 주문 결제에 붙은 성공 환불 합계다. */
export interface CustomerOrderRow {
  customerId: string;
  orderedOnKst: string;
  originalAmount: number;
  refundedAmount: number;
}

export interface CustomerPurchaseMetrics {
  userId: string;
  grossAmount: number;
  refundedAmount: number;
  netAmount: number;
  orderCount: number;
  averageOrderValue: number;
  /** 주문이 있었던 서로 다른 날의 수. 같은 날 여러 번은 한 번의 구매로 본다. */
  purchaseDays: number;
  isRepeatCustomer: boolean;
  /** (마지막 구매일 − 첫 구매일) ÷ (구매일 수 − 1), 소수 첫째 자리. 구매일이 하루뿐이면 null. */
  averageRepurchaseCycleDays: number | null;
  firstPurchaseOn: string;
  lastPurchaseOn: string;
  daysSinceLastPurchase: number;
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

const DAY_MS = 86_400_000;

function daysBetween(fromDate: string, toDate: string): number {
  return Math.round((Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`)) / DAY_MS);
}

function roundOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

export function computeCustomerPurchaseMetrics(
  rows: Iterable<CustomerOrderRow>,
  todayKst: string,
): Map<string, CustomerPurchaseMetrics> {
  const grouped = new Map<string, CustomerOrderRow[]>();
  for (const row of rows) {
    const list = grouped.get(row.customerId);
    if (list) list.push(row);
    else grouped.set(row.customerId, [row]);
  }

  const result = new Map<string, CustomerPurchaseMetrics>();
  for (const [userId, orders] of grouped) {
    const grossAmount = orders.reduce((sum, o) => sum + o.originalAmount, 0);
    const refundedAmount = orders.reduce((sum, o) => sum + o.refundedAmount, 0);
    const netAmount = grossAmount - refundedAmount;
    const days = [...new Set(orders.map((o) => o.orderedOnKst))].sort();
    const firstPurchaseOn = days[0];
    const lastPurchaseOn = days[days.length - 1];
    const purchaseDays = days.length;
    result.set(userId, {
      userId,
      grossAmount,
      refundedAmount,
      netAmount,
      orderCount: orders.length,
      averageOrderValue: Math.round(netAmount / orders.length),
      purchaseDays,
      isRepeatCustomer: purchaseDays >= 2,
      averageRepurchaseCycleDays:
        purchaseDays >= 2 ? roundOneDecimal(daysBetween(firstPurchaseOn, lastPurchaseOn) / (purchaseDays - 1)) : null,
      firstPurchaseOn,
      lastPurchaseOn,
      daysSinceLastPurchase: daysBetween(lastPurchaseOn, todayKst),
    });
  }
  return result;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : roundOneDecimal((sorted[mid - 1] + sorted[mid]) / 2);
}

export function summarizeCustomerPurchases(metrics: Iterable<CustomerPurchaseMetrics>): CustomerPurchaseSummary {
  const list = [...metrics];
  const buyers = list.length;
  const repeatBuyers = list.filter((m) => m.isRepeatCustomer).length;
  const netAmount = list.reduce((sum, m) => sum + m.netAmount, 0);
  const orderCount = list.reduce((sum, m) => sum + m.orderCount, 0);
  const cycles = list.flatMap((m) => (m.averageRepurchaseCycleDays === null ? [] : [m.averageRepurchaseCycleDays]));
  return {
    buyers,
    repeatBuyers,
    repurchaseRate: buyers === 0 ? null : repeatBuyers / buyers,
    netAmount,
    orderCount,
    averageOrderValue: orderCount === 0 ? null : Math.round(netAmount / orderCount),
    medianRepurchaseCycleDays: median(cycles),
  };
}
