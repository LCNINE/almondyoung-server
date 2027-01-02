import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { ClsModule, ClsService } from 'nestjs-cls';
import {
  FIRST_GRANT_ROLE_PERMISSIONS,
  PII_MASKING_OPTIONS,
  PiiAccessRecord,
  PiiAccessRecorder,
  PiiMaskingInterceptor,
  PermissionCache,
  enforcedPermissionProvidersForTesting,
} from '@app/authorization';
import { mountEventChainContext } from '@app/events';
import { TENANT_CONTEXT_KEY, TenancyConfig, parseTenantList } from '@app/tenancy';
import { FulfillmentsController } from '../../modules/fulfillment/controllers/fulfillments.controller';
import { FulfillmentsService } from '../../modules/fulfillment/services/fulfillments.service';
import { ShipmentPlanningService } from '../../modules/fulfillment/services/shipment-planning.service';
import { ChannelCancelRequestService } from '../../modules/sales-order/channel-cancel-request/channel-cancel-request.service';
import { SalesOrdersController } from '../../modules/sales-order/controllers/sales-orders.controller';
import { RelatedOrdersService } from '../../modules/sales-order/related-orders/related-orders.service';
import { SalesOrderAmendmentsService } from '../../modules/sales-order/services/sales-order-amendments.service';
import { SalesOrderListViewService } from '../../modules/sales-order/services/sales-order-list-view.service';
import { SalesOrderSearchAccessService } from '../../modules/sales-order/services/sales-order-search-access.service';
import { SalesOrderShipmentOperationsService } from '../../modules/sales-order/services/sales-order-shipment-operations.service';
import { SalesOrdersService } from '../../modules/sales-order/services/sales-orders.service';
import { StoreSalesOrdersService } from '../../modules/sales-order/services/store-sales-orders.service';
import { coreRequestTenantProviders, PUBLIC_ROUTE_TOKEN } from '../tenancy/core-request-tenant.interceptor';
import { TenantStatusCache, TenantStatusSource, type TenantStatus } from '../tenancy/tenant-status-cache';

const tenants = parseTenantList(
  JSON.stringify([
    { id: '1', slug: 'one', coreDb: 'core', publicBucket: 'one', privateBucket: 'one' },
    { id: '2', slug: 'two', coreDb: 'core_two', publicBucket: 'two-pub', privateBucket: 'two-priv' },
  ]),
);

const address = () => ({
  recipientName: '테스트 수령인',
  phone: '010-1111-2222',
  customsCode: 'P000000000',
  extra: { memo: '합성 비공개 값' },
});

function order(tenant: string) {
  return { id: `so-${tenant}`, customerId: `customer-${tenant}`, shippingAddress: address() };
}

function fulfillment(tenant: string) {
  return { id: `fo-${tenant}`, shippingAddress: address() };
}

function malformedAddress() {
  return { ...address(), recipientName: ['synthetic nested name'], phone: { nested: 'synthetic nested phone' } };
}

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

@Injectable()
class TestRecorder extends PiiAccessRecorder {
  readonly records: Array<{ entry: PiiAccessRecord; tenant: string | undefined }> = [];
  fail = false;

  constructor(private readonly cls: ClsService) {
    super();
  }

  record(entry: PiiAccessRecord): Promise<void> {
    if (this.fail) return Promise.reject(new Error('synthetic recorder failure'));
    this.records.push({ entry, tenant: this.cls.get<string | undefined>(TENANT_CONTEXT_KEY) });
    return Promise.resolve();
  }
}

const permissionsFor = (roles: readonly string[]) =>
  new Set(roles.flatMap((role) => FIRST_GRANT_ROLE_PERMISSIONS[role] ?? []));

type Body = { id: string; shippingAddress: Record<string, unknown> };

