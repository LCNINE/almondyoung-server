import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { ClsModule, ClsService } from 'nestjs-cls';
import {
  PII_MASKING_OPTIONS,
  PiiAccessRecorder,
  PiiMaskingInterceptor,
  PermissionCache,
  enforcedPermissionProvidersForTesting,
} from '@app/authorization';
import { DbService } from '@app/db';
import { mountEventChainContext } from '@app/events';
import { OutboundTenant, TENANT_CONTEXT_KEY, TenancyConfig, parseTenantList } from '@app/tenancy';
import { ChannelCancelRequestService } from '../../modules/sales-order/channel-cancel-request/channel-cancel-request.service';
import { SalesOrderExportController } from '../../modules/sales-order/sales-order-export/sales-order-export.controller';
import { SalesOrderExportManager } from '../../modules/sales-order/sales-order-export/sales-order-export.manager';
import { SalesOrderExportReader } from '../../modules/sales-order/sales-order-export/sales-order-export.reader';
import { SalesOrderExportService } from '../../modules/sales-order/sales-order-export/sales-order-export.service';
import { SalesOrdersController } from '../../modules/sales-order/controllers/sales-orders.controller';
import { RelatedOrdersService } from '../../modules/sales-order/related-orders/related-orders.service';
import { SalesOrderAmendmentsService } from '../../modules/sales-order/services/sales-order-amendments.service';
import { SalesOrderListViewService } from '../../modules/sales-order/services/sales-order-list-view.service';
import { SalesOrderSearchAccessService } from '../../modules/sales-order/services/sales-order-search-access.service';
import { SalesOrderShipmentOperationsService } from '../../modules/sales-order/services/sales-order-shipment-operations.service';
import { SalesOrdersService } from '../../modules/sales-order/services/sales-orders.service';
import { StoreSalesOrdersService } from '../../modules/sales-order/services/store-sales-orders.service';
import { AuditService } from '../../modules/inventory/shared/services/audit.service';
import { createGlobalValidationPipe } from './validation-pipe';
import { coreRequestTenantProviders, PUBLIC_ROUTE_TOKEN } from '../tenancy/core-request-tenant.interceptor';
import { TenantStatusCache, TenantStatusSource, type TenantStatus } from '../tenancy/tenant-status-cache';

const grants = {
  reader: ['order.order.read'],
  exporter: ['order.order.export'],
  full: ['order.order.read', 'order.order.export', 'customer.pii.read'],
};
const tenants = parseTenantList(
  JSON.stringify([
    { id: '1', slug: 'one', coreDb: 'core', publicBucket: 'one', privateBucket: 'one' },
    { id: '2', slug: 'two', coreDb: 'core_two', publicBucket: 'two-pub', privateBucket: 'two-priv' },
  ]),
);

@Injectable()
class TestAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string | undefined>;
      user?: { id: string; roles: string[]; tenant: string };
    }>();
    const role = request.headers['x-test-role'];
    const tenant = request.headers['x-test-tenant'];
    if (role && tenant) request.user = { id: 'synthetic-actor', roles: [role], tenant };
    return true;
  }
}

class TestTenantStatusSource extends TenantStatusSource {
  isConfigured(): boolean {
    return true;
  }

  fetch(): Promise<ReadonlyMap<string, TenantStatus>> {
    return Promise.resolve(
      new Map<string, TenantStatus>([
        ['1', 'active'],
        ['2', 'active'],
      ]),
    );
  }
}

