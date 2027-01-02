import { ForbiddenException } from '@nestjs/common';
import { SalesOrderExportManager } from './sales-order-export.manager';
import { SalesOrderExportReader } from './sales-order-export.reader';
import { CreateSalesOrderExportDto } from './sales-order-export.dto';
import { SalesOrderExportService } from './sales-order-export.service';
import { SalesOrderSearchAccessService } from '../services/sales-order-search-access.service';

function harness() {
  const events: string[] = [];
  const manager = {
    create: jest.fn(async () => {
      events.push('export');
      return { id: 'synthetic-job', orderCount: 0, pageSize: 500 };
    }),
  };
  const searchAccess = {
    authorize: jest.fn(async () => {
      events.push('audit');
      return 'include';
    }),
  };
  const service = new SalesOrderExportService(
    manager as unknown as SalesOrderExportManager,
    {} as SalesOrderExportReader,
    searchAccess as unknown as SalesOrderSearchAccessService,
  );

  return { service, manager, searchAccess, events };
}

describe('SalesOrderExportService personal filter boundary', () => {
  const user = { userId: 'synthetic-actor', roles: ['synthetic-role'] };
  const dto = {
    scope: 'filter',
    filter: { keyword: 'synthetic', keywordType: 'all' },
  } as CreateSalesOrderExportDto;

  it('authorizes and audits a filter before selecting export targets', async () => {
    const { service, manager, searchAccess, events } = harness();

    await service.create(dto, user.userId, user);

    expect(events).toEqual(['audit', 'export']);
    expect(searchAccess.authorize).toHaveBeenCalledWith(dto.filter, user, 'export');
    expect(manager.create).toHaveBeenCalledWith(
      { scope: 'filter', filter: dto.filter },
      user.userId,
      undefined,
      'include',
    );
  });

  it('never selects targets when authorization or required audit fails', async () => {
    const { service, manager, searchAccess } = harness();
    searchAccess.authorize.mockRejectedValueOnce(new ForbiddenException());

    await expect(service.create(dto, user.userId, user)).rejects.toBeInstanceOf(ForbiddenException);
    expect(manager.create).not.toHaveBeenCalled();
  });

  it('does not run a personal filter for selected order ids', async () => {
    const { service, manager, searchAccess } = harness();
    const selected = {
      scope: 'selected',
      salesOrderIds: ['00000000-0000-4000-8000-000000000001'],
    } as CreateSalesOrderExportDto;

    await service.create(selected, user.userId, user);

    expect(searchAccess.authorize).not.toHaveBeenCalled();
    expect(manager.create).toHaveBeenCalledWith(
      { scope: 'selected', salesOrderIds: selected.salesOrderIds, salesOrderLineIds: undefined },
      user.userId,
      undefined,
      'exclude',
    );
  });
});
