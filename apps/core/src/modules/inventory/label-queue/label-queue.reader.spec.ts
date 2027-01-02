import { labelQueueLines } from './label-queue.schema';
import { landedOf, LabelQueueReader } from './label-queue.reader';
import { resolveUsualShelves } from '../core/services/usual-shelf';

jest.mock('../core/services/usual-shelf', () => ({
  ...jest.requireActual<object>('../core/services/usual-shelf'),
  resolveUsualShelves: jest.fn(),
}));

describe('landedOf', () => {
  const line = { code: 'Z-02-09', isSystem: false, quantity: 5, putawayQty: 0, returnedQty: 0, canceledQty: 0 };

  it.each([
    ['선반에 바로 넣었으면 그 선반', line, { code: 'Z-02-09', pending: false }],
    ['입고존에 남았으면 적치 대기', { ...line, isSystem: true }, { code: null, pending: true }],
    ['일부만 적치했어도 적치 대기', { ...line, isSystem: true, putawayQty: 4 }, { code: null, pending: true }],
    ['적치가 끝났으면 없음', { ...line, isSystem: true, putawayQty: 5 }, null],
    ['모두 회송했으면 없음', { ...line, returnedQty: 5 }, null],
    ['들어간 자리를 모르면 없음', { ...line, code: null, isSystem: null }, null],
    ['입고 기록이 없으면 없음', undefined, null],
  ])('%s', (_label, row, expected) => {
    expect(landedOf(row)).toEqual(expected);
  });
});

describe('LabelQueueReader', () => {
  const stored = [
    { id: 'l-1', skuId: 's-1', received: true, copies: 1, createdAt: new Date('2026-12-22T00:00:00Z') },
    { id: 'l-2', skuId: 's-1', received: false, copies: 2, createdAt: new Date('2026-12-22T00:00:00Z') },
  ];
  const landed = [
    { skuId: 's-1', code: 'Z-02-09', isSystem: false, quantity: 1, putawayQty: 0, returnedQty: 0, canceledQty: 0 },
  ];

  function build() {
    const queryOf = (table?: unknown) => {
      const query = {
        innerJoin: () => query,
        leftJoin: () => query,
        where: () => query,
        limit: () => query,
        orderBy: () => (table === labelQueueLines ? Promise.resolve(stored) : query),
        getSQL: () => ({}),
      };

      return query;
    };
    const selectDistinctOn = jest.fn(() => ({
      from: () => {
        const query = {
          innerJoin: () => query,
          leftJoin: () => query,
          where: () => query,
          orderBy: () => Promise.resolve(landed),
        };

        return query;
      },
    }));
    const trx = { select: () => ({ from: queryOf }), selectDistinctOn };

    return {
      reader: new LabelQueueReader({ run: (fn: (tx: unknown) => unknown) => fn(trx) } as never),
      selectDistinctOn,
    };
  }

  beforeEach(() =>
    jest
      .mocked(resolveUsualShelves)
      .mockReset()
      .mockResolvedValue(new Map([['s-1', { id: 'shelf', code: 'Z-02-09', canRemember: false }]])),
  );

  it('창고를 안 주면 지금 응답 그대로이고 선반을 읽지 않는다', async () => {
    const { reader, selectDistinctOn } = build();

    const lines = await reader.list('created');

    expect(lines).toEqual(stored.map((line) => ({ ...line, createdAt: '2026-12-22T00:00:00.000Z' })));
    expect(resolveUsualShelves).not.toHaveBeenCalled();
    expect(selectDistinctOn).not.toHaveBeenCalled();
  });

  it('창고를 주면 정해진 선반을 붙이고, 들어간 곳은 입고됨 줄에만 싣는다', async () => {
    const { reader } = build();

    const lines = await reader.listForWarehouse('created', 'warehouse');

    const usual = { usualShelfId: 'shelf', usualShelfCode: 'Z-02-09', canRememberUsual: false };
    expect(lines[0]).toMatchObject({ ...usual, landed: { code: 'Z-02-09', pending: false } });
    expect(lines[1]).toMatchObject({ ...usual, landed: null });
    expect(resolveUsualShelves).toHaveBeenCalledWith(expect.anything(), ['s-1', 's-1'], 'warehouse');
  });
});
