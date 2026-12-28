import { ConflictException } from '@nestjs/common';
import { NotFoundError } from '@app/shared';
import { StockEventEditReader } from './stock-event-edit.reader';

function build(row: Record<string, unknown> | undefined, free: number | Error = 4) {
  const stored = { fromLocationId: 'from', toLocationId: 'to', inProgress: null };
  const results: unknown[][] = [[stored], [], [{ memo: '눌림', actorId: null, createdAt: new Date(0) }]];
  const chain = (rows: unknown[]) => {
    const query = Object.assign(Promise.resolve(rows), {
      from: () => query,
      leftJoin: () => query,
      where: () => query,
      orderBy: () => query,
      limit: () => query,
    });

    return query;
  };
  const tx = { select: () => chain(results.shift() ?? []) };
  const list = jest.fn(() => Promise.resolve({ data: row ? [row] : [] }));
  const availability = jest.fn<Promise<unknown>, unknown[]>(() =>
    free instanceof Error ? Promise.reject(free) : Promise.resolve({ generallyAvailableQty: free }),
  );
  const preview = jest.fn<Promise<unknown>, unknown[]>(() =>
    Promise.resolve({ missingQty: 1, heldBy: [{ orderNo: 'A-1', quantity: 1, customerName: '이름' }] }),
  );
  const reader = new StockEventEditReader(
    { run: (fn: (trx: unknown) => unknown) => fn(tx) } as never,
    { listWarehouseEvents: list } as never,
    {} as never,
    {} as never,
    { getAvailability: availability } as never,
    { preview } as never,
  );

  return { get: () => reader.getDetail('event', { includeCost: false }), list, availability, preview };
}

const adjustment = (transitionType: string, quantity: number) => ({
  id: 'event',
  skuId: 'sku',
  warehouseId: 'wh',
  lineId: null,
  source: null,
  editable: true,
  transitionType,
  quantity,
});

describe('StockEventEditReader', () => {
  it('없거나 삭제된 기록은 404 다', async () => {
    await expect(build(undefined).get()).rejects.toBeInstanceOf(NotFoundError);
  });

  it('뺀 기록은 뺀 자리의 남은 재고까지 더 뺄 수 있고, 주문은 번호와 수량만 준다', async () => {
    const built = build(adjustment('ADJUST_DOWN', -3));
    const detail = await built.get();

    expect(built.availability.mock.calls[0][0]).toMatchObject({ sourceLocationId: 'from' });
    expect(built.preview.mock.calls[0][0]).toEqual({ skuId: 'sku', warehouseId: 'wh', quantity: 4 });
    expect(detail).toMatchObject({ minQuantity: 1, maxQuantity: 6, cancelableQty: null, returnableQty: null });
    expect(detail.heldBy).toEqual([{ orderNo: 'A-1', quantity: 1 }]);
    expect(detail.notes).toEqual([{ memo: '눌림', actorId: null, createdAt: '1970-01-01T00:00:00.000Z' }]);
  });

  it('늘린 기록은 넣은 자리에서 그 수량 안에서만 뺀다', async () => {
    const built = build(adjustment('ADJUST_UP', 3));

    await expect(built.get()).resolves.toMatchObject({ minQuantity: 1, maxQuantity: null });
    expect(built.availability.mock.calls[0][0]).toMatchObject({ sourceLocationId: 'to' });
    expect(built.preview.mock.calls[0][0]).toMatchObject({ quantity: 3 });
  });

  it('자리의 재고가 어긋나 있어도 조회는 되고 줄일 수만 없다', async () => {
    await expect(build(adjustment('ADJUST_UP', 3), new ConflictException()).get()).resolves.toMatchObject({
      minQuantity: 3,
      deleteLock: '그 자리에 남은 재고가 모자라서 삭제할 수 없어요.',
    });
  });

  it('출고는 재고를 보지 않고 원가 권한을 그대로 넘긴다', async () => {
    const built = build({ ...adjustment('SHIP', -4), editable: false });

    await expect(built.get()).resolves.toMatchObject({ quantityLock: '이 기록은 수정할 수 없어요', minQuantity: 4 });
    expect(built.availability).not.toHaveBeenCalled();
    expect((built.list.mock.calls as unknown[][])[0][1]).toEqual({ includeCost: false });
  });
});
