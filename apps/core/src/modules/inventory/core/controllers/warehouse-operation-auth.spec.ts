import { InboundReceiptStateReader } from '../../inbound/services/inbound-receipt-state.reader';
import { Server } from 'http';
import { Request } from 'express';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { enforcedPermissionProvidersForTesting, FIRST_GRANT_ROLE_PERMISSIONS } from '@app/authorization';
import * as request from 'supertest';
import { LocationOutboundController } from '../../../fulfillment/controllers/location-outbound.controller';
import { LocationOutboundService } from '../../../fulfillment/services/location-outbound.service';
import { OutboundScanRejectionManager } from '../../../fulfillment/scan-rejections/outbound-scan-rejection.manager';
import { WarehouseWorkContextController } from './warehouse-work-context.controller';
import { InventoryController } from './inventory.controller';
import { LocationController } from './location.controller';
import { LocationService } from '../services/location.service';
import { InventoryCommandService } from '../services/inventory-command.service';
import { StockEventService } from '../services/stock-event.service';
import { InventoryIdempotencyService } from '../services/inventory-idempotency.service';
import { GlobalExceptionFilter } from '@app/shared/filters/http-exception.filter';
import { InboundController } from '../../inbound/controllers/inbound.controllers';
import { InboundService } from '../../inbound/services/inbound.service';
import { InboundPutawayReader } from '../../inbound/services/inbound-putaway.reader';
import { MovementController } from '../../movement/controllers/movement.controller';
import { MovementService } from '../../movement/services/movement.service';
import { StocktakingController } from '../../stocktaking/controllers/stocktaking.controller';
import { StocktakingService } from '../../stocktaking/services/stocktaking.service';

