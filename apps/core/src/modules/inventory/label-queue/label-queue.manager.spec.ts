import { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { BadRequestError } from '@app/shared';
import { SimpleInboundDto } from '../inbound/dto/simple-inbound.dto';
import {
  assertExpectedLines,
  assertExpectedShape,
  assertShelvesShape,
  LabelQueueChangedError,
  LabelQueueManager,
  LabelQueueReceiveInput,
} from './label-queue.manager';

const A = 'aaaaaaaa-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const pending = [
  { id: A, copies: 3, deleted: false },
  { id: B, copies: 5, deleted: false },
];
const seen = [
  { id: B, copies: 5 },
  { id: A, copies: 3 },
];

describe('assertExpectedLines', () => {
  it('화면 매수가 저장 매수와 같으면 통과한다', () => {
    expect(() => assertExpectedLines(pending, [A, B], seen)).not.toThrow();
  });

  it('한 줄이라도 매수가 다르면 LABEL_QUEUE_CHANGED 로 거절한다', () => {
    const run = () =>
      assertExpectedLines(
        pending,
        [A, B],
        [
          { id: A, copies: 3 },
          { id: B, copies: 4 },
        ],
      );

    expect(run).toThrow(LabelQueueChangedError);

    try {
      run();
    } catch (err) {
      expect(err).toBeInstanceOf(LabelQueueChangedError);
      expect(err instanceof LabelQueueChangedError && err.getErrorCode()).toBe('LABEL_QUEUE_CHANGED');
      expect(err instanceof LabelQueueChangedError && err.getHttpStatus()).toBe(409);
    }
  });

  it('미입고 줄이 없으면(입고됨·사라짐) 거절한다', () => {
    expect(() => assertExpectedLines([pending[0]], [A, B], seen)).toThrow(LabelQueueChangedError);
  });

  it('매수가 같아도 그 옵션이 삭제됐으면 거절한다', () => {
    expect(() => assertExpectedLines([pending[0], { ...pending[1], deleted: true }], [A, B], seen)).toThrow(
      LabelQueueChangedError,
    );
  });

  it('화면 값을 보내지 않으면 비교하지 않는다', () => {
    expect(() => assertExpectedLines([], [A, B], undefined)).not.toThrow();
  });
});

describe('assertExpectedShape', () => {
  it('입고할 줄마다 한 번씩 오면 통과하고, 값을 보내지 않아도 통과한다', () => {
    expect(() => assertExpectedShape([A, B], seen)).not.toThrow();
    expect(() => assertExpectedShape([A, B], undefined)).not.toThrow();
  });

  it.each([
    [
      '같은 id 가 두 번',
      [
        { id: A, copies: 3 },
        { id: A.toUpperCase(), copies: 3 },
        { id: B, copies: 5 },
      ],
    ],
    [
      '입고 대상이 아닌 id',
      [
        { id: A, copies: 3 },
        { id: B, copies: 5 },
        { id: C, copies: 1 },
      ],
    ],
    ['입고 대상인데 빠진 id', [{ id: A, copies: 3 }]],
  ])('%s 오면 400 으로 거절한다', (_name, expected) => {
    expect(() => assertExpectedShape([A, B], expected)).toThrow(BadRequestError);
  });
});

describe('assertShelvesShape', () => {
  it('일부 줄만 선반을 골라도, 선반을 보내지 않아도 통과한다', () => {
    expect(() => assertShelvesShape([A, B], [{ id: A.toUpperCase(), locationId: C }])).not.toThrow();
    expect(() => assertShelvesShape([A, B], undefined)).not.toThrow();
  });

  it.each([
    ['ids 에 없는 id', [{ id: C, locationId: C }]],
    [
      '같은 id 가 두 번',
      [
        { id: A, locationId: C },
        { id: A.toUpperCase(), locationId: C },
      ],
    ],
  ])('%s 오면 400 으로 거절한다', (_name, shelves) => {
    expect(() => assertShelvesShape([A, B], shelves)).toThrow(BadRequestError);
  });
});

