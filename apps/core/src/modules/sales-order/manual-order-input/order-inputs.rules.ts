import type { OrderInputRoundDto, OrderInputRoundsQueryDto, OrderInputSummaryDto } from './order-inputs.dto';

const COLLECTED_CHANNELS = ['medusa', 'naver', 'coupang'] as const;

export interface OrderInputCountRow {
  channel: string;
  vendorId: string | null;
  orderCount: number;
  amount: number;
}

export interface OrderInputVendor {
  id: string;
  name: string;
  isActive: boolean;
}

export function numberRounds(
  rows: Omit<OrderInputRoundDto, 'round'>[],
  filter: Pick<OrderInputRoundsQueryDto, 'vendorId' | 'channel'>,
): OrderInputRoundDto[] {
  return [...rows]
    .sort((a, b) => a.at.getTime() - b.at.getTime() || tieKey(a).localeCompare(tieKey(b)))
    .map((row, index) => ({ ...row, round: index + 1 }))
    .filter((row) => !filter.channel || row.channel === filter.channel)
    .filter((row) => !filter.vendorId || row.vendorId === filter.vendorId);
}

export function buildOrderInputSummary(
  date: string,
  rows: OrderInputCountRow[],
  vendors: OrderInputVendor[],
): OrderInputSummaryDto {
  const sumOf = (matches: (row: OrderInputCountRow) => boolean) => {
    const matched = rows.filter(matches);

    return {
      orderCount: matched.reduce((sum, row) => sum + row.orderCount, 0),
      amount: matched.reduce((sum, row) => sum + row.amount, 0),
    };
  };

  return {
    date,
    channels: COLLECTED_CHANNELS.map((channel) => ({ channel, ...sumOf((row) => row.channel === channel) })),
    vendors: vendors
      .map(({ id, name, isActive }) => ({
        vendorId: id,
        name,
        isActive,
        ...sumOf((row) => row.vendorId === id),
      }))
      .filter((vendor) => vendor.isActive || vendor.orderCount > 0),
    unassigned: sumOf((row) => row.channel === '3pl' && row.vendorId === null),
    total: sumOf(() => true),
  };
}

function tieKey(row: Omit<OrderInputRoundDto, 'round'>): string {
  return [row.kind, row.channel, row.vendorId ?? '', row.batchId ?? ''].join(':');
}
