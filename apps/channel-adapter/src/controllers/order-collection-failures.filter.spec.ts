import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { OrderCollectionFailuresController } from './order-collection-failures.controller';
import { OrderCollectionFailureService } from '../services/order-collection/order-collection-failure.service';
import { OrderPollerOrchestrator } from '../services/order-collection/order-poller.orchestrator';

describe('GET /adapter/order-collection-failures 조건', () => {
  let app: INestApplication;
  const failures = { list: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(7) };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [OrderCollectionFailuresController],
      providers: [
        { provide: OrderCollectionFailureService, useValue: failures },
        { provide: OrderPollerOrchestrator, useValue: {} },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => jest.clearAllMocks());

  it('사유 묶음·기간·주문번호를 그대로 넘기고 reasons 가 reason 보다 우선한다', async () => {
    await request(app.getHttpServer())
      .get('/adapter/order-collection-failures')
      .query({
        reason: 'order_collection_processing_failed',
        reasons: 'channel_product_identification_failed, collected_order_modification_not_accepted',
        createdFrom: '2026-12-01',
        createdTo: '2026-12-14',
        externalOrderId: ' 2026121488012 ',
      })
      .expect(200);

    expect(failures.list).toHaveBeenCalledWith(
      expect.objectContaining({
        reasons: ['channel_product_identification_failed', 'collected_order_modification_not_accepted'],
        createdFrom: '2026-12-01',
        createdTo: '2026-12-14',
        externalOrderId: '2026121488012',
      }),
    );
  });

  it('건수는 따로 묻는다', async () => {
    const res = await request(app.getHttpServer())
      .get('/adapter/order-collection-failures/count')
      .query({ status: 'quarantined' })
      .expect(200);

    expect(res.body.data).toEqual({ total: 7 });
    expect(failures.count).toHaveBeenCalledWith(expect.objectContaining({ status: 'quarantined' }));
  });

  it.each([
    ['같은 키를 두 번', 'reasons=channel_product_identification_failed&reasons=order_collection_processing_failed'],
    ['모르는 사유', 'reasons=typo'],
    ['빈 사유 목록', 'reasons=,,&reason=order_collection_processing_failed'],
    ['달력에 없는 날짜', 'createdTo=2026-02-30'],
  ])('%s 은 400 이다', async (_name, qs) => {
    await request(app.getHttpServer()).get(`/adapter/order-collection-failures?${qs}`).expect(400);
    expect(failures.list).not.toHaveBeenCalled();
  });
});
