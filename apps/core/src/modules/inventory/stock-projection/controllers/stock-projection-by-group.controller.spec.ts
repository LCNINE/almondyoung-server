import { RequestMethod } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { PermissionCheckpoints, REQUIRED_PERMISSIONS_KEY } from '@app/authorization';
import { createCheckpointsForTesting } from '@app/authorization/testing/checkpoints';
import { StockProjectionController } from './stock-projection.controller';
import { StockProjectionService } from '../services/stock-projection.service';

describe('grouped stock route contract', () => {
  it('exposes the read-only route with the same stock permission as the existing summary', () => {
    const route = StockProjectionController.prototype.listStockSummariesByGroup;
    const existing = StockProjectionController.prototype.listStockSummaries;

    expect(Reflect.getMetadata(PATH_METADATA, StockProjectionController)).toBe('inventory');
    expect(Reflect.getMetadata(PATH_METADATA, route)).toBe('/stocks/summary/by-group');
    expect(Reflect.getMetadata(METHOD_METADATA, route)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, route)).toEqual(['inventory.stock.read']);
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, route)).toEqual(
      Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, existing),
    );
  });

  it.each([true, false])('passes the cost permission decision (%s) to the service', async (includeCost) => {
    const listStockSummariesByGroup = jest.fn().mockResolvedValue({ data: [] });
    const check = jest.fn().mockReturnValue(includeCost);
    const module = await Test.createTestingModule({
      controllers: [StockProjectionController],
      providers: [
        { provide: StockProjectionService, useValue: { listStockSummariesByGroup } },
        { provide: PermissionCheckpoints, useValue: { check } },
      ],
    }).compile();
    const query = { page: 1 };

    await module.get(StockProjectionController).listStockSummariesByGroup(query, { roles: ['logistics-worker'] });

    expect(check).toHaveBeenCalledWith('stock_summary.cost_read', { roles: ['logistics-worker'] }, [
      'inventory.cost.read',
    ]);
    expect(listStockSummariesByGroup).toHaveBeenCalledWith(query, { includeCost });
  });

  it('exposes the supplier list with the stock read permission and returns the service result', async () => {
    const route = StockProjectionController.prototype.listStockSummarySuppliers;
    const result = { data: [{ id: 'supplier-1', name: '미곤유통' }] };
    const listStockSummarySuppliers = jest.fn().mockResolvedValue(result);
    const module = await Test.createTestingModule({
      controllers: [StockProjectionController],
      providers: [
        { provide: StockProjectionService, useValue: { listStockSummarySuppliers } },
        { provide: PermissionCheckpoints, useValue: createCheckpointsForTesting() },
      ],
    }).compile();
    const controller = module.get(StockProjectionController);

    expect(Reflect.getMetadata(PATH_METADATA, route)).toBe('/stocks/summary/suppliers');
    expect(Reflect.getMetadata(METHOD_METADATA, route)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, route)).toEqual(['inventory.stock.read']);
    await expect(controller.listStockSummarySuppliers()).resolves.toBe(result);
  });
});
