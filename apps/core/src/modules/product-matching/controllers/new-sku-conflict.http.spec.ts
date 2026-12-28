import { Test } from '@nestjs/testing';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { createGlobalExceptionFilters } from '../../../platform/http/exception-filters';
import { createGlobalValidationPipe } from '../../../platform/http/validation-pipe';
import { SkuNameRepeatedError, SkuNameTakenError } from '../../inventory/sku-catalog/sku-catalog.errors';
import { VariantLinksChangedError } from '../product-matching.errors';
import { NewSkuPermissionGuard } from '../guards/new-sku-permission.guard';
import { NameMatchService } from '../name-match/name-match.service';
import { ProductMatchingService } from '../services/product-matching.service';
import { ProductSkuMappingService } from '../services/product-sku-mapping.service';
import { ProductMatchingController } from './product-matching.controller';
import { ProductSkuMappingController } from './product-sku-mapping.controller';

const ID = '11111111-1111-4111-8111-111111111111';
const SKU_ID = '44444444-4444-4444-8444-444444444444';
const NAME = '젤 컬러 10ml [001 누드핑크]';

describe('새 재고 이름 거절 (HTTP)', () => {
  const upsert = jest.fn();
  const resolveMatchingPending = jest.fn();
  let app: NestFastifyApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ProductMatchingController, ProductSkuMappingController],
      providers: [
        { provide: ProductSkuMappingService, useValue: { upsert } },
        { provide: ProductMatchingService, useValue: { resolveMatchingPending } },
        { provide: NameMatchService, useValue: {} },
      ],
    })
      .overrideGuard(NewSkuPermissionGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.useGlobalPipes(createGlobalValidationPipe());
    app.useGlobalFilters(...createGlobalExceptionFilters());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  describe.each([
    { method: 'PUT' as const, url: `/matchings/${ID}`, handler: upsert },
    { method: 'PATCH' as const, url: `/matchings/${ID}/resolve`, handler: resolveMatchingPending },
  ])('$method $url', ({ method, url, handler }) => {
    async function send(error: Error) {
      handler.mockReset().mockRejectedValue(error);

      const response = await app.inject({
        method,
        url,
        payload: { strategy: 'variant', links: [{ newSku: { name: NAME }, quantity: 1 }] },
      });

      expect(handler).toHaveBeenCalledTimes(1);

      return { status: response.statusCode, body: response.json<Record<string, unknown>>() };
    }

    it('이미 있는 이름이면 409 와 재고 번호를 내려준다', async () => {
      const { status, body } = await send(new SkuNameTakenError([{ name: NAME, skuIds: [SKU_ID] }]));

      expect(status).toBe(409);
      expect(body).toMatchObject({
        code: 'SKU_NAME_TAKEN',
        message: `이미 같은 이름의 재고가 있어요: ${NAME}`,
        errors: [{ name: NAME, skuIds: [SKU_ID] }],
      });
    });

    it('요청 안에서 이름이 겹치면 409 와 그 코드를 내려준다', async () => {
      const { status, body } = await send(new SkuNameRepeatedError(NAME));

      expect(status).toBe(409);
      expect(body).toMatchObject({ code: 'SKU_NAME_REPEATED' });
      expect(body).not.toHaveProperty('errors');
    });

    it('그사이 연결이나 판매 방식이 바뀌었으면 409 와 옵션마다 지금 값을 내려준다', async () => {
      const policy = { preStockSellable: false, alwaysSellableZeroStock: false, restockDate: '2027-02-01' };
      const variants = [
        { variantId: ID, links: [{ skuId: SKU_ID, skuName: NAME, skuCode: 'P00001', quantity: 2 }], policy },
        { variantId: SKU_ID, links: [], policy },
      ];
      const { status, body } = await send(new VariantLinksChangedError(variants));

      expect(status).toBe(409);
      expect(body).toMatchObject({
        code: 'VARIANT_LINKS_CHANGED',
        message: '그사이 재고 연결이나 판매 방식이 바뀐 옵션이 2개 있어요',
        errors: variants,
      });
    });

    it('다른 오류는 하던 대로 바꾼다', async () => {
      jest.spyOn(console, 'error').mockImplementation(() => undefined);

      expect((await send(new Error('Invalid mapping'))).status).toBe(400);
      expect((await send(new Error('boom'))).status).toBe(500);

      jest.restoreAllMocks();
    });
  });
});
