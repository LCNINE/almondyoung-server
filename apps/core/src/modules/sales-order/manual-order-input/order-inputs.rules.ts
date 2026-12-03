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

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** KST `YYYY-MM-DDTHH` — 앞 10자가 날짜, 13자가 시간별 차수의 묶음 */
export const kstHourKey = (at: Date): string => new Date(at.getTime() + KST_OFFSET_MS).toISOString().slice(0, 13);

/** 주문이 들어간 차수 번호. 엑셀은 그 차수, 그 밖은 같은 채널·판매처의 같은 시간 묶음 */
export function roundOf(
  rounds: Pick<OrderInputRoundDto, 'round' | 'kind' | 'at' | 'channel' | 'vendorId' | 'batchId'>[],
  order: { batchId: string | null; channel: string; vendorId: string | null; createdAt: Date },
): number | null {
  const found = order.batchId
    ? rounds.find((round) => round.batchId === order.batchId)
    : rounds.find(
        (round) =>
          round.kind !== 'excel' &&
          round.channel === order.channel &&
          round.vendorId === order.vendorId &&
          kstHourKey(round.at) === kstHourKey(order.createdAt),
      );

  return found?.round ?? null;
}

function tieKey(row: Omit<OrderInputRoundDto, 'round'>): string {
  return [row.kind, row.channel, row.vendorId ?? '', row.batchId ?? ''].join(':');
}
