import { BadRequestException } from '@nestjs/common';
import { ConflictError } from '@app/shared';
import { createGlobalValidationPipe } from '../../../../platform/http/validation-pipe';
import { withStockEventEdits } from '../../core/services/stock-event-edits';
import { wmsTables } from '../../schema/inventory.schema';
import { CancelPurchaseOrderReceiptLineDto } from '../dto/purchase-order/receiving.dto';
import { PurchaseOrderReceivingManager } from './purchase-order-receiving.manager';

jest.mock('../../core/services/stock-event-edits', () => ({ withStockEventEdits: jest.fn() }));

function build(line: Record<string, unknown> = {}, poStatus = 'confirmed') {
  const purchaseOrderLine = {
    poId: 'po',
    skuId: 'sku',
    status: 'ordered',
    orderedQty: 20,
    receivedQty: 10,
    unitPrice: 1200,
    closedAt: null,
    ...line,
  };
  const rowsOf = (table: unknown): unknown[] => {
    if (table === wmsTables.purchaseOrderReceiptLines)
      return [{ poId: 'po', skuId: 'sku', receiptLineId: 'receipt-line', eventId: 'event' }];
    if (table === wmsTables.purchaseOrders) {
      return [{ id: 'po', status: poStatus, sourceWarehouseId: 'warehouse', supplierId: 'supplier' }];
    }

    return [purchaseOrderLine];
  };
  const saved: Record<string, unknown>[] = [];
  const order: string[] = [];
  const tx = {
    select: () => ({
      from: (table: unknown) => {
        const query = {
          innerJoin: () => query,
          where: () => query,
          orderBy: () => query,
          limit: () => query,
          for: () => {
            order.push('row lock');

            return query;
          },
          then: (resolve: (value: unknown[]) => unknown) => Promise.resolve(rowsOf(table)).then(resolve),
        };

        return query;
      },
    }),
    insert: () => ({ values: () => Promise.resolve() }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: () => {
          saved.push(values);

          return Promise.resolve();
        },
      }),
    }),
  };
  const withIdempotency = jest.fn(
    (_endpoint: string, _key: string, _body: unknown, handler: (trx: typeof tx) => Promise<unknown>) => handler(tx),
  );
  const cancelLine = jest.fn<Promise<unknown>, [{ quantity?: number; eventKey: string }, unknown]>((input) =>
    Promise.resolve({ skuId: 'sku', eventId: 'event', quantity: input.quantity ?? 10 }),
  );
  const increaseLine = jest.fn<Promise<unknown>, unknown[]>().mockResolvedValue({});
  const refresh = jest.fn();
  const recalculate = jest.fn();
  const recordArrival = jest.fn<Promise<unknown>, [{ lines: unknown[] }, unknown]>().mockResolvedValue({
    receipt: { id: 'receipt' },
    lines: [{ id: 'receipt-line', skuId: 'sku', quantity: 2 }],
  });
  const manager = new PurchaseOrderReceivingManager(
    {} as never,
    { cancelLine, increaseLine, recordArrival } as never,
    { withIdempotency } as never,
    { refresh } as never,
    {} as never,
    { recalculateAndPublishForSkus: recalculate } as never,
  );
  jest.mocked(withStockEventEdits).mockImplementation((_tx, _input, fn) => {
    order.push('event lock');

    return fn();
  });

  const cancel = (dto: CancelPurchaseOrderReceiptLineDto, actorId?: string) =>
    manager.cancelReceiptLine('receipt-line', dto, undefined, actorId);

  return {
    manager,
    cancel,
    cancelLine,
    increaseLine,
    refresh,
    recalculate,
    recordArrival,
    saved,
    order,
    tx,
    bodyOf: () => JSON.stringify(withIdempotency.mock.calls[0][2]),
  };
}

