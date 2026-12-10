import {
  computeCustomerPurchaseMetrics,
  summarizeCustomerPurchases,
  type CustomerOrderRow,
} from './customer-purchase-metrics';

const row = (customerId: string, orderedOnKst: string, originalAmount: number, refundedAmount = 0): CustomerOrderRow => ({
  customerId,
  orderedOnKst,
  originalAmount,
  refundedAmount,
});

describe('computeCustomerPurchaseMetrics', () => {
  it('subtracts refunds from the original order amounts and divides by the order count', () => {
    const metrics = computeCustomerPurchaseMetrics(
      [row('u1', '2026-01-01', 10000), row('u1', '2026-01-05', 20000, 5000)],
      '2026-01-31',
    ).get('u1');

    expect(metrics).toMatchObject({
      grossAmount: 30000,
      refundedAmount: 5000,
      netAmount: 25000,
      orderCount: 2,
      averageOrderValue: 12500,
    });
  });

  it('does not count two orders on the same day as a repurchase', () => {
    const metrics = computeCustomerPurchaseMetrics(
      [row('u1', '2026-01-01', 10000), row('u1', '2026-01-01', 10000)],
      '2026-01-31',
    ).get('u1');

    expect(metrics).toMatchObject({ orderCount: 2, purchaseDays: 1, isRepeatCustomer: false, averageRepurchaseCycleDays: null });
  });

  it('averages the gap between the first and last purchase day over the purchase days', () => {
    const metrics = computeCustomerPurchaseMetrics(
      [row('u1', '2026-01-31', 10000), row('u1', '2026-01-01', 10000), row('u1', '2026-01-11', 10000)],
      '2026-02-10',
    ).get('u1');

    expect(metrics).toMatchObject({
      purchaseDays: 3,
      isRepeatCustomer: true,
      averageRepurchaseCycleDays: 15,
      firstPurchaseOn: '2026-01-01',
      lastPurchaseOn: '2026-01-31',
    });
  });

  it('rounds the repurchase cycle to one decimal place', () => {
    const metrics = computeCustomerPurchaseMetrics(
      [row('u1', '2026-01-01', 1), row('u1', '2026-01-02', 1), row('u1', '2026-01-03', 1), row('u1', '2026-01-08', 1)],
      '2026-01-31',
    ).get('u1');

    expect(metrics?.averageRepurchaseCycleDays).toBe(2.3);
  });

  it('counts the days since the last purchase in KST calendar days', () => {
    const metrics = computeCustomerPurchaseMetrics([row('u1', '2026-01-11', 10000)], '2026-01-31').get('u1');

    expect(metrics?.daysSinceLastPurchase).toBe(20);
  });

  it('keeps customers apart', () => {
    const metrics = computeCustomerPurchaseMetrics([row('u1', '2026-01-01', 10000), row('u2', '2026-01-02', 7000)], '2026-01-31');

    expect(metrics.get('u1')?.netAmount).toBe(10000);
    expect(metrics.get('u2')?.netAmount).toBe(7000);
    expect(metrics.get('u2')?.userId).toBe('u2');
  });
});

describe('summarizeCustomerPurchases', () => {
  it('reports repurchase rate, order value and the median cycle over buyers', () => {
    const metrics = computeCustomerPurchaseMetrics(
      [
        row('u1', '2026-01-01', 10000),
        row('u1', '2026-01-11', 10000),
        row('u2', '2026-01-01', 30000),
        row('u3', '2026-01-01', 10000),
        row('u3', '2026-01-31', 10000),
      ],
      '2026-02-01',
    );

    expect(summarizeCustomerPurchases(metrics.values())).toEqual({
      buyers: 3,
      repeatBuyers: 2,
      repurchaseRate: 2 / 3,
      netAmount: 70000,
      orderCount: 5,
      averageOrderValue: 14000,
      medianRepurchaseCycleDays: 20,
    });
  });

  it('leaves ratios empty instead of zero when nobody has bought', () => {
    expect(summarizeCustomerPurchases([])).toEqual({
      buyers: 0,
      repeatBuyers: 0,
      repurchaseRate: null,
      netAmount: 0,
      orderCount: 0,
      averageOrderValue: null,
      medianRepurchaseCycleDays: null,
    });
  });
});
