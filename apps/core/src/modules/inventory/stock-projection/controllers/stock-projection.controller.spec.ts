import { BadRequestException, INestApplication } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { PermissionCheckpoints, REQUIRED_PERMISSIONS_KEY } from '@app/authorization';
import { createCheckpointsForTesting } from '@app/authorization/testing/checkpoints';
import { createGlobalValidationPipe } from '../../../../platform/http/validation-pipe';
import { StockProjectionService } from '../services/stock-projection.service';
import { StockProjectionController } from './stock-projection.controller';

const skuA = '22222222-2222-2222-2222-222222222222';
const skuB = '33333333-3333-3333-3333-333333333333';

describe('StockProjectionController inbound-pipeline input validation', () => {
  function makeController(getInboundPipeline = jest.fn().mockResolvedValue({ items: [] })) {
    return {
      controller: new StockProjectionController({ getInboundPipeline } as never, createCheckpointsForTesting()),
      getInboundPipeline,
    };
  }

  // 형식 검증이 없으면 잘못된 UUID 가 Postgres 22P02 로 터져 400 이어야 할 입력 오류가 500 이 된다.
  it('warehouseId 에 ParseUUIDPipe 가 걸려 있다', () => {
    const routeArgs = Reflect.getMetadata(
      ROUTE_ARGS_METADATA,
      StockProjectionController,
      'getInboundPipeline',
    ) as Record<string, { pipes?: unknown[] }>;
    const pipes = Object.values(routeArgs).flatMap((value) => value.pipes ?? []);
    expect(
      pipes.some((pipe) => (pipe as { constructor?: { name?: string } })?.constructor?.name === 'ParseUUIDPipe'),
    ).toBe(true);
  });

  it('skuIds 에 UUID 가 아닌 값이 섞이면 400 을 던진다', async () => {
    const { controller, getInboundPipeline } = makeController();

    await expect(
      controller.getInboundPipeline('11111111-1111-1111-1111-111111111111', `${skuA},not-a-uuid`),
    ).rejects.toThrow(BadRequestException);
    expect(getInboundPipeline).not.toHaveBeenCalled();
  });

  // 기본 창고 id 는 RFC-4122 version/variant 니블이 없다. class-validator 의 isUUID 는
  // 이것을 거부하므로, 그 판정을 쓰면 실제 운영 창고 조회가 통째로 400 이 된다.
  it('기본 창고 id 처럼 version 니블이 없는 UUID 도 통과시킨다', async () => {
    const { controller, getInboundPipeline } = makeController();

    await controller.getInboundPipeline('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000009');

    expect(getInboundPipeline).toHaveBeenCalledWith({
      skuIds: ['00000000-0000-0000-0000-000000000009'],
      toWarehouseId: '00000000-0000-0000-0000-000000000001',
    });
  });

  it('skuIds 가 비면 400 을 던진다', async () => {
    const { controller } = makeController();

    await expect(controller.getInboundPipeline('11111111-1111-1111-1111-111111111111', '')).rejects.toThrow(
      'skuIds is required',
    );
  });

  it('정상 입력은 쉼표 구분을 분해해 서비스로 넘긴다', async () => {
    const { controller, getInboundPipeline } = makeController();

    await controller.getInboundPipeline('11111111-1111-1111-1111-111111111111', `${skuA}, ${skuB}`);

    expect(getInboundPipeline).toHaveBeenCalledWith({
      skuIds: [skuA, skuB],
      toWarehouseId: '11111111-1111-1111-1111-111111111111',
    });
  });
});

describe('StockProjectionController expected-arrivals include', () => {
  const warehouseId = '11111111-1111-1111-1111-111111111111';
  function make() {
    const listExpectedArrivals = jest.fn().mockResolvedValue({ arrivals: [] });
    return {
      controller: new StockProjectionController({ listExpectedArrivals } as never, createCheckpointsForTesting()),
      listExpectedArrivals,
    };
  }

  it('unknown include value is ignored (no 400)', async () => {
    const { controller, listExpectedArrivals } = make();
    await controller.listExpectedArrivals(warehouseId, 'nope');
    await controller.listExpectedArrivals(warehouseId, 'inbound_shipment,nope');
    expect(listExpectedArrivals).toHaveBeenNthCalledWith(1, warehouseId, { includeShipments: false });
    expect(listExpectedArrivals).toHaveBeenNthCalledWith(2, warehouseId, { includeShipments: true });
  });

  it('repeated include param works', async () => {
    const { controller, listExpectedArrivals } = make();
    await controller.listExpectedArrivals(warehouseId, ['other', 'inbound_shipment']);
    expect(listExpectedArrivals).toHaveBeenCalledWith(warehouseId, { includeShipments: true });
  });

  it('include is opt-in', async () => {
    const { controller, listExpectedArrivals } = make();
    await controller.listExpectedArrivals(warehouseId);
    await controller.listExpectedArrivals(warehouseId, 'inbound_shipment');
    expect(listExpectedArrivals).toHaveBeenNthCalledWith(1, warehouseId, { includeShipments: false });
    expect(listExpectedArrivals).toHaveBeenNthCalledWith(2, warehouseId, { includeShipments: true });
  });
});

