import { InventoryCommandService } from './inventory-command.service';

describe('InventoryCommandService.receive', () => {
  it('allocationBoxesLockedByCaller 를 트랜잭션 없이 받으면 새 트랜잭션을 열기 전에 던진다 — 상자 잠금은 부르는 쪽 트랜잭션에 있어야 한다', async () => {
    const dbService = { run: jest.fn() };
    const eventStore = { createEvent: jest.fn() };
    const service = new InventoryCommandService(dbService as never, eventStore as never, {} as never, {} as never);

    await expect(
      service.receive({
        skuId: '10000000-0000-4000-8000-000000000001',
        toWarehouseId: '10000000-0000-4000-8000-000000000002',
        quantity: 1,
        allocationBoxesLockedByCaller: true,
      }),
    ).rejects.toThrow('allocationBoxesLockedByCaller requires the caller transaction');
    expect(dbService.run).not.toHaveBeenCalled();
    expect(eventStore.createEvent).not.toHaveBeenCalled();
  });
});

describe('InventoryCommandService 가 정정 표시와 단가를 이벤트로 넘기기', () => {
  const SKU = '10000000-0000-4000-8000-000000000001';
  const WAREHOUSE = '10000000-0000-4000-8000-000000000002';
  const LOCATION = '10000000-0000-4000-8000-000000000003';
  const ORIGINAL = '10000000-0000-4000-8000-000000000005';

  const build = () => {
    const trx = {
      execute: () => Promise.resolve([]),
      query: {
        skus: { findFirst: () => Promise.resolve({ id: SKU, name: '상품' }) },
        stockLedgers: { findFirst: () => Promise.resolve({ qty: 10 }) },
      },
    };
    const createEvent = jest.fn().mockResolvedValue({ id: 'event' });
    const command = new InventoryCommandService(
      { run: (work: (tx: unknown) => unknown) => work(trx) } as never,
      { lockAllocationBoxes: jest.fn(), assertRemovable: jest.fn(), createEvent } as never,
      {} as never,
      {} as never,
    );

    return { command, createEvent, trx };
  };

  it('receive 는 정정 표시, 단가, 공급처를 넘긴다', async () => {
    const { command, createEvent, trx } = build();
    const extra = { correctsEventId: ORIGINAL, unitCost: 5000, supplierId: 'supplier' };

    await command.receive({ skuId: SKU, toWarehouseId: WAREHOUSE, toLocationId: LOCATION, quantity: 1, ...extra });

    expect(createEvent).toHaveBeenCalledWith(expect.objectContaining(extra), trx);
  });

  it.each(['adjustUp', 'adjustDown'] as const)('%s 는 정정 표시를 넘긴다', async (method) => {
    const { command, createEvent, trx } = build();

    await command[method]({
      skuId: SKU,
      warehouseId: WAREHOUSE,
      locationId: LOCATION,
      quantity: 1,
      correctsEventId: ORIGINAL,
    });

    expect(createEvent).toHaveBeenCalledWith(expect.objectContaining({ correctsEventId: ORIGINAL }), trx);
  });
});
