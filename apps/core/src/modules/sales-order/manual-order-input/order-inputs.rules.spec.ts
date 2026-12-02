import type { OrderInputRoundDto } from './order-inputs.dto';
import { buildOrderInputSummary, kstHourKey, numberRounds, roundOf } from './order-inputs.rules';

type RoundRow = Omit<OrderInputRoundDto, 'round'>;

function round(overrides: Partial<RoundRow>): RoundRow {
  return {
    kind: 'channel',
    at: new Date('2026-12-01T01:00:00Z'),
    channel: 'medusa',
    vendorId: null,
    vendorName: null,
    batchId: null,
    fileName: null,
    totalCount: null,
    createdBy: null,
    orderCount: 1,
    amount: 1000,
    ...overrides,
  };
}

describe('numberRounds', () => {
  const rows = [
    round({ kind: 'direct', channel: '3pl', vendorId: 'v2', at: new Date('2026-12-01T03:00:00Z') }),
    round({ at: new Date('2026-12-01T01:00:00Z') }),
    round({ kind: 'excel', channel: '3pl', vendorId: 'v1', batchId: 'b1', at: new Date('2026-12-01T02:00:00Z') }),
  ];

  it('시각 순서로 번호를 매긴다', () => {
    expect(numberRounds(rows, {}).map((row) => [row.round, row.kind])).toEqual([
      [1, 'channel'],
      [2, 'excel'],
      [3, 'direct'],
    ]);
  });

  it('걸러도 번호는 그날 전체에서 센 번호다', () => {
    expect(numberRounds(rows, { channel: '3pl' }).map((row) => row.round)).toEqual([2, 3]);
    expect(numberRounds(rows, { vendorId: 'v2' }).map((row) => row.round)).toEqual([3]);
  });

  it('같은 시각이면 들어온 순서와 상관없이 같은 번호다', () => {
    const tied = [round({ channel: 'naver' }), round({ channel: 'coupang' })];
    const numbers = (list: RoundRow[]) => numberRounds(list, {}).map((row) => row.channel);

    expect(numbers(tied)).toEqual(numbers([...tied].reverse()));
  });
});

describe('buildOrderInputSummary', () => {
  const vendor = { isActive: true };
  const summary = buildOrderInputSummary(
    '2026-12-01',
    [
      { channel: 'medusa', vendorId: null, orderCount: 2, amount: 3000 },
      { channel: '3pl', vendorId: null, orderCount: 1, amount: 500 },
      { channel: '3pl', vendorId: 'v1', orderCount: 3, amount: 900 },
      { channel: '3pl', vendorId: 'v3', orderCount: 1, amount: 100 },
    ],
    [
      { ...vendor, id: 'v1', name: '예시거래처' },
      { ...vendor, id: 'v2', name: '예시위탁' },
      { ...vendor, id: 'v3', name: '예시종료', isActive: false },
      { ...vendor, id: 'v4', name: '예시종료2', isActive: false },
    ],
  );

  it('채널과 활성 판매처는 0건도 나온다', () => {
    expect(summary.channels).toEqual([
      { channel: 'medusa', orderCount: 2, amount: 3000 },
      { channel: 'naver', orderCount: 0, amount: 0 },
      { channel: 'coupang', orderCount: 0, amount: 0 },
    ]);
    expect(summary.vendors.map((row) => [row.vendorId, row.orderCount, row.amount])).toEqual([
      ['v1', 3, 900],
      ['v2', 0, 0],
      ['v3', 1, 100],
    ]);
  });

  it('합계는 나온 칸의 합과 같다', () => {
    const parts = [...summary.channels, ...summary.vendors, summary.unassigned];

    expect(summary.unassigned).toEqual({ orderCount: 1, amount: 500 });
    expect(summary.total).toEqual({ orderCount: 7, amount: 4500 });
    expect(parts.reduce((sum, part) => sum + part.amount, 0)).toBe(summary.total.amount);
  });
});

describe('roundOf', () => {
  const rounds = numberRounds(
    [
      round({ kind: 'channel', channel: 'naver', at: new Date('2026-12-01T00:10:00Z') }),
      round({ kind: 'excel', channel: '3pl', vendorId: 'v1', batchId: 'b1', at: new Date('2026-12-01T00:20:00Z') }),
      round({ kind: 'direct', channel: '3pl', at: new Date('2026-12-01T01:05:00Z') }),
    ],
    {},
  );

  it('엑셀로 넣은 주문은 그 차수 번호', () => {
    expect(
      roundOf(rounds, { batchId: 'b1', channel: '3pl', vendorId: 'v1', createdAt: new Date('2026-12-01T00:21:00Z') }),
    ).toBe(2);
  });

  it('그 밖은 같은 채널·판매처의 같은 KST 시간 묶음', () => {
    expect(
      roundOf(rounds, { batchId: null, channel: '3pl', vendorId: null, createdAt: new Date('2026-12-01T01:59:00Z') }),
    ).toBe(3);
    expect(
      roundOf(rounds, { batchId: null, channel: '3pl', vendorId: null, createdAt: new Date('2026-12-01T02:00:00Z') }),
    ).toBeNull();
  });

  it('KST 시간으로 묶는다', () => {
    expect(kstHourKey(new Date('2026-12-01T15:30:00Z'))).toBe('2026-12-02T00');
  });
});
