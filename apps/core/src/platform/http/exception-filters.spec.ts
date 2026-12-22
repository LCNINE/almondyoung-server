import { Controller, Get } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { ConflictError } from '@app/shared';
import { SkuNameRepeatedError, SkuNameTakenError } from '../../modules/inventory/sku-catalog/sku-catalog.errors';
import { createGlobalExceptionFilters } from './exception-filters';

const SKU_ID = '44444444-4444-4444-8444-444444444444';

@Controller()
class ThrowingController {
  @Get('taken')
  taken() {
    throw new SkuNameTakenError([{ name: '젤 컬러 10ml [001 누드핑크]', skuIds: [SKU_ID] }]);
  }

  @Get('taken-many')
  takenMany() {
    throw new SkuNameTakenError([
      { name: '가', skuIds: [SKU_ID] },
      { name: '나', skuIds: [SKU_ID] },
    ]);
  }

  @Get('repeated')
  repeated() {
    throw new SkuNameRepeatedError('젤 컬러');
  }

  @Get('linked')
  linked() {
    throw new ConflictError('이미 재고가 연결된 옵션이 있습니다');
  }
}

describe('createGlobalExceptionFilters', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ controllers: [ThrowingController] }).compile();

    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.useGlobalFilters(...createGlobalExceptionFilters());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  async function get(url: string) {
    const response = await app.inject({ method: 'GET', url });
    const { success, error, code, message, errors } = response.json<Record<string, unknown>>();
    const body = { success, error, code, message, ...(errors !== undefined && { errors }) };

    return { status: response.statusCode, body };
  }

  it('같은 이름의 재고가 있으면 코드와 재고 번호를 내려준다', async () => {
    expect(await get('/taken')).toEqual({
      status: 409,
      body: {
        success: false,
        error: 'SKU_NAME_TAKEN',
        code: 'SKU_NAME_TAKEN',
        message: '이미 같은 이름의 재고가 있어요: 젤 컬러 10ml [001 누드핑크]',
        errors: [{ name: '젤 컬러 10ml [001 누드핑크]', skuIds: [SKU_ID] }],
      },
    });
  });

  it('여러 이름이 겹치면 문구는 줄이고 목록은 전부 내려준다', async () => {
    const { body } = await get('/taken-many');

    expect(body).toMatchObject({
      message: '이미 같은 이름의 재고가 있어요: 가 외 1개',
      errors: [
        { name: '가', skuIds: [SKU_ID] },
        { name: '나', skuIds: [SKU_ID] },
      ],
    });
  });

  it('요청 안에서 이름이 겹치면 다른 코드로 알려 준다', async () => {
    expect(await get('/repeated')).toEqual({
      status: 409,
      body: {
        success: false,
        error: 'SKU_NAME_REPEATED',
        code: 'SKU_NAME_REPEATED',
        message: '새로 만들 재고에 같은 이름이 두 번 있어요: 젤 컬러',
      },
    });
  });

  it('다른 409 는 그대로 둔다', async () => {
    expect(await get('/linked')).toMatchObject({ status: 409, body: { code: 'CONFLICT' } });
  });
});
