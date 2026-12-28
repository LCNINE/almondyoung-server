import { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { BadRequestException } from '@nestjs/common';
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

  return { kernel, tx, record, receive, ensureSystemLocations, valuesOf, inserted };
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

describe('InboundReceiptKernel.recordArrival 단가와 공급처', () => {
  it('줄에 실린 단가와 공급처를 입고 이벤트에 넘긴다', async () => {
    const { kernel, tx, receive } = build([]);

    await kernel.recordArrival(
      {
        source: 'purchase_order',
        warehouseId: 'warehouse',
        reason: 'planned_inbound',
        lines: [{ skuId: 'sku', quantity: 1, eventKey: 'k', unitCost: 1200, supplierId: 'supplier' }],
      },
      tx as never,
    );

    expect(receive.mock.calls[0][0]).toMatchObject({ unitCost: 1200, supplierId: 'supplier' });
  });

  it('이미 쓴 이벤트 키면 옛 이벤트에 줄을 더 붙이지 않게 새 이벤트를 요구한다', async () => {
    const { record, receive } = build([]);

    await record([undefined]);

    expect(receive.mock.calls[0][0]).toMatchObject({ requireNewEvent: true });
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

interface LineCounters {
  quantity: number;
  putawayFromOriginQty: number;
  returnedQty: number;
  canceledQty: number;
}

/** 줄 하나의 카운터를 들고 있는 취소·회송용 커널. `steps` 에는 잠그고 쓴 차례가 남는다. */
function buildRemoval(
  counters: Partial<LineCounters> = {},
  options: { eventQuantity?: number; corrected?: boolean; onHand?: number; siblings?: LineCounters[] } = {},
) {
  const steps: string[] = [];
  recordLocks(steps);
  const line = {
    id: 'line',
    receiptId: 'receipt',
    skuId: 'sku',
    source: 'direct',
    originLocationId: 'zone',
    eventId: 'receive',
    quantity: 10,
    putawayFromOriginQty: 0,
    returnedQty: 0,
    canceledQty: 0,
    ...counters,
  };
  const receipt = { id: 'receipt', warehouseId: 'warehouse', status: 'posted', totalQuantity: 10 };
  const logs: Record<string, unknown>[] = [];
  const names = new Map<unknown, string>([
    [wmsTables.inboundReceiptLines, 'line'],
    [wmsTables.inboundReceipts, 'receipt'],
    [wmsTables.stockEvents, 'event'],
  ]);
  const rowsOf = (table: unknown, where: SQL): unknown[] => {
    if (table === wmsTables.inboundReceiptLines) return [{ ...line }, ...(options.siblings ?? [])];
    if (table === wmsTables.inboundReceipts) return [{ ...receipt }];

    const isCorrection = new PgDialect().sqlToQuery(where).sql.includes('corrects_event_id');
    if (isCorrection) return options.corrected ? [{ id: 'correction' }] : [];

    return [{ id: 'receive', quantity: options.eventQuantity ?? line.quantity }];
  };
  const tx = {
    select: () => ({
      from: (table: unknown) => ({
        where: (where: SQL) => {
          const rows = rowsOf(table, where);
          const query = {
            limit: () => query,
            for: (strength: string) => {
              steps.push(`${names.get(table)} ${strength}`);

              return Promise.resolve(rows);
            },
            then: (resolve: (value: unknown[]) => unknown) => Promise.resolve(rows).then(resolve),
          };

          return query;
        },
      }),
    }),
    update: (table: unknown) => ({
      set: (values: Record<string, unknown>) => ({
        where: () => {
          steps.push(`write ${names.get(table)}`);
          Object.assign(table === wmsTables.inboundReceiptLines ? line : receipt, values);

          return Promise.resolve();
        },
      }),
    }),
    insert: () => ({
      values: (value: Record<string, unknown>) => {
        steps.push('log');
        logs.push(value);

        return Promise.resolve();
      },
    }),
  };
  const step = (name: string, value?: object) =>
    jest.fn<Promise<object | undefined>, unknown[]>(() => {
      steps.push(name);

      return Promise.resolve(value);
    });
  const eventStore = {
    lockAllocationBoxes: step('boxes'),
    assertRemovable: step('removable'),
    createEvent: step('create', { id: 'adjusted' }),
    reverseEvent: step('reverse', { id: 'reversed' }),
  };
  const onHandQty = options.onHand ?? line.quantity - line.putawayFromOriginQty - line.returnedQty - line.canceledQty;
  const kernel = new InboundReceiptKernel(
    {} as never,
    {} as never,
    eventStore as never,
    {
      getAvailability: () => Promise.resolve({ onHandQty, inboundPendingQty: onHandQty, batchControlledQty: 0 }),
    } as never,
  );
  const cancel = (quantity?: number, eventKey = 'cancel-key', expectedWarehouseId?: string) =>
    kernel.cancelLine(
      { receiptLineId: 'line', quantity, eventKey, expectedWarehouseId, expected: { source: 'direct' } },
      tx as never,
    );
  const giveBack = (quantity: number, expectedWarehouseId?: string) =>
    kernel.returnLine({ receiptLineId: 'line', quantity, eventKey: 'return-key', expectedWarehouseId }, tx as never);

  return { cancel, giveBack, line, receipt, logs, steps, eventStore };
}

describe('InboundReceiptKernel.cancelLine', () => {
  it('2개를 적치한 줄에서 남은 8개를 취소하면 역분개 대신 원위치에서 8개를 뺀다', async () => {
    const { cancel, line, receipt, logs, steps, eventStore } = buildRemoval({ putawayFromOriginQty: 2 });

    await expect(cancel(8)).resolves.toEqual({ skuId: 'sku', eventId: 'adjusted', quantity: 8 });

    expect(line.canceledQty).toBe(8);
    expect(eventStore.reverseEvent).not.toHaveBeenCalled();
    expect(eventStore.createEvent.mock.calls[0][0]).toMatchObject({
      skuId: 'sku',
      fromWarehouseId: 'warehouse',
      fromLocationId: 'zone',
      fromState: 'ON_HAND',
      transitionType: 'ADJUST_DOWN',
      quantity: 8,
      reason: '입고 취소',
      idempotencyKey: 'cancel-key',
      requireNewEvent: true,
      correctsEventId: 'receive',
    });
    expect(eventStore.lockAllocationBoxes.mock.calls[0][0]).toEqual([
      { skuId: 'sku', warehouseId: 'warehouse', delta: -8 },
    ]);
    expect(eventStore.assertRemovable.mock.calls[0][0]).toEqual({
      skuId: 'sku',
      warehouseId: 'warehouse',
      quantity: 8,
    });
    expect(logs).toEqual([expect.objectContaining({ type: 'CANCEL', quantity: 8, eventId: 'adjusted' })]);
    expect(receipt.status).toBe('posted');
    expect(steps).toEqual([
      'line update',
      'receipt no key update',
      'boxes',
      'stock',
      'removable',
      'write line',
      'create',
      'log',
    ]);
  });

  it.each([
    [{ putawayFromOriginQty: 2 }, 9, 8],
    [{ canceledQty: 3 }, 8, 7],
    [{ canceledQty: 10 }, 10, 0],
    [{}, 0, 10],
  ])('%j 인 줄에서 %i개는 취소할 수 없다', async (counters, quantity, limit) => {
    const { cancel, steps } = buildRemoval(counters);

    await expect(cancel(quantity)).rejects.toEqual(new BadRequestError(`취소할 수 있는 수량은 ${limit}개예요`));
    expect(steps).toEqual(['line update', 'receipt no key update']);
  });

  it.each([10, undefined])('손대지 않은 줄을 전부 취소하면(수량 %s) 역분개한다', async (quantity) => {
    const { cancel, line, receipt, steps, eventStore } = buildRemoval();

    await expect(cancel(quantity)).resolves.toEqual({ skuId: 'sku', eventId: 'reversed', quantity: 10 });

    expect(line.canceledQty).toBe(10);
    expect(eventStore.createEvent).not.toHaveBeenCalled();
    expect(receipt).toMatchObject({ status: 'voided', totalQuantity: 0 });
    expect(steps).toEqual([
      'line update',
      'receipt no key update',
      'event update',
      'boxes',
      'stock',
      'write line',
      'reverse',
      'log',
      'write receipt',
    ]);
  });

  it('고친 적이 있는 기록을 수량을 적어 전부 취소하면 역분개하지 않는다', async () => {
    for (const options of [{ corrected: true }, { eventQuantity: 7 }]) {
      const { cancel, receipt, eventStore } = buildRemoval({}, options);

      await expect(cancel(10)).resolves.toEqual({ skuId: 'sku', eventId: 'adjusted', quantity: 10 });
      expect(eventStore.reverseEvent).not.toHaveBeenCalled();
      expect(receipt.status).toBe('voided');
    }
  });

  it.each([
    ['7개에서 10개로 늘리기만 한', { eventQuantity: 7, corrected: true }],
    ['창고를 옮기기만 한', { corrected: true }],
  ])('%s 줄은 수량을 안 보내면 409 이고 아무것도 쓰지 않는다', async (_name, options) => {
    const { cancel, line, logs, eventStore } = buildRemoval({}, options);
    const canceled = cancel();

    await expect(canceled).rejects.toBeInstanceOf(ConflictError);
    await expect(canceled).rejects.toThrow('입고 수량이나 창고가 바뀌었어요. 새로 불러온 뒤 다시 해 주세요');
    expect(line.canceledQty).toBe(0);
    expect(logs).toEqual([]);
    expect(eventStore.reverseEvent).not.toHaveBeenCalled();
    expect(eventStore.createEvent).not.toHaveBeenCalled();
  });

  it('본 창고가 지금 회차의 창고와 다르면 줄과 회차만 잠그고 409 다', async () => {
    const { cancel, line, steps } = buildRemoval();
    const canceled = cancel(10, 'key', 'old-warehouse');

    await expect(canceled).rejects.toBeInstanceOf(ConflictError);
    await expect(canceled).rejects.toThrow('이 입고는 다른 창고로 옮겨졌어요. 새로 불러온 뒤 다시 해 주세요');
    expect(line.canceledQty).toBe(0);
    expect(steps).toEqual(['line update', 'receipt no key update']);
  });

  it('본 창고가 같으면 대소문자가 달라도 취소한다', async () => {
    const { cancel, line } = buildRemoval();

    await cancel(10, 'key', 'WAREHOUSE');

    expect(line.canceledQty).toBe(10);
  });

  it('3개를 취소한 뒤 남은 7개를 취소하면 7개만 빼고 회차를 무효로 돌린다', async () => {
    const { cancel, line, receipt, eventStore } = buildRemoval({}, { corrected: true });

    await cancel(3, 'first');
    expect(receipt.status).toBe('posted');
    await cancel(7, 'second');

    expect(eventStore.createEvent.mock.calls.map(([event]) => event)).toEqual([
      expect.objectContaining({ transitionType: 'ADJUST_DOWN', quantity: 3 }),
      expect.objectContaining({ transitionType: 'ADJUST_DOWN', quantity: 7 }),
    ]);
    expect(eventStore.reverseEvent).not.toHaveBeenCalled();
    expect(line.canceledQty).toBe(10);
    expect(receipt).toMatchObject({ status: 'voided', totalQuantity: 0 });
  });

  it('형제 줄에 남은 수량이 있으면 회차를 그대로 둔다', async () => {
    const sibling = { quantity: 5, putawayFromOriginQty: 0, returnedQty: 0, canceledQty: 4 };
    const { cancel, receipt } = buildRemoval({}, { siblings: [sibling] });

    await cancel(10);

    expect(receipt.status).toBe('posted');
  });

  it.each([
    [{ putawayFromOriginQty: 2 }, '적치한 물건이 있어 취소할 수 없어요. 적치를 먼저 취소해 주세요'],
    [{ returnedQty: 2 }, 'cannot cancel: returns exist; cancel returns first'],
    [{ canceledQty: 2 }, 'already canceled'],
  ])('수량을 안 보내면 %j 인 줄은 지금 문구로 거절한다', async (counters, message) => {
    const { cancel, line, eventStore } = buildRemoval(counters);

    await expect(cancel()).rejects.toEqual(new BadRequestException(message));
    expect(line).toMatchObject(counters);
    expect(eventStore.reverseEvent).not.toHaveBeenCalled();
    expect(eventStore.createEvent).not.toHaveBeenCalled();
  });

  it('원위치에 실제 재고가 모자라면 아무것도 쓰지 않는다', async () => {
    const { cancel, line, eventStore } = buildRemoval({ putawayFromOriginQty: 2 }, { onHand: 4 });

    await expect(cancel(5)).rejects.toEqual(new BadRequestException('insufficient on-hand at origin to cancel'));
    expect(line.canceledQty).toBe(0);
    expect(eventStore.createEvent).not.toHaveBeenCalled();
  });
});

describe('InboundReceiptKernel.returnLine', () => {
  it('2개를 적치한 줄에서 남은 8개를 회송한다', async () => {
    const { giveBack, line, eventStore } = buildRemoval({ putawayFromOriginQty: 2 });

    await giveBack(8);

    expect(line).toMatchObject({ returnedQty: 8, canceledQty: 0, putawayFromOriginQty: 2 });
    expect(eventStore.createEvent.mock.calls[0][0]).toMatchObject({
      transitionType: 'ADJUST_DOWN',
      quantity: 8,
      reason: 'RETURN',
      requireNewEvent: true,
    });
    expect(eventStore.createEvent.mock.calls[0][0]).not.toHaveProperty('correctsEventId');
  });

  it('이미 쓴 키이거나 새 이벤트가 없으면 던져서 회송을 통째로 되돌린다', async () => {
    const reused = buildRemoval();
    reused.eventStore.createEvent.mockRejectedValue(new ConflictError('이미 처리한 요청'));
    await expect(reused.giveBack(1)).rejects.toBeInstanceOf(ConflictError);
    expect(reused.logs).toEqual([]);

    const missing = buildRemoval();
    missing.eventStore.createEvent.mockResolvedValue(undefined);
    await expect(missing.giveBack(1)).rejects.toThrow('return event was not created');
    expect(missing.logs).toEqual([]);
  });

  it('본 창고가 지금 회차의 창고와 다르면 회송하지 않고 409 다', async () => {
    const { giveBack, line, steps } = buildRemoval();
    const returned = giveBack(1, 'old-warehouse');

    await expect(returned).rejects.toBeInstanceOf(ConflictError);
    await expect(returned).rejects.toThrow('이 입고는 다른 창고로 옮겨졌어요. 새로 불러온 뒤 다시 해 주세요');
    expect(line.returnedQty).toBe(0);
    expect(steps).toEqual(['line update', 'receipt no key update']);

    await giveBack(1, 'warehouse');
    expect(line.returnedQty).toBe(1);
  });

  it('남은 수량보다 많이 회송할 수 없다', async () => {
    const { giveBack } = buildRemoval({ putawayFromOriginQty: 2 });

    await expect(giveBack(9)).rejects.toEqual(new BadRequestException('quantity exceeds origin available'));
  });
});

/** 줄과 회차를 들고 있는 늘리기·창고 이동용 커널 */
function buildEdit(
  counters: Partial<LineCounters & { source: string; originLocationId: string | null }> = {},
  options: { siblings?: LineCounters[]; originActive?: boolean; originWarehouse?: string; onHand?: number } = {},
) {
  const steps: string[] = [];
  recordLocks(steps, [
    shelf('zone', { isActive: options.originActive ?? true, warehouseId: options.originWarehouse ?? 'old' }),
  ]);
  const line = {
    id: 'line',
    receiptId: 'receipt',
    skuId: 'sku',
    source: 'direct',
    originLocationId: 'zone',
    eventId: 'receive',
    quantity: 10,
    putawayFromOriginQty: 0,
    returnedQty: 0,
    canceledQty: 0,
    ...counters,
  };
  const occurredAt = new Date('2026-12-20T00:00:00Z');
  const receipt = {
    id: 'receipt',
    warehouseId: 'old',
    status: 'posted',
    method: 'simple',
    totalQuantity: 30,
    occurredAt,
    journalId: 'journal',
  };
  const logs: Record<string, unknown>[] = [];
  const created: Record<string, unknown>[] = [];
  const tx = {
    select: () => ({
      from: (table: unknown) => ({
        where: () => {
          const isLine = table === wmsTables.inboundReceiptLines;
          const rows = isLine ? [{ ...line }] : [{ ...receipt }];
          // 줄을 옮긴 뒤 옛 회차에 남은 줄을 묻는다
          const left = isLine && line.receiptId !== 'receipt' ? (options.siblings ?? []) : rows;
          const query = {
            limit: () => query,
            for: (strength: string) => {
              steps.push(`${isLine ? 'line' : 'receipt'} ${strength}`);

              return Promise.resolve(rows);
            },
            then: (resolve: (value: unknown[]) => unknown) => Promise.resolve(left).then(resolve),
          };

          return query;
        },
      }),
    }),
    update: (table: unknown) => ({
      set: (values: Record<string, unknown>) => ({
        where: () => {
          const isLine = table === wmsTables.inboundReceiptLines;
          steps.push(`write ${isLine ? 'line' : 'receipt'}`);
          Object.assign(isLine ? line : receipt, values);

          return Promise.resolve();
        },
      }),
    }),
    insert: (table: unknown) => ({
      values: (value: Record<string, unknown>) => {
        if (table === wmsTables.inboundWorkLogs) {
          logs.push(value);

          return Promise.resolve();
        }

        created.push(value);

        return { returning: () => Promise.resolve([{ ...value, id: 'new-receipt' }]) };
      },
    }),
  };
  const step = (name: string, value?: object) =>
    jest.fn<Promise<object | undefined>, unknown[]>(() => {
      steps.push(name);

      return Promise.resolve(value);
    });
  const command = { receive: step('receive', { eventId: 'added' }) };
  const eventStore = {
    lockAllocationBoxes: step('boxes'),
    assertRemovable: step('removable'),
    createEvent: step('create', { id: 'moved' }),
  };
  const kernel = new InboundReceiptKernel(
    command as never,
    {
      ensureSystemLocations: step('system locations'),
      getSystemLocationByRole: () => Promise.resolve({ id: 'new-zone' }),
    } as never,
    eventStore as never,
    {
      getAvailability: () => Promise.resolve({ onHandQty: options.onHand ?? line.quantity - line.canceledQty }),
    } as never,
  );
  const increase = (quantity: number, source: 'direct' | 'purchase_order' = 'direct') =>
    kernel.increaseLine({ receiptLineId: 'line', quantity, eventKey: 'edit-key', expected: { source } }, tx as never);
  const move = (toWarehouseId = 'new') =>
    kernel.moveLineWarehouse({ receiptLineId: 'line', toWarehouseId, eventKey: 'move-key' }, tx as never);

  return { kernel, tx, increase, move, line, receipt, logs, created, steps, command, eventStore, occurredAt };
}

describe('InboundReceiptKernel.increaseLine', () => {
  it('원위치에 새 입고 이벤트를 쓰고 줄과 회차의 수량을 늘린다', async () => {
    const { increase, line, receipt, logs, steps, command, eventStore } = buildEdit({ putawayFromOriginQty: 2 });

    await expect(increase(5)).resolves.toEqual({ skuId: 'sku', eventId: 'added', quantity: 5 });

    expect(command.receive.mock.calls[0][0]).toMatchObject({
      skuId: 'sku',
      toWarehouseId: 'old',
      toLocationId: 'zone',
      quantity: 5,
      idempotencyKey: 'edit-key',
      correctsEventId: 'receive',
      requireNewEvent: true,
    });
    expect(eventStore.lockAllocationBoxes.mock.calls[0][0]).toEqual([{ skuId: 'sku', warehouseId: 'old', delta: 5 }]);
    expect(line.quantity).toBe(15);
    expect(receipt.totalQuantity).toBe(35);
    expect(logs).toEqual([expect.objectContaining({ type: 'INBOUND', lineId: 'line', quantity: 5, eventId: 'added' })]);
    expect(steps).toEqual([
      'line update',
      'receipt no key update',
      'boxes',
      'stock',
      'variants sku',
      'locations zone',
      'receive',
      'write line',
      'write receipt',
    ]);
  });

  it('다른 문서가 받은 줄, 1개 미만, 전부 취소한 줄, 안 쓰는 선반은 재고를 늘리지 않는다', async () => {
    for (const [built, quantity] of [
      [buildEdit({ source: 'purchase_order' }), 1],
      [buildEdit({ source: 'inbound_shipment' }), 1],
      [buildEdit(), 0],
      [buildEdit({ canceledQty: 10 }), 1],
      [buildEdit({}, { originActive: false }), 1],
      [buildEdit({}, { originWarehouse: 'other' }), 1],
    ] as const) {
      await expect(built.increase(quantity)).rejects.toThrow();
      expect(built.command.receive).not.toHaveBeenCalled();
      expect(built.line.quantity).toBe(10);
    }
  });
});

describe('InboundReceiptKernel.moveLineWarehouse', () => {
  it('남은 수량을 새 창고 입고존으로 옮기고 줄은 옛 회차를 이은 새 회차로 간다', async () => {
    const { move, line, receipt, created, steps, eventStore, occurredAt } = buildEdit({ canceledQty: 3 });

    await move();

    expect(created).toEqual([
      {
        method: 'simple',
        warehouseId: 'new',
        locationId: 'new-zone',
        occurredAt,
        status: 'posted',
        totalQuantity: 10,
        journalId: 'journal',
      },
    ]);
    expect(line).toMatchObject({
      receiptId: 'new-receipt',
      originLocationId: 'new-zone',
      quantity: 10,
      canceledQty: 3,
    });
    expect(receipt).toMatchObject({ status: 'voided', totalQuantity: 0 });
    expect(eventStore.createEvent.mock.calls[0][0]).toMatchObject({
      skuId: 'sku',
      fromWarehouseId: 'old',
      fromLocationId: 'zone',
      fromState: 'ON_HAND',
      toWarehouseId: 'new',
      toLocationId: 'new-zone',
      toState: 'ON_HAND',
      transitionType: 'MOVE',
      quantity: 7,
      idempotencyKey: 'move-key',
      correctsEventId: 'receive',
      requireNewEvent: true,
    });
    expect(steps.indexOf('write line')).toBeLessThan(steps.indexOf('create'));
  });

  it('두 창고의 상자를 먼저, 그다음 두 창고의 재고를 한 번에 잠근다', async () => {
    const { move, steps, eventStore } = buildEdit();

    await move();

    expect(eventStore.lockAllocationBoxes.mock.calls[0][0]).toEqual([
      { skuId: 'sku', warehouseId: 'old', delta: -10 },
      { skuId: 'sku', warehouseId: 'new', delta: 10 },
    ]);
    expect(jest.mocked(acquireStockAvailabilityLocks).mock.calls[0][1]).toEqual([
      expect.objectContaining({ skuId: 'sku', warehouseId: 'old' }),
      expect.objectContaining({ skuId: 'sku', warehouseId: 'new' }),
    ]);
    expect(steps.slice(0, 5)).toEqual(['line update', 'receipt no key update', 'boxes', 'stock', 'stock']);
    expect(steps.indexOf('removable')).toBeLessThan(steps.indexOf('variants sku'));
    expect(steps.indexOf('variants sku')).toBeLessThan(steps.indexOf('system locations'));
  });

  it('수량까지 함께 바꿀 때 미리 잠그면 새 창고에는 바뀐 수량이 들어온다고 본다', async () => {
    const { kernel, tx, eventStore } = buildEdit();

    await kernel.lockLineMove({ receiptLineId: 'line', toWarehouseId: 'new', quantity: 15 }, tx as never);

    expect(eventStore.lockAllocationBoxes.mock.calls[0][0]).toEqual([
      { skuId: 'sku', warehouseId: 'old', delta: -10 },
      { skuId: 'sku', warehouseId: 'new', delta: 15 },
    ]);
  });

  it('옛 회차에 다른 줄이 남아 있으면 그 줄의 합계만 남긴다', async () => {
    const sibling = { quantity: 20, putawayFromOriginQty: 0, returnedQty: 0, canceledQty: 4 };
    const { move, receipt } = buildEdit({}, { siblings: [sibling] });

    await move();

    expect(receipt).toMatchObject({ status: 'posted', totalQuantity: 20 });
  });

  it.each([
    ['선반에 넣은 줄', { putawayFromOriginQty: 2 }, 'new'],
    ['회송한 줄', { returnedQty: 2 }, 'new'],
    ['전부 취소한 줄', { canceledQty: 10 }, 'new'],
    ['선적 상자로 받은 줄', { source: 'inbound_shipment' }, 'new'],
    ['같은 창고', {}, 'OLD'],
  ])('%s은 옮기지 않는다', async (_name, counters, to) => {
    const { move, eventStore, created } = buildEdit(counters);

    await expect(move(to)).rejects.toBeInstanceOf(ConflictError);
    expect(created).toEqual([]);
    expect(eventStore.createEvent).not.toHaveBeenCalled();
  });

  it('작업 중인 주문이 잡은 재고면 아무것도 쓰지 않는다', async () => {
    const { move, eventStore, created, line } = buildEdit();
    eventStore.assertRemovable.mockRejectedValue(new ConflictError('잡은 재고'));

    await expect(move()).rejects.toThrow('잡은 재고');
    expect(created).toEqual([]);
    expect(line.receiptId).toBe('receipt');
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
