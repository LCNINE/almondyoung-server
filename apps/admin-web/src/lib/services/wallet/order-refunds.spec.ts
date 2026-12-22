import { subtractReflectedRefunds } from './order-refunds';

describe('subtractReflectedRefunds', () => {
  it('날짜별로 이미 반영된 몫만 덜고, 반영분이 더 커도 0 아래로 내리지 않는다', () => {
    const result = subtractReflectedRefunds(
      {
        range: { from: '2026-09-01', to: '2026-09-30' },
        totalAmount: 210_000,
        refundCount: 3,
        series: [
          { day: '2026-09-26', amount: 20_000, count: 1 },
          { day: '2026-09-27', amount: 177_000, count: 1 },
          { day: '2026-09-28', amount: 13_000, count: 1 },
        ],
      },
      [
        { day: '2026-09-27', amount: 177_000 },
        { day: '2026-09-28', amount: 15_000 },
      ]
    );

    expect(result.series.map((row) => row.amount)).toEqual([20_000, 0, 0]);
    expect(result.totalAmount).toBe(20_000);
  });
});
