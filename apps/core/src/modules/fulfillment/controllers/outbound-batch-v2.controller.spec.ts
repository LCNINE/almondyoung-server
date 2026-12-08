import { REQUIRED_PERMISSIONS_KEY } from '@app/authorization';
import { OutboundBatchV2Controller } from './outbound-batch-v2.controller';

describe('OutboundBatchV2Controller read snapshot contract', () => {
  it('routes list filters and detail snapshot reads', async () => {
    const batches = {
      listBatches: jest.fn().mockResolvedValue([{ id: 'batch-1' }]),
      getBatch: jest.fn().mockResolvedValue({
        id: 'batch-1',
        warehouse: { supportedPickingStrategies: ['discrete'] },
        workItems: [],
        picking: null,
        inventorySession: null,
        toteAssignments: [],
      }),
    };
    const controller = new OutboundBatchV2Controller(batches as never);

    await controller.list('warehouse-1', 'created');
    await controller.detail('batch-1');

    expect(batches.listBatches).toHaveBeenCalledWith({ warehouseId: 'warehouse-1', status: 'created' });
    expect(batches.getBatch).toHaveBeenCalledWith('batch-1');
  });

  it('protects list/detail with the shipment read permission', () => {
    for (const name of ['list', 'detail'] as const) {
      const method = Object.getOwnPropertyDescriptor(OutboundBatchV2Controller.prototype, name)?.value as object;
      expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, method)).toEqual(['fulfillment.shipment.read']);
    }
  });

  it('rejects an invalid PostgreSQL enum filter before the query', () => {
    const batches = { listBatches: jest.fn() };
    const controller = new OutboundBatchV2Controller(batches as never);
    expect(() => controller.list(undefined, 'not-a-status')).toThrow(/Unsupported outbound batch status/);
    expect(batches.listBatches).not.toHaveBeenCalled();
  });

  it('passes createdFrom as a date and rejects an unreadable one before the query', async () => {
    const batches = { listBatches: jest.fn().mockResolvedValue([]) };
    const controller = new OutboundBatchV2Controller(batches as never);
    await controller.list('warehouse-1', undefined, '2026-11-25T15:00:00.000Z');
    expect(batches.listBatches).toHaveBeenCalledWith({
      warehouseId: 'warehouse-1',
      status: undefined,
      createdFrom: new Date('2026-11-25T15:00:00.000Z'),
    });
    expect(() => controller.list('warehouse-1', undefined, 'yesterday')).toThrow(/Invalid createdFrom/);
    expect(batches.listBatches).toHaveBeenCalledTimes(1);
  });

  it('passes createdTo as a date and rejects an unreadable one before the query', async () => {
    const batches = { listBatches: jest.fn().mockResolvedValue([]) };
    const controller = new OutboundBatchV2Controller(batches as never);
    await controller.list(undefined, undefined, undefined, '2026-12-08T15:00:00.000Z');
    expect(batches.listBatches).toHaveBeenCalledWith({
      warehouseId: undefined,
      status: undefined,
      createdFrom: undefined,
      createdTo: new Date('2026-12-08T15:00:00.000Z'),
    });
    expect(() => controller.list(undefined, undefined, undefined, 'not-a-date')).toThrow(
      'Invalid createdTo: not-a-date',
    );
    expect(batches.listBatches).toHaveBeenCalledTimes(1);
  });

  it('rejects an empty join-candidates code with 400', () => {
    const batches = { findJoinCandidates: jest.fn() };
    const controller = new OutboundBatchV2Controller(batches as never);
    expect(() => controller.findJoinCandidates('batch-1', '  ')).toThrow(/code is required/);
    expect(() => controller.findJoinCandidates('batch-1', undefined)).toThrow(/code is required/);
    expect(batches.findJoinCandidates).not.toHaveBeenCalled();
  });
});
