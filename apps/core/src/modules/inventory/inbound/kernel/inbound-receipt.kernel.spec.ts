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
