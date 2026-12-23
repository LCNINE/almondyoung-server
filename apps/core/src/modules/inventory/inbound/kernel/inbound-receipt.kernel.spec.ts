import { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { BadRequestError } from '@app/shared';
import { wmsTables } from '../../schema/inventory.schema';
import { lockWorkLocations } from '../../shared/locks/location-work-lock';
import { acquireStockAvailabilityLocks } from '../../shared/locks/stock-availability-lock';
import { InboundReceiptKernel, RecordArrivalInput } from './inbound-receipt.kernel';

jest.mock('../../shared/locks/location-work-lock', () => ({ lockWorkLocations: jest.fn() }));
jest.mock('../../shared/locks/stock-availability-lock', () => ({ acquireStockAvailabilityLocks: jest.fn() }));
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
  const receive = jest.fn().mockResolvedValue({ eventId: 'event' });
  const ensureSystemLocations = jest.fn();
  const kernel = new InboundReceiptKernel(
    { receive } as never,
    { ensureSystemLocations, getSystemLocationByRole: jest.fn().mockResolvedValue({ id: 'zone' }) } as never,
    { lockAllocationBoxes: jest.fn() } as never,
    {} as never,
  );
  const record = (locationIds: (string | undefined)[]) =>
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
      } satisfies RecordArrivalInput,
      tx as never,
    );
  const valuesOf = (table: unknown) => inserted.filter((row) => row.table === table).map((row) => row.value);

  return { record, receive, ensureSystemLocations, valuesOf };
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

describe('InboundReceiptKernel.putawayLines', () => {
  function buildBatch(lines: { id: string; skuId: string; receiptId: string }[], warehouses: Record<string, string>) {
    const steps: string[] = [];
    const wheres: string[] = [];
    const tx = {
      select: () => ({
        from: (table: unknown) => {
          const isLines = table === wmsTables.inboundReceiptLines;
          const query = {
            where: (where: SQL) => {
              wheres.push(...new PgDialect().sqlToQuery(where).params.map(String));

              return query;
            },
            orderBy: () => query,
            limit: () => query,
            for: (strength: string) => {
              const id = wheres.at(-1) ?? '';
              steps.push(isLines ? `lines ${strength}` : `receipt ${id} ${strength}`);

              return Promise.resolve(
                isLines
                  ? lines.map((line) => ({ originLocationId: 'zone', ...line }))
                  : [{ id, warehouseId: warehouses[id] }],
              );
            },
          };

          return query;
        },
      }),
    };
    jest
      .mocked(acquireStockAvailabilityLocks)
      .mockReset()
      .mockImplementation(() => {
        steps.push('stock');

        return Promise.resolve();
      });
    jest
      .mocked(lockWorkLocations)
      .mockReset()
      .mockImplementation((_tx, ids) => {
        steps.push(`locations ${[...new Set(ids)].join(',')}`);

        return Promise.resolve(new Map());
      });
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

  it('모든 줄, 회차(id 순), 재고, 선반을 차례로 잠근 뒤에 한 줄씩 넣는다', async () => {
    const { run, steps } = buildBatch(
      [
        { id: 'a', skuId: 'sku', receiptId: 'r2' },
        { id: 'b', skuId: 'sku', receiptId: 'r1' },
        { id: 'c', skuId: 'sku', receiptId: 'r2' },
      ],
      { r1: 'warehouse', r2: 'warehouse' },
    );

    const result = await run(['c', 'a', 'b']);

    expect(steps).toEqual([
      'lines update',
      'receipt r1 no key update',
      'receipt r2 no key update',
      'stock',
      'locations zone,shelf',
      'putaway c',
      'putaway a',
      'putaway b',
    ]);
    expect(result).toEqual({ skuId: 'sku', warehouseId: 'warehouse', workLogIds: ['log-c', 'log-a', 'log-b'] });
  });

  it.each([
    ['상품이 섞이면', [{ id: 'b', skuId: 'other', receiptId: 'r1' }], { r1: 'warehouse' }],
    ['창고가 섞이면', [{ id: 'b', skuId: 'sku', receiptId: 'r2' }], { r1: 'warehouse', r2: 'elsewhere' }],
  ])('%s 재고를 잠그기 전에 400', async (_label, extra, warehouses) => {
    const { run, steps, putaway } = buildBatch([{ id: 'a', skuId: 'sku', receiptId: 'r1' }, ...extra], warehouses);

    await expect(run(['a', 'b'])).rejects.toBeInstanceOf(BadRequestError);
    expect(steps).not.toContain('stock');
    expect(putaway).not.toHaveBeenCalled();
  });

  it('없는 줄이 있으면 한 줄도 넣지 않고 404', async () => {
    const { run, putaway } = buildBatch([{ id: 'a', skuId: 'sku', receiptId: 'r1' }], { r1: 'warehouse' });

    await expect(run(['a', 'b'])).rejects.toMatchObject({ status: 404 });
    expect(putaway).not.toHaveBeenCalled();
  });
});
