import { BadRequestException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { SalesOrderFilterDto } from '../dto/sales-order-filter.dto';
import { SalesOrderSearchAccessService } from './sales-order-search-access.service';

function harness(grants: ReadonlySet<string> | null = new Set(['order.order.read'])) {
  const events: string[] = [];
  const permissions = { permissionsFor: jest.fn(() => grants) };
  const tenant = { tenantId: () => 'tenant-one' };
  const audit = {
    logUserActionRequired: jest.fn(async () => {
      events.push('audit');
    }),
  };
  const db = {
    currentDatabaseKey: jest.fn((): string | undefined => 'tenant-one'),
    run: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
  };
  const listView = {
    list: jest.fn(async () => {
      events.push('search');
      return { data: [], total: 0 };
    }),
  };
  const service = new SalesOrderSearchAccessService(
    permissions as never,
    tenant as never,
    audit as never,
    db as never,
    listView as never,
  );
  const user = { id: 'synthetic-actor', roles: ['synthetic-role'] };

  return { service, permissions, audit, db, listView, events, user };
}

describe('SalesOrderSearchAccessService', () => {
  const phone = { keyword: 'synthetic', keywordType: 'phone' } as SalesOrderFilterDto;
  const receiver = { keyword: 'synthetic', keywordType: 'receiver' } as SalesOrderFilterDto;
  const all = { keyword: 'synthetic', keywordType: 'all' } as SalesOrderFilterDto;

  it.each([phone, receiver])('blocks explicit personal POST search without PII permission', async (query) => {
    const { service, user, audit, listView } = harness();

    await expect(service.list(query, user, 'post')).rejects.toBeInstanceOf(ForbiddenException);
    expect(audit.logUserActionRequired).not.toHaveBeenCalled();
    expect(listView.list).not.toHaveBeenCalled();
  });

  it.each([phone, receiver, all, { keyword: 'synthetic', keywordType: 'orderNo' } as SalesOrderFilterDto])(
    'rejects GET keyword search before querying',
    async (query) => {
      const { service, user, audit, listView } = harness(new Set(['order.order.read', 'customer.pii.read']));

      await expect(service.list(query, user, 'get')).rejects.toBeInstanceOf(BadRequestException);
      expect(audit.logUserActionRequired).not.toHaveBeenCalled();
      expect(listView.list).not.toHaveBeenCalled();
    },
  );

  it.each(['orderNo', 'product', 'trackingNo'] as const)(
    'rejects GET secondary %s keyword before querying',
    async (secondaryKeywordType) => {
      const { service, user, audit, listView } = harness(new Set(['order.order.read', 'customer.pii.read']));
      const query = { secondaryKeyword: 'synthetic', secondaryKeywordType } as SalesOrderFilterDto;

      await expect(service.list(query, user, 'get')).rejects.toBeInstanceOf(BadRequestException);
      expect(audit.logUserActionRequired).not.toHaveBeenCalled();
      expect(listView.list).not.toHaveBeenCalled();
    },
  );

  it('keeps the operational part of all-search for a role without PII permission', async () => {
    const { service, user, audit, listView } = harness();

    const result = await service.list(all, user, 'post');

    expect(result).toMatchObject({ keywordScope: 'order-product' });
    expect(listView.list).toHaveBeenCalledWith(all, 'exclude');
    expect(audit.logUserActionRequired).not.toHaveBeenCalled();
  });

  it('keeps a GET list without keyword available', async () => {
    const { service, user, listView } = harness();
    const query = {} as SalesOrderFilterDto;

    await expect(service.list(query, user, 'get')).resolves.toMatchObject({ total: 0 });
    expect(listView.list).toHaveBeenCalledWith(query, 'exclude');
  });

  it('commits a value-free audit before an authorized POST search, including zero results', async () => {
    const { service, user, audit, db, listView, events } = harness(new Set(['order.order.read', 'customer.pii.read']));

    const result = await service.list(phone, user, 'post');

    expect(result).not.toHaveProperty('keywordScope');
    expect(events).toEqual(['audit', 'search']);
    expect(db.run).toHaveBeenCalledTimes(1);
    expect(audit.logUserActionRequired).toHaveBeenCalledWith(
      'sales_order.personal_search',
      'sales_order',
      'sales_order.personal_search',
      { userId: user.id },
      { tenantId: 'tenant-one', kind: 'phone' },
      expect.anything(),
    );
    expect(listView.list).toHaveBeenCalledWith(phone, 'include');
  });

  it('labels authorized all-search as full matching', async () => {
    const { service, user } = harness(new Set(['order.order.read', 'customer.pii.read']));

    await expect(service.list(all, user, 'post')).resolves.toMatchObject({ keywordScope: 'full' });
  });

  it('keeps an export all-filter operational without personal permission', async () => {
    const { service, user, audit, listView } = harness(new Set(['order.order.export']));

    await expect(service.authorize(all, user, 'export')).resolves.toBe('exclude');
    expect(audit.logUserActionRequired).not.toHaveBeenCalled();
    expect(listView.list).not.toHaveBeenCalled();
  });

  it('blocks an explicit personal export filter before SQL without personal permission', async () => {
    const { service, user, audit, listView } = harness(new Set(['order.order.export']));

    await expect(service.authorize(phone, user, 'export')).rejects.toBeInstanceOf(ForbiddenException);
    expect(audit.logUserActionRequired).not.toHaveBeenCalled();
    expect(listView.list).not.toHaveBeenCalled();
  });

  it('commits a value-free audit before an authorized personal export filter', async () => {
    const { service, user, audit, events } = harness(new Set(['order.order.export', 'customer.pii.read']));

    await expect(service.authorize(receiver, user, 'export')).resolves.toBe('include');
    expect(events).toEqual(['audit']);
    expect(audit.logUserActionRequired).toHaveBeenCalledWith(
      'sales_order.personal_export_search',
      'sales_order',
      'sales_order.personal_export_search',
      { userId: user.id },
      { tenantId: 'tenant-one', kind: 'receiver' },
      expect.anything(),
    );
  });

  it('does not query when required audit fails', async () => {
    const { service, user, audit, listView } = harness(new Set(['order.order.read', 'customer.pii.read']));
    audit.logUserActionRequired.mockRejectedValueOnce(new Error('synthetic audit failure'));

    await expect(service.list(phone, user, 'post')).rejects.toThrow('synthetic audit failure');
    expect(listView.list).not.toHaveBeenCalled();
  });

  it('does not surface a database error containing a bound search term', async () => {
    const { service, user, listView } = harness(new Set(['order.order.read', 'customer.pii.read']));
    listView.list.mockRejectedValueOnce(new Error('synthetic-secret'));

    await expect(service.list(phone, user, 'post')).rejects.toThrow('Search unavailable');
  });

  it('does not audit or query another tenant database', async () => {
    const { service, user, db, audit, listView } = harness(new Set(['order.order.read', 'customer.pii.read']));
    db.currentDatabaseKey.mockReturnValue('tenant-two');

    await expect(service.list(phone, user, 'post')).rejects.toBeInstanceOf(ForbiddenException);
    expect(audit.logUserActionRequired).not.toHaveBeenCalled();
    expect(listView.list).not.toHaveBeenCalled();
  });

  it('audits and searches on a single database without a router when the tenant is known', async () => {
    const { service, user, db, audit, listView } = harness(new Set(['order.order.read', 'customer.pii.read']));
    db.currentDatabaseKey.mockReturnValue(undefined);

    await expect(service.list(phone, user, 'post')).resolves.toEqual({ data: [], total: 0 });
    expect(audit.logUserActionRequired).toHaveBeenCalledTimes(1);
    expect(listView.list).toHaveBeenCalledTimes(1);
  });

  it('fails closed when the permission snapshot is unavailable', async () => {
    const { service, user, listView } = harness(null);

    await expect(service.list(all, user, 'post')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(listView.list).not.toHaveBeenCalled();
  });
});