// Real Nest routes/PermissionGuard/DTO pipeline; replace only the permission source and mutation services.
describe('warehouse v2 HTTP authorization and DTO contract', () => {
  let app: INestApplication;
  const mutation = jest.fn<Promise<unknown>, unknown[]>().mockResolvedValue({ lineId: 'line' });
  const changeUsualShelf = jest.fn().mockResolvedValue({ changed: true, movedQuantity: 0, toCode: 'Z-02-11' });
  const getShelfHistory = jest.fn().mockResolvedValue({ items: [], nextCursor: null });
  const createShelf = jest.fn().mockResolvedValue({ id: 'shelf', code: 'Z-02-11' });
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [
        WarehouseWorkContextController,
        LocationOutboundController,
        InventoryController,
        LocationController,
        InboundController,
        MovementController,
        StocktakingController,
      ],
      providers: [
        // 라이브 enforce 와 같은 인가 — 권한 라우트는 새 판정이 정한다.
        ...enforcedPermissionProvidersForTesting({
          ...FIRST_GRANT_ROLE_PERMISSIONS,
          worker: ['inventory.stock.read', 'inventory.stock.operate'],
          station_worker: [
            'inventory.stock.read',
            'inventory.stock.operate',
            'fulfillment.dispatch.station_force',
            'fulfillment.shipment.short_pick',
          ],
          manager: [
            'inventory.stock.read',
            'inventory.stock.operate',
            'inventory.stock.adjust',
            'inventory.master.read',
            'inventory.master.write',
            'fulfillment.dispatch.force',
          ],
          custom_force: ['inventory.stock.read', 'inventory.stock.operate', 'fulfillment.dispatch.force'],
          stock_read_only: ['inventory.stock.read'],
          stock_operate_only: ['inventory.stock.operate'],
          outbound_only: ['fulfillment.shipment.read', 'fulfillment.warehouse.operate'],
          no_warehouse: ['catalog.product.read'],
          mapped_master: FIRST_GRANT_ROLE_PERMISSIONS.master,
        }),
        { provide: LocationService, useValue: { createShelf } },
        { provide: MovementService, useValue: { changeUsualShelf, getShelfHistory } },
        { provide: LocationOutboundService, useValue: { force: mutation } },
        { provide: OutboundScanRejectionManager, useValue: { record: jest.fn().mockResolvedValue(false) } },
        { provide: InventoryIdempotencyService, useValue: { withIdempotency: mutation } },
        ...[
          InventoryCommandService,
          StockEventService,
          InboundService,
          InboundPutawayReader,
          InboundReceiptStateReader,
          StocktakingService,
        ].map((provide) => ({ provide, useValue: {} })),
      ],
    }).compile();
    app = module.createNestApplication();
    app.use((req: Request & { user?: { userId: string; roles: string[] } }, _res: unknown, next: () => void) => {
      const role = req.headers['x-test-role'];
      if (typeof role === 'string') req.user = { userId: '00000000-0000-4000-8000-000000000001', roles: [role] };
      next();
    });
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => {
    mutation.mockClear();
    changeUsualShelf.mockClear();
    getShelfHistory.mockClear();
  });

  it('exposes authenticated identity to an operator', async () => {
    const response = await request(app.getHttpServer() as Server)
      .get('/inventory/work-context')
      .set('x-test-role', 'worker')
      .expect(200);
    expect(response.body).toEqual({
      actorId: '00000000-0000-4000-8000-000000000001',
      operationContractVersion: 2,
      capabilities: { stocktakingAddCountItem: true, locationOutbound: true, inboundWorkflowConsistency: true },
      permissions: {
        stockAdjust: false,
        forceDispatch: false,
        stationForceDispatch: false,
        shortPick: false,
        inboundShipmentOperate: true,
        createShelf: false,
      },
    });
  });
  it.each([
    [
      'worker',
      {
        stockAdjust: false,
        forceDispatch: false,
        stationForceDispatch: false,
        shortPick: false,
        inboundShipmentOperate: true,
        createShelf: false,
      },
    ],
    [
      'station_worker',
      {
        stockAdjust: false,
        forceDispatch: false,
        stationForceDispatch: true,
        shortPick: true,
        inboundShipmentOperate: true,
        createShelf: false,
      },
    ],
    [
      'manager',
      {
        stockAdjust: true,
        forceDispatch: true,
        stationForceDispatch: true,
        shortPick: false,
        inboundShipmentOperate: true,
        createShelf: true,
      },
    ],
    [
      'custom_force',
      {
        stockAdjust: false,
        forceDispatch: true,
        stationForceDispatch: true,
        shortPick: false,
        inboundShipmentOperate: true,
        createShelf: false,
      },
    ],
    [
      'master',
      {
        stockAdjust: true,
        forceDispatch: true,
        stationForceDispatch: true,
        shortPick: true,
        inboundShipmentOperate: true,
        createShelf: true,
      },
    ],
    [
      'mapped_master',
      {
        stockAdjust: true,
        forceDispatch: true,
        stationForceDispatch: true,
        shortPick: true,
        inboundShipmentOperate: true,
        createShelf: true,
      },
    ],
  ])('matches the actual force guard for %s', async (role, permissions) => {
    const context = await request(app.getHttpServer() as Server)
      .get('/inventory/work-context')
      .set('x-test-role', role)
      .expect(200);
    expect(context.body).toHaveProperty('permissions', permissions);
    await request(app.getHttpServer() as Server)
      .post('/shipments/00000000-0000-4000-8000-000000000002/location-outbound-forces')
      .set('x-test-role', role)
      .set('Idempotency-Key', 'check-force')
      .send({ warehouseId: '00000000-0000-4000-8000-000000000003', reason: 'checked', items: [] })
      .expect(permissions.forceDispatch ? 201 : 403);
  });
  it('decides preview and force by permission', async () => {
    const context = await request(app.getHttpServer() as Server)
      .get('/inventory/work-context')
      .set('x-test-role', 'manager')
      .expect(200);
    expect(context.body).toHaveProperty('permissions', {
      stockAdjust: true,
      forceDispatch: true,
      stationForceDispatch: true,
      shortPick: false,
      inboundShipmentOperate: true,
      createShelf: true,
    });
    await request(app.getHttpServer() as Server)
      .post('/shipments/00000000-0000-4000-8000-000000000002/location-outbound-forces')
      .set('x-test-role', 'manager')
      .send({})
      .expect(400);
    expect(mutation).not.toHaveBeenCalled();
    await request(app.getHttpServer() as Server)
      .post('/shipments/00000000-0000-4000-8000-000000000002/location-outbound-forces')
      .set('x-test-role', 'manager')
      .set('Idempotency-Key', 'lookup-down-force')
      .send({ warehouseId: '00000000-0000-4000-8000-000000000003', reason: 'checked', items: [] })
      .expect(201);
    expect(mutation).toHaveBeenCalledTimes(1);
  });
  it('opens work context to an outbound-only worker and refuses an account with no warehouse work', async () => {
    await request(app.getHttpServer() as Server)
      .get('/inventory/work-context')
      .set('x-test-role', 'outbound_only')
      .expect(200);
    await request(app.getHttpServer() as Server)
      .get('/inventory/work-context')
      .set('x-test-role', 'no_warehouse')
      .expect(403);
  });
  it('fails closed for anonymous work context and ordinary worker diagnostics', async () => {
    await request(app.getHttpServer() as Server)
      .get('/inventory/work-context')
      .expect(401);
    await request(app.getHttpServer() as Server)
      .get('/inventory/diagnostics-access')
      .set('x-test-role', 'worker')
      .expect(403);
    await request(app.getHttpServer() as Server)
      .get('/inventory/diagnostics-access')
      .set('x-test-role', 'manager')
      .expect(204);
  });
  it.each([
    '/inventory/stocks/adjust',
    '/inbound/simple',
    '/inbound/putaway/batch',
    '/inbound/putaway/undo',
    '/movement/move',
    '/movement/usual-shelf',
    '/stocktaking/scan-product',
    '/stocktaking/scan-location',
    '/stocktaking/count-items',
  ])('denies an anonymous %s before payload validation/replay', async (path) => {
    await request(app.getHttpServer() as Server)
      .post(path)
      .send({ contractVersion: 2 })
      .expect(401);
    expect(mutation).not.toHaveBeenCalled();
    expect(changeUsualShelf).not.toHaveBeenCalled();
  });
  it('denies a worker without the adjust permission before payload validation/replay', async () => {
    await request(app.getHttpServer() as Server)
      .post('/inventory/stocks/adjust')
      .set('x-test-role', 'worker')
      .send({ contractVersion: 2 })
      .expect(403);
    expect(mutation).not.toHaveBeenCalled();
  });
  it('lets only a master-write role create a shelf', async () => {
    const path = '/locations/warehouses/00000000-0000-4000-8000-000000000003/shelves';
    await request(app.getHttpServer() as Server)
      .post(path)
      .set('x-test-role', 'worker')
      .send({ code: 'Z-02-11' })
      .expect(403);
    await request(app.getHttpServer() as Server)
      .post(path)
      .set('x-test-role', 'manager')
      .send({})
      .expect(400);
    expect(createShelf).not.toHaveBeenCalled();

    const response = await request(app.getHttpServer() as Server)
      .post(path)
      .set('x-test-role', 'manager')
      .send({ code: 'Z-02-11' })
      .expect(201);
    expect(response.body).toEqual({ id: 'shelf', code: 'Z-02-11' });
    expect(createShelf).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000003', { code: 'Z-02-11' });
  });
  const usualShelf = {
    skuId: '00000000-0000-4000-8000-000000000002',
    warehouseId: '00000000-0000-4000-8000-000000000003',
    toLocationId: '00000000-0000-4000-8000-000000000004',
    moves: [],
    contractVersion: 2,
    idempotencyKey: 'usual-shelf',
  };
  it('changes the usual shelf as the authenticated operator, never as the body actor', async () => {
    await request(app.getHttpServer() as Server)
      .post('/movement/usual-shelf')
      .set('x-test-role', 'outbound_only')
      .send(usualShelf)
      .expect(403);
    await request(app.getHttpServer() as Server)
      .post('/movement/usual-shelf')
      .set('x-test-role', 'worker')
      .send({ ...usualShelf, contractVersion: 1 })
      .expect(400);
    await request(app.getHttpServer() as Server)
      .post('/movement/usual-shelf')
      .set('x-test-role', 'worker')
      .set('Idempotency-Key', 'another-operation')
      .send(usualShelf)
      .expect(409);
    expect(changeUsualShelf).not.toHaveBeenCalled();

    const response = await request(app.getHttpServer() as Server)
      .post('/movement/usual-shelf')
      .set('x-test-role', 'worker')
      .send({ ...usualShelf, actorId: '00000000-0000-4000-8000-000000000009' })
      .expect(201);
    expect(response.body).toEqual({ changed: true, movedQuantity: 0, toCode: 'Z-02-11' });
    expect(changeUsualShelf).toHaveBeenCalledWith(usualShelf, '00000000-0000-4000-8000-000000000001');
  });
  it('separates changing the usual shelf from reading its history', async () => {
    const path = `/movement/shelf-history?skuId=${usualShelf.skuId}&warehouseId=${usualShelf.warehouseId}`;
    const change = (role: string) =>
      request(app.getHttpServer() as Server)
        .post('/movement/usual-shelf')
        .set('x-test-role', role)
        .send(usualShelf);
    const read = (role: string) =>
      request(app.getHttpServer() as Server)
        .get(path)
        .set('x-test-role', role);

    await change('stock_read_only').expect(403);
    await read('stock_operate_only').expect(403);
    expect(changeUsualShelf).not.toHaveBeenCalled();
    expect(getShelfHistory).not.toHaveBeenCalled();

    await change('stock_operate_only').expect(201);
    await read('stock_read_only').expect(200);
    expect(changeUsualShelf).toHaveBeenCalledTimes(1);
    expect(getShelfHistory).toHaveBeenCalledTimes(1);
  });
  it('accepts a warehouse id from before versioned uuids and refuses a nested moves array', async () => {
    const send = (extra: object) =>
      request(app.getHttpServer() as Server)
        .post('/movement/usual-shelf')
        .set('x-test-role', 'worker')
        .send({ ...usualShelf, ...extra });
    const warehouseId = '00000000-0000-0000-0000-000000000001';

    await send({ moves: [[]] }).expect(400);
    expect(changeUsualShelf).not.toHaveBeenCalled();

    await send({ warehouseId }).expect(201);
    expect(changeUsualShelf).toHaveBeenCalledWith({ ...usualShelf, warehouseId }, expect.any(String));
  });
  it('opens shelf history to stock readers and rejects an unknown kind', async () => {
    const path = `/movement/shelf-history?skuId=${usualShelf.skuId}&warehouseId=${usualShelf.warehouseId}`;
    await request(app.getHttpServer() as Server)
      .get(path)
      .expect(401);
    await request(app.getHttpServer() as Server)
      .get(path)
      .set('x-test-role', 'outbound_only')
      .expect(403);
    await request(app.getHttpServer() as Server)
      .get(`${path}&kind=putaway`)
      .set('x-test-role', 'worker')
      .expect(400);
    expect(getShelfHistory).not.toHaveBeenCalled();

    const response = await request(app.getHttpServer() as Server)
      .get(`${path}&kind=move`)
      .set('x-test-role', 'worker')
      .expect(200);
    expect(response.body).toEqual({ items: [], nextCursor: null });
    expect(getShelfHistory).toHaveBeenCalledWith(expect.objectContaining({ skuId: usualShelf.skuId, kind: 'move' }));
  });
  it('denies anonymous current receipt state before lookup', async () => {
    await request(app.getHttpServer() as Server)
      .get('/inbound/lines/00000000-0000-4000-8000-000000000002/state?warehouseId=00000000-0000-4000-8000-000000000003')
      .expect(401);
  });
  const dto = {
    contractVersion: 2,
    idempotencyKey: 'operation',
    skuId: '00000000-0000-4000-8000-000000000002',
    warehouseId: '00000000-0000-4000-8000-000000000003',
    delta: 1,
    reason: 'found',
  };
  it('rejects mismatched header/body key without a mutation and exposes a stable code', async () => {
    const res = await request(app.getHttpServer() as Server)
      .post('/inventory/stocks/adjust')
      .set('x-test-role', 'manager')
      .set('Idempotency-Key', 'another-operation')
      .send(dto)
      .expect(409);
    expect(res.body).toMatchObject({ code: 'OPERATION_PAYLOAD_MISMATCH', error: 'OPERATION_PAYLOAD_MISMATCH' });
    expect(res.body).not.toHaveProperty('message', expect.stringContaining('operation'));
    expect(mutation).not.toHaveBeenCalled();
  });
  it('rejects unknown contract versions with an update instruction', async () => {
    const res = await request(app.getHttpServer() as Server)
      .post('/inventory/stocks/adjust')
      .set('x-test-role', 'manager')
      .send({ ...dto, contractVersion: 3 })
      .expect(426);
    expect(res.body).toMatchObject({ code: 'CLIENT_UPDATE_REQUIRED' });
    expect(mutation).not.toHaveBeenCalled();
  });
  it('v2 manual counts require the reviewed line revision before executing', async () => {
    await request(app.getHttpServer() as Server)
      .put('/stocktaking/lines/00000000-0000-4000-8000-000000000001/count')
      .set('x-test-role', 'worker')
      .send({ contractVersion: 2, idempotencyKey: 'count-operation', countedQuantity: 0 })
      .expect(400);
    expect(mutation).not.toHaveBeenCalled();
  });
  const addCountItem = {
    sessionId: '00000000-0000-4000-8000-000000000002',
    locationId: '00000000-0000-4000-8000-000000000003',
    skuId: '00000000-0000-4000-8000-000000000004',
    countedQuantity: 0,
    contractVersion: 2,
    idempotencyKey: 'add-count-item',
  };
  it('authorizes an operator and executes SKU-based count creation with actor-bound v2 idempotency', async () => {
    await request(app.getHttpServer() as Server)
      .post('/stocktaking/count-items')
      .set('x-test-role', 'worker')
      .send(addCountItem)
      .expect(200);
    expect(mutation).toHaveBeenCalledWith(
      'stocktaking.add-count-item.v2',
      'add-count-item',
      {
        actorId: '00000000-0000-4000-8000-000000000001',
        countedQuantity: 0,
        locationId: '00000000-0000-4000-8000-000000000003',
        sessionId: '00000000-0000-4000-8000-000000000002',
        skuId: '00000000-0000-4000-8000-000000000004',
      },
      expect.any(Function),
    );
  });
  it.each([
    ['negative total', { countedQuantity: -1 }],
    ['fractional total', { countedQuantity: 1.5 }],
    ['unsafe integer total', { countedQuantity: Number.MAX_SAFE_INTEGER + 1 }],
    ['malformed SKU id', { skuId: 'not-a-uuid' }],
    ['legacy contract', { contractVersion: 1 }],
  ])('rejects %s before executing SKU-based count creation', async (_label, override) => {
    await request(app.getHttpServer() as Server)
      .post('/stocktaking/count-items')
      .set('x-test-role', 'worker')
      .send({ ...addCountItem, ...override })
      .expect(400);
    expect(mutation).not.toHaveBeenCalled();
  });
  it('v2 completion requires a preview token before executing', async () => {
    await request(app.getHttpServer() as Server)
      .post('/stocktaking/sessions/00000000-0000-4000-8000-000000000001/complete')
      .set('x-test-role', 'manager')
      .send({ contractVersion: 2, idempotencyKey: 'complete-operation' })
      .expect(400);
    expect(mutation).not.toHaveBeenCalled();
  });
  it('the rollout gate blocks legacy mutations with an update instruction before replay', async () => {
    const previous = process.env.WAREHOUSE_REQUIRE_OPERATION_V2;
    process.env.WAREHOUSE_REQUIRE_OPERATION_V2 = 'true';
    try {
      const res = await request(app.getHttpServer() as Server)
        .post('/inventory/stocks/adjust')
        .set('x-test-role', 'manager')
        .send({ ...dto, contractVersion: undefined })
        .expect(426);
      expect(res.body).toMatchObject({ code: 'CLIENT_UPDATE_REQUIRED' });
      expect(mutation).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.WAREHOUSE_REQUIRE_OPERATION_V2;
      else process.env.WAREHOUSE_REQUIRE_OPERATION_V2 = previous;
    }
  });
});
