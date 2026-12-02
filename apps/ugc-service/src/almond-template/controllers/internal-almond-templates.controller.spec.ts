import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { GlobalExceptionFilter, NotFoundError } from '@app/shared';
import { AlmondTemplatesService } from '../services/almond-templates.service';
import { InternalAlmondTemplatesController } from './internal-almond-templates.controller';

const ID = '11111111-1111-4111-8111-111111111111';
const MISSING = '22222222-2222-4222-8222-222222222222';
const KEY = 'internal-key';
const AUTH = { authorization: `Bearer ${KEY}` };

describe('InternalAlmondTemplatesController', () => {
  let app: NestFastifyApplication;
  const getPublishCheck = jest.fn();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [InternalAlmondTemplatesController],
      providers: [
        { provide: AlmondTemplatesService, useValue: { getPublishCheck } },
        { provide: ConfigService, useValue: { get: (k: string) => ({ UGC_INTERNAL_KEY: KEY })[k] } },
      ],
    }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    getPublishCheck.mockReset();
  });

  it('키가 없으면 401', async () => {
    const res = await app.inject({ method: 'GET', url: `/internal/almond-templates/${ID}` });
    expect(res.statusCode).toBe(401);
    expect(getPublishCheck).not.toHaveBeenCalled();
  });

  it('게시 전 대조 정보를 돌려준다', async () => {
    const info = {
      id: ID,
      kind: 'bizcard',
      widthMm: 90,
      heightMm: 50,
      status: 'draft',
      printCheck: { issues: [], warnings: [], checkedAt: '2026-12-02T00:00:00.000Z' },
    };
    getPublishCheck.mockResolvedValue(info);

    const res = await app.inject({ method: 'GET', url: `/internal/almond-templates/${ID}`, headers: AUTH });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(info);
    expect(getPublishCheck).toHaveBeenCalledWith(ID);
  });

  it('없거나 지운 템플릿은 404', async () => {
    getPublishCheck.mockRejectedValue(new NotFoundError('nope'));

    const res = await app.inject({ method: 'GET', url: `/internal/almond-templates/${MISSING}`, headers: AUTH });

    expect(res.statusCode).toBe(404);
  });
});
