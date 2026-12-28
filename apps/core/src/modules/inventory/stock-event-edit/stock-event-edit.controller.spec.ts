import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { PermissionCheckpoints } from '@app/authorization';
import { createCheckpointsForTesting } from '@app/authorization/testing/checkpoints';
import { createGlobalValidationPipe } from '../../../platform/http/validation-pipe';
import { StockEventEditController } from './stock-event-edit.controller';
import { StockEventEditManager } from './stock-event-edit.manager';
import { StockEventEditReader } from './stock-event-edit.reader';

const EVENT = 'a0000000-0000-4000-8000-000000000001';
const OTHER = 'b0000000-0000-4000-8000-000000000001';

describe('GET·PATCH /inventory/stocks/events/:eventId', () => {
  const getDetail = jest.fn();
  const edit = jest.fn();
  const checkpoints = createCheckpointsForTesting({
    worker: ['inventory.stock.operate'],
    manager: ['inventory.stock.adjust', 'inventory.cost.read'],
  });
  let app: INestApplication;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [StockEventEditController],
      providers: [
        { provide: StockEventEditReader, useValue: { getDetail } },
        { provide: StockEventEditManager, useValue: { edit } },
        { provide: PermissionCheckpoints, useValue: checkpoints },
      ],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(createGlobalValidationPipe());
    await app.init();
  });

  afterAll(() => app.close());
  beforeEach(() => {
    getDetail.mockReset().mockResolvedValue({ id: EVENT });
    edit.mockReset().mockResolvedValue({ id: EVENT });
  });

  const patch = (body: object, id = EVENT) =>
    request(app.getHttpServer())
      .patch(`/inventory/stocks/events/${id}`)
      .send({ idempotencyKey: 'key', lastEditId: null, ...body });

  it('원가 조회 권한이 있을 때만 원가를 읽는다', async () => {
    const controller = new StockEventEditController({ getDetail } as never, { edit } as never, checkpoints);

    await controller.get(EVENT.toUpperCase(), { roles: ['worker'] });
    await controller.get(EVENT, { roles: ['manager'] });
    await controller.get(EVENT, undefined);

    expect(getDetail.mock.calls).toEqual([
      [EVENT, { includeCost: false }],
      [EVENT, { includeCost: true }],
      [EVENT, { includeCost: false }],
    ]);
  });

  it.each([
    ['worker', { operate: true, adjust: false, cost: false }],
    ['manager', { operate: false, adjust: true, cost: true }],
  ])('%s 의 권한과 고친 사람을 넘긴다', async (role, permissions) => {
    const controller = new StockEventEditController({ getDetail } as never, { edit } as never, checkpoints);
    const dto = { idempotencyKey: 'key', lastEditId: null };

    await controller.edit(EVENT, dto, { userId: 'user', roles: [role] });

    expect(edit).toHaveBeenCalledWith(EVENT, dto, { permissions, actorId: 'user' });
  });

  it('보낸 값만 넘긴다', async () => {
    const body = {
      quantity: 13,
      memo: '',
      noteStatus: 'in_progress',
      unitCost: 0,
      seenMemo: null,
      seenNoteStatus: 'done',
    };

    await patch(body).expect(200);

    expect((edit.mock.calls as unknown[][])[0][1]).toEqual({
      idempotencyKey: 'key',
      lastEditId: null,
      quantity: 13,
      memo: '',
      noteStatus: 'in_progress',
      unitCost: 0,
      seenMemo: null,
      seenNoteStatus: 'done',
    });
  });

  it.each([
    [{ quantity: 0 }],
    [{ quantity: 1.5 }],
    [{ quantity: 2147483648 }],
    [{ quantity: null }],
    [{ warehouseId: null }],
    [{ supplierId: null }],
    [{ supplierId: 'supplier' }],
    [{ unitCost: null }],
    [{ unitCost: -1 }],
    [{ unitCost: Number.MAX_SAFE_INTEGER + 1 }],
    [{ memo: null }],
    [{ memo: '가'.repeat(256) }],
    [{ noteStatus: 'later' }],
    [{ noteStatus: null }],
    [{ seenMemo: 1 }],
    [{ seenNoteStatus: 'later' }],
    [{ seenNoteStatus: null }],
    [{ lastEditId: undefined }],
    [{ lastEditId: 'edit' }],
    [{ idempotencyKey: '' }],
    [{ idempotencyKey: 'k'.repeat(91) }],
  ])('%j 는 400 이다', async (body) => {
    await patch(body).expect(400);

    expect(edit).not.toHaveBeenCalled();
  });

  it('0개는 1개부터라고 알려 준다', async () => {
    const response = await patch({ quantity: 0 });

    expect(JSON.stringify(response.body)).toContain('1개부터 적을 수 있어요');
  });

  it('가장 큰 수량은 받고, 넘으면 까닭을 알려 준다', async () => {
    await patch({ quantity: 2147483647, unitCost: Number.MAX_SAFE_INTEGER }).expect(200);

    const response = await patch({ quantity: 2147483648 });
    expect(JSON.stringify(response.body)).toContain('수량이 너무 커요');
  });

  it('기록 id 형식이 아니면 400 이다', async () => {
    await patch({ warehouseId: OTHER }, 'event').expect(400);
    await request(app.getHttpServer()).get('/inventory/stocks/events/event').expect(400);
  });
});