describe('Core 주문·엑셀 검색 HTTP 권한 경계', () => {
  let app: NestFastifyApplication;
  let events: string[];
  let auditFail: boolean;
  let listView: { list: jest.Mock };
  let manager: { create: jest.Mock };
  let audit: { logUserActionRequired: jest.Mock };

  beforeAll(async () => {
    events = [];
    auditFail = false;
    listView = {
      list: jest.fn(async () => {
        events.push('search');
        return { data: [], total: 0, lineTotal: 0 };
      }),
    };
    manager = {
      create: jest.fn(async () => {
        events.push('export');
        return { id: '00000000-0000-4000-8000-000000000001', orderCount: 0, pageSize: 500 };
      }),
    };
    audit = {
      logUserActionRequired: jest.fn(async () => {
        if (auditFail) throw new Error('synthetic audit failure');
        events.push('audit-write');
      }),
    };
    const cache = {
      permissionsFor: (roles: readonly string[]) =>
        new Set(roles.flatMap((role) => grants[role as keyof typeof grants] ?? [])),
    };

    const moduleRef = await Test.createTestingModule({
      imports: [ClsModule.forRoot({ global: true, middleware: { mount: false } })],
      controllers: [SalesOrdersController, SalesOrderExportController],
      providers: [
        { provide: APP_GUARD, useClass: TestAuthGuard },
        ...enforcedPermissionProvidersForTesting(grants),
        { provide: TenancyConfig, useValue: new TenancyConfig(tenants, 'reject') },
        { provide: PermissionCache, useValue: cache },
        { provide: PII_MASKING_OPTIONS, useValue: { service: 'core', revealRequired: false, envelope: 'none' } },
        { provide: PiiAccessRecorder, useValue: { record: async () => undefined } },
        { provide: APP_INTERCEPTOR, useClass: PiiMaskingInterceptor },
        ...coreRequestTenantProviders(),
        {
          provide: OutboundTenant,
          inject: [ClsService],
          useFactory: (cls: ClsService) => ({ tenantId: () => cls.get<string | undefined>(TENANT_CONTEXT_KEY) }),
        },
        {
          provide: DbService,
          inject: [ClsService],
          useFactory: (cls: ClsService) => ({
            currentDatabaseKey: () => cls.get<string | undefined>(TENANT_CONTEXT_KEY),
            run: async (fn: (tx: object) => Promise<unknown>) => {
              const result = await fn({});
              events.push('audit-commit');
              return result;
            },
          }),
        },
        { provide: AuditService, useValue: audit },
        { provide: SalesOrderListViewService, useValue: listView },
        SalesOrderSearchAccessService,
        { provide: SalesOrderExportManager, useValue: manager },
        { provide: SalesOrderExportReader, useValue: {} },
        SalesOrderExportService,
        { provide: SalesOrdersService, useValue: {} },
        { provide: RelatedOrdersService, useValue: {} },
        { provide: SalesOrderAmendmentsService, useValue: {} },
        { provide: StoreSalesOrdersService, useValue: {} },
        { provide: ChannelCancelRequestService, useValue: {} },
        { provide: SalesOrderShipmentOperationsService, useValue: {} },
      ],
    })
      .overrideProvider(TenantStatusSource)
      .useClass(TestTenantStatusSource)
      .overrideProvider(PUBLIC_ROUTE_TOKEN)
      .useValue({ read: () => Promise.resolve() })
      .compile();

    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    mountEventChainContext(app);
    app.useGlobalPipes(createGlobalValidationPipe());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    await app.get(TenantStatusCache).refresh();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    events.length = 0;
    auditFail = false;
    listView.list.mockClear();
    manager.create.mockClear();
    audit.logUserActionRequired.mockClear();
  });

  function inject(method: 'GET' | 'POST', url: string, role: string, tenant = '1', payload?: object) {
    return app.inject({
      method,
      url,
      headers: { 'x-test-role': role, 'x-test-tenant': tenant },
      payload,
    });
  }

  it('GET 검색어를 유형과 관계없이 DB 전에 거절하고 검색어 없는 목록은 유지한다', async () => {
    for (const kind of ['all', 'phone', 'receiver', 'orderNo', 'product', 'trackingNo']) {
      const rejected = await inject('GET', `/sales-orders?keyword=synthetic&keywordType=${kind}`, 'full');
      expect(rejected.statusCode).toBe(400);
    }
    expect(events).toEqual([]);

    const allowed = await inject('GET', '/sales-orders?limit=1', 'reader');
    expect(allowed.statusCode).toBe(200);
    expect(listView.list).toHaveBeenCalledWith(expect.anything(), 'exclude');
  });

  it('GET 보조 검색어를 유형과 관계없이 DB 전에 거절한다', async () => {
    for (const kind of ['orderNo', 'product', 'trackingNo']) {
      const rejected = await inject(
        'GET',
        `/sales-orders?secondaryKeyword=synthetic&secondaryKeywordType=${kind}`,
        'full',
      );
      expect(rejected.statusCode).toBe(400);
    }

    expect(events).toEqual([]);
    expect(listView.list).not.toHaveBeenCalled();
  });

  it('권한 없는 개인 검색은 두 테넌트 모두 조회하지 않고 통합은 좁은 범위·0건을 반환한다', async () => {
    for (const tenant of ['1', '2']) {
      const denied = await inject('POST', '/sales-orders/search', 'reader', tenant, {
        keyword: 'synthetic',
        keywordType: 'phone',
      });
      expect(denied.statusCode).toBe(403);
      expect(events).toEqual([]);

      const all = await inject('POST', '/sales-orders/search', 'reader', tenant, {
        keyword: 'synthetic',
        keywordType: 'all',
      });
      expect(all.statusCode).toBe(200);
      expect(all.json()).toMatchObject({ total: 0, keywordScope: 'order-product' });
      expect(listView.list).toHaveBeenLastCalledWith(expect.anything(), 'exclude');
      events.length = 0;
    }
  });

  it('권한 있는 0건 검색은 값 없는 감사 커밋 뒤 실행하고 실패 시 조회하지 않는다', async () => {
    const result = await inject('POST', '/sales-orders/search', 'full', '2', {
      keyword: 'synthetic',
      keywordType: 'phone',
    });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({ total: 0 });
    expect(result.json()).not.toHaveProperty('keywordScope');
    expect(events).toEqual(['audit-write', 'audit-commit', 'search']);
    expect(audit.logUserActionRequired.mock.lastCall?.[4]).toEqual({ tenantId: '2', kind: 'phone' });

    events.length = 0;
    auditFail = true;
    const failed = await inject('POST', '/sales-orders/search', 'full', '2', {
      keyword: 'synthetic',
      keywordType: 'phone',
    });
    expect(failed.statusCode).toBe(500);
    expect(events).toEqual([]);
    expect(listView.list).toHaveBeenCalledTimes(1);
  });

  it('엑셀 전체 검색도 권한별 범위·선행 감사와 같은 테넌트를 사용한다', async () => {
    const blocked = await inject('POST', '/sales-order-exports', 'exporter', '1', {
      scope: 'filter',
      filter: { keyword: 'synthetic', keywordType: 'receiver' },
    });
    expect(blocked.statusCode).toBe(403);
    expect(manager.create).not.toHaveBeenCalled();

    const narrowed = await inject('POST', '/sales-order-exports', 'exporter', '1', {
      scope: 'filter',
      filter: { keyword: 'synthetic', keywordType: 'all' },
    });
    expect(narrowed.statusCode).toBe(201);
    expect(manager.create.mock.lastCall?.[3]).toBe('exclude');

    events.length = 0;
    const full = await inject('POST', '/sales-order-exports', 'full', '2', {
      scope: 'filter',
      filter: { keyword: 'synthetic', keywordType: 'receiver' },
    });
    expect(full.statusCode).toBe(201);
    expect(events).toEqual(['audit-write', 'audit-commit', 'export']);
    expect(audit.logUserActionRequired.mock.lastCall?.[4]).toEqual({ tenantId: '2', kind: 'receiver' });
    expect(manager.create.mock.lastCall?.[3]).toBe('include');
  });
});