describe('LabelQueueManager.receive 선반', () => {
  const WAREHOUSE = '44444444-4444-4444-8444-444444444444';
  const SHELF = '55555555-5555-4555-8555-555555555555';

  async function receive(input: Partial<LabelQueueReceiveInput>) {
    const lines = [
      { id: B, skuId: 'sku-b', copies: 5 },
      { id: A, skuId: 'sku-a', copies: 3 },
    ];
    const query = {
      where: () => query,
      limit: () => Promise.resolve([{ id: WAREHOUSE }]),
      orderBy: () => Object.assign(Promise.resolve([]), { for: () => Promise.resolve(lines) }),
    };
    const trx = {
      execute: jest.fn(),
      select: () => ({ from: () => query }),
      insert: () => ({
        values: () => ({ onConflictDoUpdate: () => ({ returning: () => Promise.resolve([{ id: 'moved' }]) }) }),
      }),
      delete: () => ({ where: () => Promise.resolve() }),
    };
    const withIdempotency = jest.fn(
      (_endpoint: string, _key: string, _body: unknown, handler: (tx: unknown) => Promise<unknown>) => handler(trx),
    );
    const simpleInbound = jest.fn<Promise<object>, [SimpleInboundDto]>().mockResolvedValue({});
    const manager = new LabelQueueManager(
      { run: (fn: (tx: unknown) => unknown) => fn(trx) } as never,
      {} as never,
      { simpleInbound } as never,
      { withIdempotency } as never,
    );

    const result = await manager.receive({ ids: [B, A], warehouseId: WAREHOUSE, idempotencyKey: 'k', ...input });

    return { result, body: withIdempotency.mock.calls[0][2], inbound: simpleInbound.mock.calls[0][0] };
  }

  it('선반을 안 보낸 요청은 멱등 본문과 입고 인자가 지금과 같다', async () => {
    const { body, inbound } = await receive({});

    expect(JSON.stringify(body)).toBe(JSON.stringify({ warehouseId: WAREHOUSE, ids: [B, A].sort() }));
    expect(JSON.stringify(inbound.items)).toBe(
      JSON.stringify([
        { skuId: 'sku-b', quantity: 5, memo: '인쇄대기에서 입고' },
        { skuId: 'sku-a', quantity: 3, memo: '인쇄대기에서 입고' },
      ]),
    );
    expect(inbound.idempotencyKey).toBe('k:inbound');

    const seenBody = (await receive({ expected: seen })).body;
    expect(JSON.stringify(seenBody)).toBe(
      JSON.stringify({ warehouseId: WAREHOUSE, ids: [B, A].sort(), expected: seen }),
    );
  });

  it('고른 선반은 그 줄에만 붙이고, 멱등 본문에는 id 순으로 넣는다', async () => {
    const { body, inbound, result } = await receive({
      shelves: [
        { id: A.toUpperCase(), locationId: SHELF.toUpperCase(), rememberAsUsual: true },
        { id: B, locationId: SHELF },
      ],
    });

    expect(body).toEqual({
      warehouseId: WAREHOUSE,
      ids: [B, A],
      shelves: [
        { id: B, locationId: SHELF, rememberAsUsual: false },
        { id: A, locationId: SHELF, rememberAsUsual: true },
      ],
    });
    expect(inbound.items).toEqual([
      { skuId: 'sku-b', quantity: 5, memo: '인쇄대기에서 입고', locationId: SHELF, rememberAsUsual: false },
      { skuId: 'sku-a', quantity: 3, memo: '인쇄대기에서 입고', locationId: SHELF, rememberAsUsual: true },
    ]);
    expect(result).toEqual({ received: 2, lineIds: ['moved', 'moved'] });

    const one = await receive({ shelves: [{ id: A, locationId: SHELF }] });
    expect(Object.keys(one.inbound.items[0])).toEqual(['skuId', 'quantity', 'memo']);
  });
});

