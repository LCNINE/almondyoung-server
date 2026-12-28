import { InboundReceiptStateReader } from '../services/inbound-receipt-state.reader';
import { randomUUID } from 'crypto';
import { BadRequestException, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { createGlobalValidationPipe } from '../../../../platform/http/validation-pipe';
import { InboundController } from './inbound.controllers';
import { InboundService } from '../services/inbound.service';
import { InboundPutawayReader } from '../services/inbound-putaway.reader';
import { CancelInboundDto, ReturnInboundDto } from '../dto/simple-inbound.dto';
import type { InboundReceiptHistoryResponseDto } from '../dto/inbound-response.dto';

/**
 * GET /inbound/putaway/pending 의 days 파싱 경계 검증.
 *
 * `Number('1e21')` 은 `Number.isInteger` 를 통과하는데, 그 값으로 만든 Date 는
 * Invalid Date 가 되고 응답 직렬화(`toISOString`)에서 RangeError → 500 이 났다.
 * 그렇다고 `parseInt` 로 바꾸면 '1e21' → 1, '12abc' → 12 처럼 숫자 아닌 접미사를
 * 조용히 잘라먹고 통과시킨다 — 옛 `Number()` 는 이런 입력에 NaN → 400 이었으니
 * 오히려 계약이 느슨해진 것이다. `/^\d+$/` 로 순수 숫자 문자열만 허용한 뒤
 * parseInt 하면 둘 다 정직하게 400 이 되고, 상한(365)은 별도로 필요하다
 * (parseInt('99999') 같은 큰 정수는 자릿수 검사를 통과하니까).
 */
describe('InboundController.listPutawayPending — days 파싱', () => {
  function makeController() {
    const listPending = jest.fn().mockResolvedValue({ total: 0, truncated: false, items: [] });
    const putawayReader = { listPending } as unknown as InboundPutawayReader;
    const controller = new InboundController({} as unknown as InboundService, putawayReader, {} as never);
    return { controller, listPending };
  }

  it.each(['bad', '', ['00000000-0000-4000-8000-000000000001']])(
    'rejects malformed warehouseId (case %#)',
    async (warehouseId) => {
      const { controller } = makeController();
      await expect(controller.listPutawayPending(warehouseId as string, undefined)).rejects.toThrow(
        BadRequestException,
      );
    },
  );

  it('rejects repeated days query parameters', async () => {
    const { controller } = makeController();
    await expect(
      controller.listPutawayPending('00000000-0000-4000-8000-000000000001', ['1'] as unknown as string),
    ).rejects.toThrow(BadRequestException);
  });

  it.each([
    '',
    'not-a-uuid',
    `${randomUUID()},`,
    `${randomUUID()},bad`,
    Array.from({ length: 101 }, () => randomUUID()).join(','),
  ])('rejects malformed or unbounded skuIds (case %#)', async (skuIds) => {
    const { controller } = makeController();
    await expect(
      controller.listPutawayPending('00000000-0000-4000-8000-000000000001', undefined, skuIds),
    ).rejects.toThrow(BadRequestException);
  });

  it('normalizes and deduplicates multiple barcode SKU matches', async () => {
    const { controller, listPending } = makeController();
    const first = randomUUID();
    const second = randomUUID();
    await controller.listPutawayPending(
      '00000000-0000-4000-8000-000000000001',
      undefined,
      `${first.toUpperCase()},${second},${first}`,
      'opaque-cursor',
    );
    expect(listPending).toHaveBeenCalledWith({
      warehouseId: '00000000-0000-4000-8000-000000000001',
      days: undefined,
      skuIds: [first, second],
      cursor: 'opaque-cursor',
      originLocationId: undefined,
    });
  });

  it('warehouseId 가 없으면 400', async () => {
    const { controller } = makeController();
    await expect(controller.listPutawayPending(undefined, undefined)).rejects.toThrow(BadRequestException);
  });

  it("'1e21' 처럼 지수표기 문자열은 400 이다(parseInt 로 조용히 1 을 받지 않는다)", async () => {
    const { controller } = makeController();
    await expect(controller.listPutawayPending('00000000-0000-4000-8000-000000000001', '1e21')).rejects.toThrow(
      BadRequestException,
    );
  });

  it("'12abc' 처럼 숫자 뒤에 쓰레기가 붙은 문자열도 400 이다(parseInt 로 조용히 12 를 받지 않는다)", async () => {
    const { controller } = makeController();
    await expect(controller.listPutawayPending('00000000-0000-4000-8000-000000000001', '12abc')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('365 초과는 400', async () => {
    const { controller } = makeController();
    await expect(controller.listPutawayPending('00000000-0000-4000-8000-000000000001', '366')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('365 는 통과한다', async () => {
    const { controller, listPending } = makeController();
    await controller.listPutawayPending('00000000-0000-4000-8000-000000000001', '365');
    expect(listPending).toHaveBeenCalledWith({
      warehouseId: '00000000-0000-4000-8000-000000000001',
      days: 365,
      skuIds: undefined,
      cursor: undefined,
      originLocationId: undefined,
    });
  });

  it('정수가 아닌 문자열은 400', async () => {
    const { controller } = makeController();
    await expect(controller.listPutawayPending('00000000-0000-4000-8000-000000000001', 'abc')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('0 이하는 400', async () => {
    const { controller } = makeController();
    await expect(controller.listPutawayPending('00000000-0000-4000-8000-000000000001', '0')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('days 미지정이면 전체 기간으로 리더를 호출한다', async () => {
    const { controller, listPending } = makeController();
    await controller.listPutawayPending('00000000-0000-4000-8000-000000000001', undefined);
    expect(listPending).toHaveBeenCalledWith({
      warehouseId: '00000000-0000-4000-8000-000000000001',
      days: undefined,
      skuIds: undefined,
      cursor: undefined,
      originLocationId: undefined,
    });
  });
});

/** 입고예정은 발주 라인이 소유하고, 수령은 발주 라우트가 소유한다(PR-B). */
describe('InboundController — 계획 생성 라우트', () => {
  type Handlers = Record<string, unknown>;

  it('POST /inbound/plans 핸들러는 없다 (계획 생성은 발주 라인 실행이 소유한다)', () => {
    expect((InboundController.prototype as unknown as Handlers).createPlan).toBeUndefined();
  });

  it.each(['receiveFromPlan', 'getInboundPending', 'addPlanItems', 'listPlanItems', 'closePlanItem'])(
    '%s 핸들러는 없다 — 입고예정은 발주 라인이고 수령은 발주 라우트가 소유한다(PR-B)',
    (handler) => {
      expect((InboundController.prototype as unknown as Handlers)[handler]).toBeUndefined();
    },
  );
});

describe('InboundController.listInboundReceipts — 회차별 이력 계약', () => {
  it('기존 query를 보존하고 limit/offset을 숫자로 바꿔 typed grouped response를 반환한다', async () => {
    const response: InboundReceiptHistoryResponseDto = {
      serverTime: '2026-09-15T00:00:00.000Z',
      total: 0,
      items: [],
    };
    const listInboundReceipts = jest.fn().mockResolvedValue(response);
    const controller = new InboundController(
      { listInboundReceipts } as unknown as InboundService,
      {} as unknown as InboundPutawayReader,
      {} as never,
    );

    await expect(
      controller.listInboundReceipts({
        skuId: '00000000-0000-4000-8000-000000000001',
        warehouseId: '00000000-0000-4000-8000-000000000002',
        method: 'planned',
        startDate: '2026-09-01',
        endDate: '2026-09-14',
        limit: 20,
        offset: 40,
      }),
    ).resolves.toBe(response);
    expect(listInboundReceipts).toHaveBeenCalledWith({
      skuId: '00000000-0000-4000-8000-000000000001',
      warehouseId: '00000000-0000-4000-8000-000000000002',
      method: 'planned',
      startDate: '2026-09-01',
      endDate: '2026-09-14',
      limit: 20,
      offset: 40,
    });
  });
});

describe('GET /inbound/receipts — 조회 조건 검증', () => {
  let app: INestApplication;
  let httpServer: Parameters<typeof request>[0];
  const listInboundReceipts = jest.fn().mockResolvedValue({
    serverTime: '2026-09-15T00:00:00.000Z',
    total: 0,
    items: [],
  });

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [InboundController],
      providers: [
        { provide: InboundService, useValue: { listInboundReceipts } },
        { provide: InboundPutawayReader, useValue: {} },
        { provide: InboundReceiptStateReader, useValue: {} },
      ],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(createGlobalValidationPipe());
    await app.init();
    httpServer = app.getHttpServer() as unknown as Parameters<typeof request>[0];
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    listInboundReceipts.mockClear();
  });

  it.each([
    ['skuId', 'not-a-uuid'],
    ['warehouseId', 'not-a-uuid'],
    ['receiptId', 'not-a-uuid'],
    ['status', 'missing'],
    ['startDate', '2026-02-30'],
    ['startDate', '2026-09-15T00:00:00Z'],
    ['endDate', '2026-13-01'],
    ['limit', '0'],
    ['limit', '101'],
    ['offset', '-1'],
  ])('rejects invalid %s=%s with 400', async (key, value) => {
    await request(httpServer)
      .get('/inbound/receipts')
      .query({ [key]: value })
      .expect(400);
    expect(listInboundReceipts).not.toHaveBeenCalled();
  });

  it('requires warehouseId when receiptId is used', async () => {
    await request(httpServer).get('/inbound/receipts').query({ receiptId: randomUUID() }).expect(400);
    expect(listInboundReceipts).not.toHaveBeenCalled();
  });

  it('rejects an inverted Seoul calendar date range', async () => {
    await request(httpServer)
      .get('/inbound/receipts')
      .query({ startDate: '2026-09-16', endDate: '2026-09-15' })
      .expect(400);
    expect(listInboundReceipts).not.toHaveBeenCalled();
  });

  it('applies the default page and accepts the maximum page with all new filters', async () => {
    const skuId = randomUUID();
    const warehouseId = randomUUID();
    const receiptId = randomUUID();

    await request(httpServer).get('/inbound/receipts').query({ warehouseId }).expect(200);
    expect(listInboundReceipts).toHaveBeenLastCalledWith({ warehouseId, limit: 50, offset: 0 });

    await request(httpServer)
      .get('/inbound/receipts')
      .query({
        skuId,
        warehouseId,
        receiptId,
        method: 'planned',
        status: 'all',
        startDate: '2024-02-29',
        endDate: '2026-09-15',
        limit: '100',
        offset: '0',
      })
      .expect(200);
    expect(listInboundReceipts).toHaveBeenLastCalledWith({
      skuId,
      warehouseId,
      receiptId,
      method: 'planned',
      status: 'all',
      startDate: '2024-02-29',
      endDate: '2026-09-15',
      limit: 100,
      offset: 0,
    });
  });
});

describe('InboundController receipt line state contract', () => {
  it.each(['bad', '', ['00000000-0000-4000-8000-000000000001']])('rejects malformed lineId %#', async (value) => {
    const controller = new InboundController({} as never, {} as never, {} as never);
    await expect(controller.getReceiptLineState(value as string, randomUUID())).rejects.toThrow(BadRequestException);
  });
  it.each([undefined, 'bad', '', ['00000000-0000-4000-8000-000000000001']])(
    'rejects malformed warehouseId %#',
    async (value) => {
      const controller = new InboundController({} as never, {} as never, {} as never);
      await expect(controller.getReceiptLineState(randomUUID(), value as string)).rejects.toThrow(BadRequestException);
    },
  );
  it.each([randomUUID(), '00000000-0000-0000-0000-000000000001'])(
    'reads a line in warehouse %s',
    async (warehouseId) => {
      const lineId = randomUUID();
      const state = { lineId, warehouseId, source: 'purchase_order', canceledQty: 3, pendingQty: 0 };
      const controller = new InboundController(
        {} as never,
        {} as never,
        { getLineState: () => Promise.resolve(state) } as never,
      );
      expect(await controller.getReceiptLineState(lineId, warehouseId)).toEqual(state);
    },
  );
  it('rejects malformed origin filters', async () => {
    const controller = new InboundController({} as never, {} as never, {} as never);
    await expect(controller.listPutawayPending(randomUUID(), undefined, undefined, undefined, 'bad')).rejects.toThrow(
      BadRequestException,
    );
  });
});

describe('GET /inbound/work-logs — 회차 필터', () => {
  let app: INestApplication;
  let httpServer: Parameters<typeof request>[0];
  const listInboundWorkLogs = jest.fn().mockResolvedValue({ total: 0, items: [] });

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [InboundController],
      providers: [
        { provide: InboundService, useValue: { listInboundWorkLogs } },
        { provide: InboundPutawayReader, useValue: {} },
        { provide: InboundReceiptStateReader, useValue: {} },
      ],
    }).compile();
    app = module.createNestApplication();

    await app.init();

    httpServer = app.getHttpServer();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    listInboundWorkLogs.mockClear();
  });

  it('receiptId 를 서비스에 넘긴다', async () => {
    const receiptId = randomUUID();

    await request(httpServer).get('/inbound/work-logs').query({ receiptId }).expect(200);

    expect(listInboundWorkLogs).toHaveBeenCalledWith(expect.objectContaining({ receiptId }));
  });

  it.each(['receiptId=bad', 'receiptId=', `receiptId=${randomUUID()}&receiptId=${randomUUID()}`])(
    'rejects malformed %s',
    async (query) => {
      await request(httpServer).get(`/inbound/work-logs?${query}`).expect(400);

      expect(listInboundWorkLogs).not.toHaveBeenCalled();
    },
  );
});

describe('입고 취소·회송 본문 검증', () => {
  const send = (metatype: typeof CancelInboundDto | typeof ReturnInboundDto, quantity: unknown) =>
    createGlobalValidationPipe().transform(
      { lineId: randomUUID(), quantity, idempotencyKey: 'key' },
      { type: 'body', metatype },
    ) as Promise<unknown>;

  it.each([CancelInboundDto, ReturnInboundDto])('%p 는 1 이상의 정수만 받는다', async (metatype) => {
    await expect(send(metatype, 3)).resolves.toMatchObject({ quantity: 3 });

    for (const quantity of [1.5, 0, -1, '3', undefined]) {
      await expect(send(metatype, quantity)).rejects.toThrow(BadRequestException);
    }
  });
});

it('입고 취소의 마지막 수정은 없어도 되고, 있으면 uuid 나 null 이다', async () => {
  const send = (extra: object) =>
    createGlobalValidationPipe().transform(
      { lineId: randomUUID(), quantity: 1, idempotencyKey: 'key', ...extra },
      { type: 'body', metatype: CancelInboundDto },
    ) as Promise<unknown>;

  // 멱등 본문은 JSON 으로 견준다. 안 보내면 배포 전에 보낸 요청과 글자까지 같아야 한다
  expect(JSON.stringify(await send({}))).toMatch(/^\{"lineId":"[^"]+","quantity":1,"idempotencyKey":"key"\}$/);
  await expect(send({ lastEditId: null })).resolves.toMatchObject({ lastEditId: null });
  await expect(send({ lastEditId: randomUUID() })).resolves.toHaveProperty('lastEditId');
  await expect(send({ lastEditId: 'edit' })).rejects.toThrow(BadRequestException);
});

it.each([CancelInboundDto, ReturnInboundDto])(
  '%p 의 본 창고는 없어도 되고 옛 기본 창고 id 도 받는다',
  async (metatype) => {
    const send = (extra: object) =>
      createGlobalValidationPipe().transform(
        { lineId: randomUUID(), quantity: 1, idempotencyKey: 'key', ...extra },
        { type: 'body', metatype },
      ) as Promise<unknown>;
    const expectedWarehouseId = '00000000-0000-0000-0000-000000000001';

    expect(JSON.stringify(await send({}))).toMatch(/^\{"lineId":"[^"]+","quantity":1,"idempotencyKey":"key"\}$/);
    await expect(send({ expectedWarehouseId })).resolves.toMatchObject({ expectedWarehouseId });

    for (const wrong of ['warehouse', null, '']) {
      await expect(send({ expectedWarehouseId: wrong })).rejects.toThrow(BadRequestException);
    }
  },
);

describe('InboundController 취소한 사람', () => {
  it.each(['cancelInbound', 'cancelPutaway'] as const)(
    '%s 는 옛 계약의 요청이어도 로그인한 사람을 넘긴다',
    async (method) => {
      const service = { cancelInbound: jest.fn(), cancelPutaway: jest.fn() };
      const controller = new InboundController(service as unknown as InboundService, {} as never, {} as never);
      const dto = { lineId: randomUUID(), workLogId: randomUUID(), quantity: 1, idempotencyKey: 'key' };

      await controller[method](dto, { userId: 'user' });

      expect(service[method]).toHaveBeenCalledWith(dto, undefined, 'user');
    },
  );
});