describe('PurchaseOrderReceivingManager.cancelReceiptLine', () => {
  it('10개 받은 줄에서 3개를 취소하면 받은 수가 7이 된다', async () => {
    const { cancel, cancelLine, saved } = build();

    await expect(cancel({ idempotencyKey: 'key', quantity: 3 })).resolves.toEqual({
      poId: 'po',
      skuId: 'sku',
      quantity: 3,
      receiptLineId: 'receipt-line',
    });

    expect(cancelLine.mock.calls[0][0]).toEqual({
      receiptLineId: 'receipt-line',
      quantity: 3,
      eventKey: 'purchase_order.receipt.cancel:key',
      expected: { source: 'purchase_order' },
    });
    expect(saved).toEqual([{ receivedQty: 7 }]);
  });

  it('발주와 품목을 잠그기 전에 이벤트를 잠그고, 발주 정산까지 끝난 뒤 내역을 남긴다', async () => {
    const { cancel, order, saved, tx } = build();
    let savedInside = 0;
    jest.mocked(withStockEventEdits).mockImplementation(async (_tx, _input, fn) => {
      order.push('event lock');
      const result = await fn();
      savedInside = saved.length;

      return result;
    });

    await cancel({ idempotencyKey: 'key', quantity: 3 }, 'actor');

    expect(withStockEventEdits).toHaveBeenLastCalledWith(
      tx,
      { eventIds: ['event'], work: '입고 취소', actorId: 'actor' },
      expect.any(Function),
    );
    expect(order).toEqual(['event lock', 'row lock', 'row lock']);
    expect(savedInside).toBe(1);
  });

  it('화면에서 본 마지막 수정을 보내면 수정 잠금에 넘긴다', async () => {
    const { cancel } = build();

    await cancel({ idempotencyKey: 'key', quantity: 3, lastEditId: null });

    expect(jest.mocked(withStockEventEdits).mock.lastCall?.[1]).toMatchObject({ lastEditId: null });
  });

  it('본 창고를 커널에 넘긴다', async () => {
    const { cancel, cancelLine } = build();

    await cancel({ idempotencyKey: 'key', expectedWarehouseId: 'warehouse' });

    expect(cancelLine.mock.calls[0][0]).toMatchObject({ expectedWarehouseId: 'warehouse' });
  });

  it('v2 의 가장 긴 키로도 원장 키 칸(128자)을 넘지 않는다', async () => {
    const { cancel, cancelLine } = build();

    await cancel({ contractVersion: 2, idempotencyKey: 'k'.repeat(90), quantity: 3 }, 'actor');

    const [{ eventKey }] = cancelLine.mock.calls[0];
    expect(eventKey).toMatch(/^purchase_order\.receipt\.cancel\.v2:k+$/);
    expect(eventKey.length).toBeLessThanOrEqual(128);
  });

  it.each([
    ['v1', {}, '{"receiptLineId":"receipt-line"}'],
    ['v1 수량', { quantity: 3 }, '{"receiptLineId":"receipt-line","quantity":3}'],
    ['v2', { contractVersion: 2 }, '{"actorId":"actor","receiptLineId":"receipt-line"}'],
    ['v2 수량', { contractVersion: 2, quantity: 3 }, '{"actorId":"actor","quantity":3,"receiptLineId":"receipt-line"}'],
    [
      'v1 마지막 수정',
      { quantity: 3, lastEditId: null },
      '{"receiptLineId":"receipt-line","quantity":3,"lastEditId":null}',
    ],
    ['마지막 수정 undefined', { lastEditId: undefined }, '{"receiptLineId":"receipt-line"}'],
    [
      'v2 마지막 수정 undefined',
      { contractVersion: 2, lastEditId: undefined },
      '{"actorId":"actor","receiptLineId":"receipt-line"}',
    ],
    [
      'v1 본 창고',
      { expectedWarehouseId: 'warehouse' },
      '{"receiptLineId":"receipt-line","expectedWarehouseId":"warehouse"}',
    ],
    ['본 창고 undefined', { expectedWarehouseId: undefined }, '{"receiptLineId":"receipt-line"}'],
    ['수량 undefined', { quantity: undefined }, '{"receiptLineId":"receipt-line"}'],
    [
      'v2 수량 undefined',
      { contractVersion: 2, quantity: undefined },
      '{"actorId":"actor","receiptLineId":"receipt-line"}',
    ],
  ])('%s 멱등 본문', async (_name, dto, expected) => {
    const { cancel, bodyOf } = build();

    await cancel({ idempotencyKey: 'key', ...dto }, 'actor');

    expect(bodyOf()).toBe(expected);
  });
});