describe('LabelQueueManager 매수 합치기', () => {
  const COPIES = '"label_queue_lines"."copies"';

  /** 저장된 줄 `line` 이 있을 때 manager 를 부르고, 충돌 때 쓰는 매수 식과 직접 고친 매수를 모은다. */
  function build(line: { id: string; skuId?: string; copies: number }) {
    const merges: { sql: string; params: unknown[] }[] = [];
    const written: number[] = [];
    const inserted: unknown[] = [];
    const deleted = jest.fn();
    const rows = [line];
    const query = {
      where: () => query,
      limit: () => Promise.resolve(rows),
      orderBy: () => ({ for: () => Promise.resolve(rows) }),
      then: (resolve: (value: unknown) => void) => resolve(rows),
    };
    const trx = {
      execute: jest.fn(),
      select: () => ({ from: () => query }),
      insert: () => ({
        values: (values: unknown) => {
          inserted.push(values);

          return {
            onConflictDoUpdate: ({ set }: { set: { copies: SQL } }) => {
              merges.push(new PgDialect().sqlToQuery(set.copies));

              return { returning: () => Promise.resolve([{ id: 'merged' }]) };
            },
          };
        },
      }),
      update: () => ({
        set: ({ copies }: { copies: number }) => {
          written.push(copies);

          return { where: () => Promise.resolve() };
        },
      }),
      delete: () => {
        deleted();

        return { where: () => Promise.resolve() };
      },
    };
    const manager = new LabelQueueManager(
      { run: (fn: (tx: unknown) => unknown) => fn(trx) } as never,
      {} as never,
      { simpleInbound: jest.fn().mockResolvedValue({}) } as never,
      { withIdempotency: (_e: string, _k: string, _b: unknown, run: (tx: unknown) => unknown) => run(trx) } as never,
    );

    return { manager, merges, written, inserted, deleted };
  }

  it('입고는 입고됨 줄에 자르지 않고 모두 더한다', async () => {
    const { manager, merges } = build({ id: A, skuId: B, copies: 30 });

    await manager.receive({ ids: [A], warehouseId: C, idempotencyKey: 'k' });

    expect(merges).toEqual([expect.objectContaining({ sql: `${COPIES} + excluded.copies`, params: [] })]);
  });

  it('쌓기는 입고됨 줄이면 모두 더하고, 미입고 줄이면 200 에서 멈추되 이미 넘은 줄을 줄이지 않는다', async () => {
    const { manager, merges } = build({ id: B, copies: 220 });

    await manager.add([{ skuId: B, copies: 10, received: true }]);

    expect(merges).toEqual([
      expect.objectContaining({
        sql: `case when "label_queue_lines"."received" then ${COPIES} + excluded.copies else greatest(${COPIES}, least(${COPIES} + excluded.copies, $1)) end`,
        params: [200],
      }),
    ]);
  });

  it('한 요청에 나눠 온 같은 상품은 입고됨이면 모두, 미입고면 200 까지 합친다', async () => {
    const { manager, inserted } = build({ id: B, copies: 0 });

    await manager.add([
      { skuId: B, copies: 200, received: true },
      { skuId: B, copies: 50, received: true },
      { skuId: B, copies: 200, received: false },
      { skuId: B, copies: 50, received: false },
    ]);

    expect(inserted).toEqual([
      [
        { skuId: B, copies: 250, received: true },
        { skuId: B, copies: 200, received: false },
      ],
    ]);
  });

  it('200 을 넘은 줄은 같은 id 를 나눠 보내 한 번에 비운다', async () => {
    const { manager, written, deleted } = build({ id: A, copies: 220 });

    expect(
      await manager.consume([
        { id: A, copies: 200 },
        { id: A.toUpperCase(), copies: 20 },
      ]),
    ).toEqual({ consumed: 1, removed: 1 });
    expect(deleted).toHaveBeenCalledTimes(1);
    expect(written).toEqual([]);
  });
});
