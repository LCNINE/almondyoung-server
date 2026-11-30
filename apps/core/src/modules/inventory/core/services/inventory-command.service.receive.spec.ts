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