describe.each(['listWarehouseEvents', 'listStockEventEdits'] as const)('StockProjectionController.%s', (method) => {
  it('재고 조회 권한으로 연다', () => {
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, StockProjectionController.prototype[method])).toEqual([
      'inventory.stock.read',
    ]);
  });

  it.each([true, false])('원가 권한 판정(%s)을 서비스에 넘긴다', async (includeCost) => {
    const list = jest.fn().mockResolvedValue({ data: [], total: 0 });
    const check = jest.fn().mockReturnValue(includeCost);
    const controller = new StockProjectionController({ [method]: list } as never, { check } as never);
    const query = { kind: 'edit' as const, searchBy: 'all' as const, page: 1, limit: 20 };

    await controller[method](query, { roles: ['logistics-worker'] });

    expect(check).toHaveBeenCalledWith('stock_events.cost_read', { roles: ['logistics-worker'] }, [
      'inventory.cost.read',
    ]);
    expect(list).toHaveBeenCalledWith(query, { includeCost });
  });
});

describe('StockProjectionController.cancelStockEvent', () => {
  it.each([
    [{ userId: 'user' }, 'user'],
    [undefined, undefined],
  ])('취소한 사람을 함께 넘긴다: %j', async (user, actorId) => {
    const cancelEvent = jest.fn();
    const controller = new StockProjectionController({ cancelEvent } as never, createCheckpointsForTesting());

    await controller.cancelStockEvent('event', { reason: '사유' }, user);

    expect(cancelEvent).toHaveBeenCalledWith('event', { reason: '사유' }, actorId);
  });
});

describe('DELETE /inventory/stocks/events/:eventId/cancel 의 형식', () => {
  const cancelEvent = jest.fn();
  let app: INestApplication;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [StockProjectionController],
      providers: [
        { provide: StockProjectionService, useValue: { cancelEvent } },
        { provide: PermissionCheckpoints, useValue: createCheckpointsForTesting() },
      ],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(createGlobalValidationPipe());
    await app.init();
  });

  afterAll(() => app.close());
  beforeEach(() => cancelEvent.mockReset());

  const cancel = (eventId: string, body?: object) =>
    request(app.getHttpServer())
      .delete(`/inventory/stocks/events/${encodeURIComponent(eventId)}/cancel`)
      .send(body);

  it.each(['not-a-uuid', skuA.replace(/-/g, ''), `{${skuA}}`])('%s 는 400 이고 취소하지 않는다', async (eventId) => {
    await cancel(eventId).expect(400);

    expect(cancelEvent).not.toHaveBeenCalled();
  });

  it('하이픈이 있는 UUID 는 통과한다', async () => {
    await cancel(skuA).expect(204);

    expect(cancelEvent).toHaveBeenCalledWith(skuA, {}, undefined);
  });

  it.each([{ reason: '사유' }, { lastEditId: null }, { lastEditId: skuB, reason: '사유' }])(
    '본문 %j 를 그대로 넘겨 생략과 null 을 구분한다',
    async (body) => {
      await cancel(skuA, body).expect(204);

      const [eventId, dto] = (cancelEvent.mock.calls as unknown[][])[0];
      expect(eventId).toBe(skuA);
      expect(JSON.parse(JSON.stringify(dto))).toEqual(body);
    },
  );

  it.each([{ lastEditId: 'edit' }, { lastEditId: 1 }, { lastEditId: '' }, { reason: 1 }, { reason: '가'.repeat(256) }])(
    '본문 %j 는 400 이고 취소하지 않는다',
    async (body) => {
      await cancel(skuA, body).expect(400);

      expect(cancelEvent).not.toHaveBeenCalled();
    },
  );
});
