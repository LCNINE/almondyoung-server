import { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { wmsTables } from '../../schema/inventory.schema';
import { lockWorkLocations } from '../../shared/locks/location-work-lock';
import { acquireStockAvailabilityLocks } from '../../shared/locks/stock-availability-lock';
import { lockProductVariantsForSkus } from '../../product-sellable-quantity/services/product-variant-lock';
import { assertNoRecentSameStockChange } from '../../core/services/repeat-stock-change';
import { InboundReceiptKernel, RecordArrivalInput } from './inbound-receipt.kernel';

jest.mock('../../shared/locks/location-work-lock', () => ({ lockWorkLocations: jest.fn() }));
jest.mock('../../shared/locks/stock-availability-lock', () => ({ acquireStockAvailabilityLocks: jest.fn() }));
jest.mock('../../core/services/repeat-stock-change', () => ({ assertNoRecentSameStockChange: jest.fn() }));
jest.mock('../../product-sellable-quantity/services/product-variant-lock', () => ({
  lockProductVariantsForSkus: jest.fn(),
}));

const shelf = (id: string, extra: object = {}) => ({
  id,
  warehouseId: 'warehouse',
  isActive: true,
  isSystem: false,
  ...extra,
});

function build(locations: ReturnType<typeof shelf>[]) {
  jest
    .mocked(lockWorkLocations)
    .mockReset()
    .mockResolvedValue(new Map(locations.map((row) => [row.id, row])) as never);

  const inserted: { table: unknown; value: Record<string, unknown> }[] = [];
  const tx = {
    insert: (table: unknown) => ({
      values: (value: Record<string, unknown>) => {
        inserted.push({ table, value });

        return { returning: () => Promise.resolve([{ id: 'row', ...value }]) };
      },
    }),
    update: () => ({ set: () => ({ where: () => ({ returning: () => Promise.resolve([{ id: 'row' }]) }) }) }),
  };
  const receive = jest
    .fn<Promise<{ eventId: string }>, [{ toLocationId: string }]>()
    .mockResolvedValue({ eventId: 'event' });
  const ensureSystemLocations = jest.fn();
  const kernel = new InboundReceiptKernel(
    { receive } as never,
    { ensureSystemLocations, getSystemLocationByRole: jest.fn().mockResolvedValue({ id: 'zone' }) } as never,
    { lockAllocationBoxes: jest.fn() } as never,
    {} as never,
  );
  const record = (locationIds: (string | undefined)[], extra: Pick<RecordArrivalInput, 'repeatCheck'> = {}) =>
    kernel.recordArrival(
      {
        source: 'direct',
        method: 'simple',
        warehouseId: 'warehouse',
        reason: 'simple_inbound',
        lines: locationIds.map((locationId, i) => ({
          skuId: `sku-${i}`,
          quantity: 1,
          eventKey: `k:${i}`,
          ...(locationId ? { locationId } : {}),
        })),
        ...extra,
      } satisfies RecordArrivalInput,
      tx as never,
    );
  const valuesOf = (table: unknown) => inserted.filter((row) => row.table === table).map((row) => row.value);

  return { record, receive, ensureSystemLocations, valuesOf, inserted };
}

describe('InboundReceiptKernel.recordArrival 줄별 선반', () => {
  it('줄마다 자기 선반에 넣고, 선반이 섞이면 회차와 작업 로그의 자리를 비운다', async () => {
    const { record, receive, ensureSystemLocations, valuesOf } = build([shelf('a'), shelf('b')]);

    await record(['b', 'a']);

    expect(lockWorkLocations).toHaveBeenCalledWith(expect.anything(), ['b', 'a']);
    expect(jest.mocked(acquireStockAvailabilityLocks).mock.invocationCallOrder.at(-1)).toBeLessThan(
      jest.mocked(lockWorkLocations).mock.invocationCallOrder[0],
    );
    expect(receive.mock.calls.map(([command]) => command.toLocationId)).toEqual(['b', 'a']);
    expect(valuesOf(wmsTables.inboundReceiptLines).map((line) => line.originLocationId)).toEqual(['b', 'a']);
    expect(valuesOf(wmsTables.inboundReceipts)[0].locationId).toBeNull();
    expect(valuesOf(wmsTables.inboundWorkLogs)[0].toLocationId).toBeNull();
    expect(ensureSystemLocations).not.toHaveBeenCalled();
  });

  it('모두 같은 선반이면 회차와 작업 로그가 그 선반을 가리킨다', async () => {
    const { record, valuesOf } = build([shelf('a')]);

    await record(['a', 'a']);

    expect(valuesOf(wmsTables.inboundReceipts)[0].locationId).toBe('a');
    expect(valuesOf(wmsTables.inboundWorkLogs)[0].toLocationId).toBe('a');
  });

  it('선반 없는 줄은 입고존으로 간다', async () => {
    const mixed = build([shelf('a')]);
    await mixed.record(['a', undefined]);

    expect(mixed.receive.mock.calls.map(([command]) => command.toLocationId)).toEqual(['a', 'zone']);
    expect(mixed.valuesOf(wmsTables.inboundReceipts)[0].locationId).toBeNull();

    const plain = build([]);
    await plain.record([undefined, undefined]);

    expect(plain.valuesOf(wmsTables.inboundReceipts)[0].locationId).toBe('zone');
    expect(plain.valuesOf(wmsTables.inboundWorkLogs)[0].toLocationId).toBe('zone');
  });

  it('줄이 하나도 없는 요청은 지금처럼 입고존 회차로 남는다', async () => {
    const { record, valuesOf } = build([]);

    await record([]);

    expect(valuesOf(wmsTables.inboundReceipts)[0].locationId).toBe('zone');
  });

  it.each([
    ['없는 자리', []],
    ['다른 창고', [shelf('a', { warehouseId: 'other' })]],
    ['중지', [shelf('a', { isActive: false })]],
    ['시스템 자리', [shelf('a', { isSystem: true })]],
  ])('%s에는 넣지 않는다', async (_label, locations) => {
    const { record, receive, valuesOf } = build(locations);

    await expect(record(['a'])).rejects.toEqual(
      new BadRequestError('이 선반에는 넣을 수 없어요. 선반을 다시 골라 주세요'),
    );
    expect(receive).not.toHaveBeenCalled();
    expect(valuesOf(wmsTables.inboundReceipts)).toEqual([]);
  });
});

describe('InboundReceiptKernel.recordArrival 되풀이 확인', () => {
  beforeEach(() => jest.mocked(assertNoRecentSameStockChange).mockReset());

  it('안 넘기면 확인하지 않는다', async () => {
    await build([]).record([undefined]);

    expect(assertNoRecentSameStockChange).not.toHaveBeenCalled();
  });

  it('재고를 잠근 뒤 확인하고, 거절되면 아무것도 쓰지 않는다', async () => {
    jest.mocked(assertNoRecentSameStockChange).mockRejectedValue(new ConflictError('되풀이'));
    const { record, receive, inserted } = build([]);

    await expect(record([undefined], { repeatCheck: { knownEventIds: ['known'] } })).rejects.toThrow('되풀이');

    expect(jest.mocked(acquireStockAvailabilityLocks).mock.invocationCallOrder.at(-1)).toBeLessThan(
      jest.mocked(assertNoRecentSameStockChange).mock.invocationCallOrder[0],
    );
    expect(jest.mocked(assertNoRecentSameStockChange).mock.calls[0][1]).toMatchObject({
      direction: 'in',
      warehouseId: 'warehouse',
      lines: [{ skuId: 'sku-0', quantity: 1 }],
      knownEventIds: ['known'],
    });
    expect(receive).not.toHaveBeenCalled();
    expect(inserted).toEqual([]);
  });
});

/** 잠금이 잡히는 차례를 `steps` 에 적는다. */
function recordLocks(steps: string[], locations: ReturnType<typeof shelf>[] = []) {
  jest
    .mocked(acquireStockAvailabilityLocks)
    .mockReset()
    .mockImplementation(() => {
      steps.push('stock');

      return Promise.resolve();
    });
  jest
    .mocked(lockProductVariantsForSkus)
    .mockReset()
    .mockImplementation((_tx, skuIds) => {
      steps.push(`variants ${skuIds.join(',')}`);

      return Promise.resolve();
    });
  jest
    .mocked(lockWorkLocations)
    .mockReset()
    .mockImplementation((_tx, ids) => {
      steps.push(`locations ${[...new Set(ids)].join(',')}`);

      return Promise.resolve(new Map(locations.map((row) => [row.id, row])) as never);
    });
}

describe('InboundReceiptKernel.putaway', () => {
  it('재고, 판매 옵션, 선반 순으로 잠그고, 새 이동 이벤트일 때만 넣게 한다', async () => {
    const steps: string[] = [];
    recordLocks(steps, [shelf('zone', { isSystem: true }), shelf('shelf')]);
    const line = {
      id: 'line',
      receiptId: 'receipt',
      skuId: 'sku',
      originLocationId: 'zone',
      eventId: 'receive',
      quantity: 3,
      putawayFromOriginQty: 0,
      returnedQty: 0,
      canceledQty: 0,
    };
    const rowsOf = (table: unknown): unknown[] => {
      if (table === wmsTables.inboundReceiptLines) return [line];
      if (table === wmsTables.inboundReceipts) return [{ id: 'receipt', warehouseId: 'warehouse', status: 'posted' }];

      return [{ transitionType: 'RECEIVE' }];
    };
    const insert = jest.fn(() => ({ values: () => ({ returning: () => Promise.resolve([{ id: 'log' }]) }) }));
    const tx = {
      select: () => ({
        from: (table: unknown) => {
          const query = { limit: () => query, for: () => Promise.resolve(rowsOf(table)) };

          return { where: () => Object.assign(Promise.resolve(rowsOf(table)), query) };
        },
      }),
      update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
      insert,
    };
    const availability = { onHandQty: 3, inboundPendingQty: 3, batchControlledQty: 0 };
    const moveInternal = jest.fn().mockResolvedValue({ eventId: 'move' });
    const kernel = new InboundReceiptKernel(
      { moveInternal } as never,
      {} as never,
      {} as never,
      { getAvailability: jest.fn().mockResolvedValue(availability) } as never,
    );
    const input = { receiptLineId: 'line', toLocationId: 'shelf', quantity: 3, eventKey: 'k' };

    await kernel.putaway({ ...input, journalId: 'journal' }, tx as never);

    expect(steps).toEqual(['stock', 'variants sku', 'locations zone,shelf']);
    expect(moveInternal).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'k', requireNewEvent: true, journalId: 'journal' }),
      tx,
    );

    insert.mockClear();
    moveInternal.mockRejectedValue(new ConflictError('이미 쓴 키'));
    await expect(kernel.putaway(input, tx as never)).rejects.toBeInstanceOf(ConflictError);
    expect(insert).not.toHaveBeenCalled();
  });
});

