import type { OrderRefundsDto } from '@/lib/types/dto/wallet';

/** 결제 환불에서 순매출에 이미 반영된 몫을 날짜별로 뺀다. 반영분이 그날 결제 환불보다 커도 0 아래로 내리지 않는다. */
export function subtractReflectedRefunds(
  refunds: OrderRefundsDto,
  reflected: Array<{ day: string; amount: number }>
): OrderRefundsDto {
  const reflectedByDay = new Map(reflected.map((row) => [row.day, row.amount]));
  const series = refunds.series.map((row) => ({
    ...row,
    amount: Math.max(row.amount - (reflectedByDay.get(row.day) ?? 0), 0),
  }));

  return {
    ...refunds,
    totalAmount: series.reduce((sum, row) => sum + row.amount, 0),
    series,
  };
}