describe('Core 주문·출고 배송지 PII HTTP 경계', () => {
  let app: NestFastifyApplication;
  let recorder: TestRecorder;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ClsModule.forRoot({ global: true, middleware: { mount: false } })],
      controllers: [SalesOrdersController, FulfillmentsController],
      providers: [
        { provide: APP_GUARD, useClass: TestAuthGuard },
        ...enforcedPermissionProvidersForTesting(FIRST_GRANT_ROLE_PERMISSIONS),
        { provide: TenancyConfig, useValue: new TenancyConfig(tenants, 'reject') },
        { provide: PermissionCache, useValue: { permissionsFor } },
        { provide: PII_MASKING_OPTIONS, useValue: { service: 'core', revealRequired: false, envelope: 'none' } },
        { provide: PiiAccessRecorder, useClass: TestRecorder },
        { provide: APP_INTERCEPTOR, useClass: PiiMaskingInterceptor },
        ...coreRequestTenantProviders(),
        {
          provide: SalesOrdersService,
          useValue: {
            getOne: (id: string) =>
              id === 'so-nested'
                ? { id, customerId: 'customer-1', shippingAddress: malformedAddress() }
                : order(id.slice(-1)),
          },
        },
        { provide: SalesOrderListViewService, useValue: { list: () => ({ data: [order('1')] }) } },
        { provide: RelatedOrdersService, useValue: {} },
        { provide: SalesOrderSearchAccessService, useValue: { list: () => ({ data: [order('1')] }) } },
        { provide: SalesOrderAmendmentsService, useValue: {} },
        { provide: StoreSalesOrdersService, useValue: {} },
        { provide: ChannelCancelRequestService, useValue: {} },
        { provide: SalesOrderShipmentOperationsService, useValue: {} },
        {
          provide: FulfillmentsService,
          useValue: {
            getOne: (id: string) =>
              id === 'fo-nested' ? { id, shippingAddress: malformedAddress() } : fulfillment(id.slice(-1)),
            list: () => ({ data: [fulfillment('1')] }),
          },
        },
        { provide: ShipmentPlanningService, useValue: {} },
      ],
    })
      .overrideProvider(TenantStatusSource)
      .useClass(TestTenantStatusSource)
      .overrideProvider(PUBLIC_ROUTE_TOKEN)
      .useValue({ read: () => Promise.resolve() })
      .compile();

    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    mountEventChainContext(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    await app.get(TenantStatusCache).refresh();
    recorder = app.get(PiiAccessRecorder) as TestRecorder;
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    recorder.records.length = 0;
    recorder.fail = false;
  });

  function get(url: string, role: string, tenant = '1', headers: Record<string, string> = {}) {
    return app.inject({ url, headers: { 'x-test-role': role, 'x-test-tenant': tenant, ...headers } });
  }

  it('실제 역할 사본으로 SO 상세의 원문과 미선언 키 제거·접속기록을 확인한다', async () => {
    const response = await get('/sales-orders/so-1', 'admin');
    const body = response.json() as Body;

    expect(response.statusCode).toBe(200);
    expect(response.headers['x-pii-mask-reason']).toBe('malformed-response');
    expect(response.headers['x-pii-masked']).toBe('redact');
    expect(body.shippingAddress.phone).toBe('010-1111-2222');
    expect(body.shippingAddress.customsCode).toBe('P000000000');
    expect(body.shippingAddress).not.toHaveProperty('extra');
    expect(response.headers['x-pii-redacted']).toBe('shippingAddress.*');
    expect(recorder.records).toHaveLength(1);
    expect(recorder.records[0].tenant).toBe('1');
    expect(recorder.records[0].entry.actorUserId).toBe('synthetic-actor');
    expect(recorder.records[0].entry.subjects).toContainEqual({ type: 'sales_order', id: 'so-1' });
    expect(JSON.stringify(recorder.records)).not.toContain('합성 비공개 값');
  });

  it('SO 읽기 역할에 원문 권한이 없으면 선언값을 가리고, 미선언 키는 제거한다', async () => {
    const response = await get('/sales-orders/so-1', 'intern');
    const body = response.json() as Body;

    expect(response.statusCode).toBe(200);
    expect(body.shippingAddress.phone).not.toBe('010-1111-2222');
    expect(body.shippingAddress.customsCode).toBe('[가림]');
    expect(body.shippingAddress).not.toHaveProperty('extra');
    expect(response.headers['x-pii-masked']).toContain('secret');
    expect(response.headers['x-pii-mask-reason']).toBe('malformed-response');
    expect(recorder.records).toHaveLength(0);
  });

  it('FO 수취인 역할은 원문을 받되 미선언 키를 받지 않고, SO 조회 권한은 얻지 않는다', async () => {
    const response = await get('/fulfillments/fo-2', 'logistics_worker', '2');
    const body = response.json() as Body;

    expect(response.statusCode).toBe(200);
    expect(response.headers['x-pii-mask-reason']).toBe('malformed-response');
    expect(response.headers['x-pii-masked']).toBe('redact');
    expect(body.shippingAddress.phone).toBe('010-1111-2222');
    expect(body.shippingAddress).not.toHaveProperty('extra');
    expect(recorder.records[0].tenant).toBe('2');
    expect(recorder.records[0].entry.subjects).toContainEqual({ type: 'fulfillment_order', id: 'fo-2' });
    expect((await get('/sales-orders/so-2', 'logistics_worker', '2')).statusCode).toBe(403);
  });

  it('FO 읽기만 가능한 역할은 값을 가리고, SO/FO 목록도 닫힌 배송지 계약을 지킨다', async () => {
    const detail = await get('/fulfillments/fo-1', 'intern');
    expect(detail.statusCode).toBe(200);
    expect((detail.json() as Body).shippingAddress.customsCode).toBe('[가림]');

    const soList = await get('/sales-orders', 'admin');
    const foList = await get('/fulfillments', 'admin');
    expect(soList.statusCode).toBe(200);
    expect(foList.statusCode).toBe(200);
    expect((soList.json() as { data: Body[] }).data[0].shippingAddress).not.toHaveProperty('extra');
    expect((foList.json() as { data: Body[] }).data[0].shippingAddress).not.toHaveProperty('extra');
    expect(soList.headers['x-pii-redacted']).toBe('data[].shippingAddress.*');
    expect(foList.headers['x-pii-redacted']).toBe('data[].shippingAddress.*');
  });

  it('원문 권한에서도 선언된 leaf의 객체·배열은 SO/FO 응답과 접속기록에 내보내지 않는다', async () => {
    for (const [url, role] of [
      ['/sales-orders/so-nested', 'admin'],
      ['/fulfillments/fo-nested', 'logistics_worker'],
    ] as const) {
      const response = await get(url, role);
      const body = response.json() as Body;

      expect(response.statusCode).toBe(200);
      expect(body.shippingAddress.recipientName).toBeNull();
      expect(body.shippingAddress.phone).toBeNull();
      expect(body.shippingAddress.customsCode).toBe('P000000000');
      expect(response.headers['x-pii-redacted']).toContain('shippingAddress.recipientName');
      expect(response.headers['x-pii-redacted']).toContain('shippingAddress.phone');
    }

    expect(recorder.records).toHaveLength(2);
    expect(JSON.stringify(recorder.records)).not.toContain('synthetic nested');
  });

  it('기록 실패 시 SO 원문을 보내지 않고, 테넌트 헤더 충돌도 거절한다', async () => {
    recorder.fail = true;
    const response = await get('/sales-orders/so-1', 'admin');

    expect(response.statusCode).toBe(200);
    expect((response.json() as Body).shippingAddress.phone).not.toBe('010-1111-2222');
    expect((response.json() as Body).shippingAddress.customsCode).toBe('[가림]');
    expect(response.headers['x-pii-mask-reason']).toBe('record-failed');
    expect(recorder.records).toHaveLength(0);

    const mismatch = await get('/sales-orders/so-1', 'admin', '1', { 'x-tenant-id': '2' });
    expect(mismatch.statusCode).toBe(403);
    expect(recorder.records).toHaveLength(0);
  });
});