interface BatchLine {
  id: string;
  skuId: string;
  receiptId: string;
}

describe('InboundReceiptKernel.putawayLines', () => {
  /** `found` 는 잠그기 전에 읽은 줄, `locked` 는 잠근 뒤의 줄이다. */
  function buildBatch(found: BatchLine[], warehouses: Record<string, string>, locked = found) {
    const steps: string[] = [];
    recordLocks(steps);
    const render = (value: SQL) => new PgDialect().sqlToQuery(value);
    const tx = {
      select: () => ({
        from: (table: unknown) => {
          const isLines = table === wmsTables.inboundReceiptLines;
          let id = '';
          let order = '';
          const query = {
            where: (where: SQL) => {
              id = String(render(where).params.at(-1));

              return query;
            },
            orderBy: (...columns: SQL[]) => {
              order = columns.map((column) => render(column).sql).join(', ');

              return query;
            },
            limit: () => query,
            for: (strength: string) => {
              steps.push(isLines ? `lines ${strength} order by ${order}` : `receipt ${id} ${strength}`);

              return Promise.resolve(
                isLines
                  ? locked.map((line) => ({ originLocationId: 'zone', ...line }))
                  : [{ id, warehouseId: warehouses[id] }],
              );
            },
          };

          return {
            ...query,
            innerJoin: () => ({
              where: () => {
                steps.push('read');

                return Promise.resolve(
                  found.map((line) => ({ skuId: line.skuId, warehouseId: warehouses[line.receiptId] })),
                );
              },
            }),
          };
        },
      }),
    };
    const kernel = new InboundReceiptKernel({} as never, {} as never, {} as never, {} as never);
    const putaway = jest.spyOn(kernel, 'putaway').mockImplementation((input) => {
      steps.push(`putaway ${input.receiptLineId}`);

      return Promise.resolve({ skuId: 'sku', warehouseId: 'warehouse', workLogId: `log-${input.receiptLineId}` });
    });
    const run = (ids: string[]) =>
      kernel.putawayLines(
        ids.map((receiptLineId) => ({ receiptLineId, toLocationId: 'shelf', quantity: 1, eventKey: receiptLineId })),
        tx as never,
      );

    return { run, steps, putaway };
  }

  const LOCK_LINES = 'lines update order by "inbound_receipt_lines"."id" asc';
  const first: BatchLine = { id: 'a', skuId: 'sku', receiptId: 'r1' };

  it('모든 줄(id 순), 회차(id 순), 재고, 판매 옵션, 선반을 차례로 잠근 뒤에 한 줄씩 넣는다', async () => {
    const { run, steps } = buildBatch(
      [
        { id: 'c', skuId: 'sku', receiptId: 'r2' },
        { id: 'b', skuId: 'sku', receiptId: 'r1' },
        { id: 'a', skuId: 'sku', receiptId: 'r2' },
      ],
      { r1: 'warehouse', r2: 'warehouse' },
    );

    const result = await run(['c', 'a', 'b']);

    expect(steps).toEqual([
      'read',
      LOCK_LINES,
      'receipt r1 no key update',
      'receipt r2 no key update',
      'stock',
      'variants sku',
      'locations zone,shelf',
      'putaway c',
      'putaway a',
      'putaway b',
    ]);
    expect(result).toEqual({ skuId: 'sku', warehouseId: 'warehouse', workLogIds: ['log-c', 'log-a', 'log-b'] });
  });

  it.each<[string, BatchLine[], Record<string, string>, object]>([
    [
      '상품이 섞이면 400',
      [first, { id: 'b', skuId: 'other', receiptId: 'r1' }],
      { r1: 'warehouse' },
      new BadRequestError('같은 상품만 한 번에 적치할 수 있어요'),
    ],
    [
      '창고가 섞이면 400',
      [first, { id: 'b', skuId: 'sku', receiptId: 'r2' }],
      { r1: 'warehouse', r2: 'elsewhere' },
      new BadRequestError('같은 창고에 들어온 물건만 한 번에 적치할 수 있어요'),
    ],
    ['없는 줄이 있으면 404', [first], { r1: 'warehouse' }, new NotFoundError('입고 줄을 찾을 수 없어요')],
  ])('%s — 줄을 잠그기 전에 거절하고, 잠근 뒤에도 다시 본다', async (_label, lines, warehouses, error) => {
    const before = buildBatch(lines, warehouses);

    await expect(before.run(['a', 'b'])).rejects.toEqual(error);
    expect(before.steps).toEqual(['read']);
    expect(before.putaway).not.toHaveBeenCalled();

    const valid = [first, { id: 'b', skuId: 'sku', receiptId: 'r1' }];
    const after = buildBatch(valid, warehouses, lines);

    await expect(after.run(['a', 'b'])).rejects.toEqual(error);
    expect(after.steps).toContain(LOCK_LINES);
    expect(after.steps).not.toContain('stock');
    expect(after.putaway).not.toHaveBeenCalled();
  });
});
