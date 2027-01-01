import { HttpService } from '@nestjs/axios';
import { of, throwError } from 'rxjs';
import { isCoupangUnavailable } from './coupang-base.client.service';
import { CoupangProductClient } from './coupang-product.client.service';
import { coupangRateLimiter } from './coupang-rate-limiter';

const ITEM_URL = 'https://api-gateway.coupang.com/v2/providers/seller_api/apis/api/v1/marketplace/vendor-items';
const SUCCESS = '{"code":"SUCCESS","message":""}';

function make(response: unknown) {
  const request = jest.fn().mockReturnValue(response);
  return { client: new CoupangProductClient({ request } as unknown as HttpService), request };
}

const ok = (data: string) => of({ status: 200, data });

describe('CoupangProductClient', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.COUPANG_VENDOR_ID = 'A00000000';
    process.env.COUPANG_ACCESS_KEY = 'ak';
    process.env.COUPANG_SECRET_KEY = 'sk';
    delete process.env.COUPANG_READ_ONLY;
    delete process.env.COUPANG_USE_MOCK_SERVER;
    delete process.env.COUPANG_API_ENDPOINT;
    // 제한기는 모듈에 하나라 진짜로 세면 다른 테스트가 초당 한도·10분 멈춤에 걸린다.
    jest.spyOn(coupangRateLimiter, 'acquire').mockResolvedValue();
    jest.spyOn(coupangRateLimiter, 'recordError').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...env };
  });

  it('재고 변경은 정확히 그 주소로 PUT 하고 본문이 없다', async () => {
    const { client, request } = make(ok(SUCCESS));
    await client.updateStock('93012345678', 7);
    expect(request.mock.calls[0][0]).toMatchObject({
      method: 'PUT',
      url: `${ITEM_URL}/93012345678/quantities/7`,
      data: undefined,
    });
    expect(coupangRateLimiter.acquire).toHaveBeenCalledWith({ waitWhilePaused: false });
  });

  it('본문이 {"code":"ERROR","message":"삭제된 옵션"} 이면 던진다', async () => {
    const { client } = make(ok('{"code":"ERROR","message":"삭제된 옵션"}'));
    const error: unknown = await client.updateStock('93012345678', 7).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ message: expect.stringContaining('삭제된 옵션'), status: 200 });
    expect(isCoupangUnavailable(error)).toBe(false);
    expect(coupangRateLimiter.recordError).not.toHaveBeenCalled();
  });

  it('400 은 status: 400 을 단 채 던진다', async () => {
    const { client } = make(throwError(() => ({ response: { status: 400, data: 'bad' } })));
    await expect(client.updateStock('93012345678', 7)).rejects.toMatchObject({ status: 400 });
  });

  it('COUPANG_READ_ONLY=true 면 updateStock 은 요청 전에 막히고 getStock 은 나간다', async () => {
    const { client, request } = make(
      ok('{"code":"SUCCESS","message":"","data":{"amountInStock":3,"salePrice":12000,"onSale":false}}'),
    );
    process.env.COUPANG_READ_ONLY = 'true';
    await expect(client.updateStock('93012345678', 7)).rejects.toThrow('COUPANG_READ_ONLY');
    expect(request).not.toHaveBeenCalled();
    await expect(client.getStock('93012345678')).resolves.toEqual({
      amountInStock: 3,
      salePrice: 12000,
      onSale: false,
    });
    expect(request.mock.calls[0][0]).toMatchObject({ method: 'GET', url: `${ITEM_URL}/93012345678/inventories` });
  });

  it('getStock 은 세 칸 중 하나라도 없으면 던진다', async () => {
    const { client } = make(ok('{"code":"SUCCESS","message":"","data":{"amountInStock":3,"salePrice":12000}}'));
    await expect(client.getStock('93012345678')).rejects.toThrow('onSale');
  });
});