describe('PurchaseOrderReceivingManager.changeReceiptLineQuantity', () => {
  const change = (built: ReturnType<typeof build>, delta: number) =>
    built.manager.changeReceiptLineQuantity({ receiptLineId: 'receipt-line', delta, eventKey: 'k' }, built.tx as never);

  it('줄이면 그만큼 취소하고 미입고로 돌린다', async () => {
    const built = build();

    await change(built, -7);

    expect(built.cancelLine.mock.calls[0][0]).toEqual({
      receiptLineId: 'receipt-line',
      quantity: 7,
      eventKey: 'k',
      expected: { source: 'purchase_order' },
    });
    expect(built.saved).toEqual([{ receivedQty: 3 }]);
    expect(built.increaseLine).not.toHaveBeenCalled();
    expect(built.refresh).toHaveBeenCalledWith('po', built.tx);
    expect(built.recalculate).toHaveBeenCalledWith(['sku'], built.tx);
  });

  it('남은 수량까지 늘리면 받은 수도 늘어난다', async () => {
    const built = build({ receivedQty: 17 });

    await change(built, 3);

    expect(built.increaseLine.mock.calls[0][0]).toEqual({
      receiptLineId: 'receipt-line',
      quantity: 3,
      eventKey: 'k',
      expected: { source: 'purchase_order' },
    });
    expect(built.saved).toEqual([{ receivedQty: 20 }]);
    expect(built.order).toEqual(['row lock', 'row lock']);
  });

  it.each([
    [3, { receivedQty: 17 }, 'confirmed'],
    [0, { receivedQty: 17, closedAt: new Date() }, 'confirmed'],
    [0, { receivedQty: 17 }, 'cancelled'],
  ])('남은 수량 %i개를 넘겨 늘릴 수 없다', async (remaining, line, status) => {
    const built = build(line, status);
    const changed = change(built, 4);

    await expect(changed).rejects.toBeInstanceOf(ConflictError);
    await expect(changed).rejects.toThrow(`발주에 남은 수량은 ${remaining}개예요. 넘는 수량은 직접 입고로 받아 주세요`);
    expect(built.increaseLine).not.toHaveBeenCalled();
    expect(built.saved).toEqual([]);
  });
});

describe('PurchaseOrderReceivingManager.receive', () => {
  it.each([
    [1200, 1200],
    [null, undefined],
  ])('발주 단가 %s 와 발주 공급처를 입고에 넘긴다', async (unitPrice, unitCost) => {
    const { manager, recordArrival } = build({ unitPrice });

    await manager.receive('po', {
      idempotencyKey: 'key',
      warehouseId: 'warehouse',
      lines: [{ skuId: 'sku', quantity: 2 }],
    });

    const [{ lines }] = recordArrival.mock.calls[0];
    expect(lines).toEqual([expect.objectContaining({ skuId: 'sku', unitCost, supplierId: 'supplier' })]);
  });
});

describe('발주 입고 취소 본문 검증', () => {
  const send = (body: object) =>
    createGlobalValidationPipe().transform(
      { idempotencyKey: 'key', ...body },
      { type: 'body', metatype: CancelPurchaseOrderReceiptLineDto },
    ) as Promise<unknown>;

  it('마지막 수정은 없어도 되고, 있으면 uuid 나 null 이다', async () => {
    const lastEditId = '10000000-0000-4000-8000-000000000001';

    await expect(send({ lastEditId })).resolves.toEqual({ idempotencyKey: 'key', lastEditId });
    await expect(send({ lastEditId: null })).resolves.toEqual({ idempotencyKey: 'key', lastEditId: null });
    await expect(send({ lastEditId: 'edit' })).rejects.toThrow(BadRequestException);
  });

  it('본 창고는 없어도 되고, 있으면 옛 기본 창고 id 도 받는다', async () => {
    const expectedWarehouseId = '00000000-0000-0000-0000-000000000001';

    await expect(send({ expectedWarehouseId })).resolves.toEqual({ idempotencyKey: 'key', expectedWarehouseId });

    for (const wrong of ['warehouse', null]) {
      await expect(send({ expectedWarehouseId: wrong })).rejects.toThrow(BadRequestException);
    }
  });

  it('수량은 없어도 되고, 있으면 1 이상의 정수다', async () => {
    await expect(send({})).resolves.toEqual({ idempotencyKey: 'key' });
    await expect(send({ quantity: 3 })).resolves.toEqual({ idempotencyKey: 'key', quantity: 3 });

    for (const quantity of [null, 1.5, 0, '3']) {
      await expect(send({ quantity })).rejects.toThrow(BadRequestException);
    }
  });
});
