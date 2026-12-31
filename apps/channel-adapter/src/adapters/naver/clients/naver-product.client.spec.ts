import { HttpService } from '@nestjs/axios';
import { of, throwError } from 'rxjs';
import { NaverAuthService } from './naver-auth.client';
import { isNaverUnavailable } from './naver-base.client';
import { NaverProductClient } from './naver-product.client';
import { naverThrottle } from './naver-throttle';

const SECRET = '$2a$04$abcdefghijklmnopqrstuu';
const BASE = 'https://naver.example/external';

const originProduct = (optionInfo: unknown = null) => ({
  statusType: 'SALE',
  stockQuantity: 7,
  salePrice: 12000,
  detailAttribute: { optionInfo, naverShoppingSearchInfo: { modelName: 'm' } },
});

describe('NaverProductClient', () => {
  const request = jest.fn();
  let client: NaverProductClient;
  let reply: jest.Mock;
  const envBefore = { ...process.env };

  /** 토큰 발급을 뺀 호출에서 메서드·주소·본문만 */
  const calls = () =>
    request.mock.calls
      .map(([config]) => config)
      .filter((config) => !config.url.endsWith('/oauth2/token'))
      .map(({ method, url, data }) => ({ method, url, data }));

  const found = (...pairs: Array<[number, number]>) => ({
    contents: pairs.map(([originProductNo, channelProductNo]) => ({
      originProductNo,
      channelProducts: [{ originProductNo, channelProductNo }],
    })),
  });

  beforeEach(() => {
    process.env.NAVER_CLIENT_ID = 'client';
    process.env.NAVER_CLIENT_SECRET = SECRET;
    process.env.NAVER_API_ENDPOINT = `${BASE}/v1`;
    delete process.env.NAVER_READ_ONLY;
    delete process.env.NAVER_USE_MOCK_SERVER;
    delete process.env.ADAPTER_MOCK_BASE_URL;
    jest.spyOn(naverThrottle, 'acquire').mockResolvedValue();
    reply = jest.fn(() => of({ data: {} }));
    request.mockReset();
    request.mockImplementation((config: { url: string }) =>
      config.url.endsWith('/oauth2/token')
        ? of({ data: { access_token: 'token', expires_in: 10_800 } })
        : reply(config),
    );
    const http = Object.assign(new HttpService(), { request });
    client = new NaverProductClient(http, new NaverAuthService(http));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...envBefore };
  });

  describe('원상품 조회', () => {
    it('v2 주소로 부르고, 모르는 칸까지 그대로 돌려준다', async () => {
      const product = originProduct({
        optionSimple: [],
        useStockManagement: true,
        optionCombinations: [{ id: 1, usable: false, price: 500, optionName1: '빨강' }],
      });
      reply.mockReturnValue(of({ data: { originProduct: product, smartstoreChannelProduct: {} } }));

      await expect(client.getOriginProduct('100')).resolves.toEqual(product);
      expect(calls()).toEqual([{ method: 'GET', url: `${BASE}/v2/products/origin-products/100`, data: undefined }]);
    });

    it('mock 주소에는 버전이 없어 그대로다', async () => {
      process.env.NAVER_USE_MOCK_SERVER = 'true';
      reply.mockReturnValue(of({ data: { originProduct: originProduct() } }));

      await client.getOriginProduct('100');

      expect(calls()[0].url).toBe('http://localhost:3001/naver/products/origin-products/100');
    });

    // 짐작해서 `true` 로 보내면 판매자가 꺼 둔 옵션이 켜진다.
    it.each([
      ['usable', { optionCombinations: [{ id: 1 }] }],
      ['id', { optionStandards: [{ usable: true }] }],
    ])('옵션에 %s 가 없으면 던진다', async (_key, optionInfo) => {
      reply.mockReturnValue(of({ data: { originProduct: originProduct(optionInfo) } }));

      await expect(client.getOriginProduct('100')).rejects.toThrow();
    });
  });

  describe('채널상품번호 확인', () => {
    it('목록 조회에 두 번호가 함께 있는 줄이 있으면 true', async () => {
      reply.mockReturnValue(of({ data: found([100, 200]) }));

      await expect(client.isChannelProductOf('200', '100')).resolves.toBe(true);
      expect(calls()).toEqual([
        {
          method: 'POST',
          url: `${BASE}/v1/products/search`,
          data: {
            searchKeywordType: 'CHANNEL_PRODUCT_NO',
            channelProductNos: [200],
            page: 1,
            size: 50,
            orderType: 'NO',
          },
        },
      ]);
    });

    it.each([
      ['원상품번호가 다르면', found([999, 200])],
      ['결과가 비면', found()],
    ])('%s false', async (_case, data) => {
      reply.mockReturnValue(of({ data }));

      await expect(client.isChannelProductOf('200', '100')).resolves.toBe(false);
    });
  });

  describe('쓰기 — 재고만 바꾼다', () => {
    it('옵션 재고는 넘긴 옵션의 번호·수량·사용 여부만 싣고, 빈 배열은 키를 뺀다', async () => {
      const read = { id: 1, stockQuantity: 3, usable: false, price: 500 };

      await client.updateOptionStock('100', { optionCombinations: [read], optionStandards: [] });
      await client.updateOptionStock('100', { optionStandards: [{ id: 2, stockQuantity: 0, usable: true }] });

      const url = `${BASE}/v1/products/origin-products/100/option-stock`;
      expect(calls()).toStrictEqual([
        {
          method: 'PUT',
          url,
          data: { optionInfo: { optionCombinations: [{ id: 1, stockQuantity: 3, usable: false }] } },
        },
        { method: 'PUT', url, data: { optionInfo: { optionStandards: [{ id: 2, stockQuantity: 0, usable: true }] } } },
      ]);
    });

    it('상품 재고는 multi-update 의 STOCK 으로 보낸다', async () => {
      reply.mockReturnValue(of({ data: { data: true } }));

      await client.updateProductStock('100', 4);

      expect(calls()).toEqual([
        {
          method: 'PATCH',
          url: `${BASE}/v1/products/origin-products/multi-update`,
          data: {
            multiProductUpdateRequestVos: [{ originProductNo: 100, multiUpdateTypes: ['STOCK'], stockQuantity: 4 }],
          },
        },
      ]);
    });

    // 거절된 변경이 «보냈다»로 남으면 다시 보내지 않는다. 성공 본문은 discussions/3373.
    it.each([{ data: false }, {}, ''])('상품 재고 응답이 %j 면 던진다', async (body) => {
      reply.mockReturnValue(of({ data: body }));

      await expect(client.updateProductStock('100', 4)).rejects.toThrow('상품 재고 변경이 받아들여지지 않았다');
    });

    // 품절이 아닐 때 수량을 실으면 네이버가 거절한다 (discussions/509·2156) — 품절을 풀 때만 부른다.
    it('판매 재개는 SALE 과 수량을 함께 보낸다', async () => {
      await client.reopenSale('100', 5);

      expect(calls()).toEqual([
        {
          method: 'PUT',
          url: `${BASE}/v1/products/origin-products/100/change-status`,
          data: { statusType: 'SALE', stockQuantity: 5 },
        },
      ]);
    });

    it('NAVER_READ_ONLY 면 조회 둘은 나가고 쓰기 셋은 요청 전에 막는다', async () => {
      process.env.NAVER_READ_ONLY = 'true';
      reply.mockImplementation((config: { method: string }) =>
        of({ data: config.method === 'GET' ? { originProduct: originProduct() } : found() }),
      );

      await client.getOriginProduct('100');
      await client.isChannelProductOf('200', '100');
      await expect(
        client.updateOptionStock('100', { optionCombinations: [{ id: 1, stockQuantity: 1, usable: true }] }),
      ).rejects.toThrow('NAVER_READ_ONLY');
      await expect(client.updateProductStock('100', 1)).rejects.toThrow('NAVER_READ_ONLY');
      await expect(client.reopenSale('100', 1)).rejects.toThrow('NAVER_READ_ONLY');

      expect(calls().map((call) => call.method)).toEqual(['GET', 'POST']);
    });
  });

  describe('isNaverUnavailable — 네이버 전체의 장애인가, 그 요청만의 실패인가', () => {
    const failWith = (error: object) => reply.mockImplementation(() => throwError(() => error));
    const http = (status: number) => Object.assign(new Error('x'), { response: { status, data: {} } });
    const thrownBy = (call: Promise<unknown>) =>
      call.then(
        () => Promise.reject(new Error('던지지 않았다')),
        (error: unknown) => error,
      );

    beforeEach(() => jest.spyOn(naverThrottle, 'backoff').mockResolvedValue());

    it('응답을 못 받으면 장애다', async () => {
      failWith(new Error('timeout of 30000ms exceeded'));

      expect(isNaverUnavailable(await thrownBy(client.getOriginProduct('100')))).toBe(true);
    });

    it.each([
      [500, true],
      [503, true],
      [429, true],
      [401, true],
      [400, false],
      [403, false], // 우리 것이 아닌 상품번호에도 403 을 준다 (discussions/3880)
      [404, false],
    ])('HTTP %s → %s', async (status, expected) => {
      failWith(http(status));

      expect(isNaverUnavailable(await thrownBy(client.getOriginProduct('100')))).toBe(expected);
    });

    it('응답을 못 읽거나 받아들여지지 않은 것은 장애가 아니다', async () => {
      reply.mockReturnValue(of({ data: { unexpected: true } }));

      expect(isNaverUnavailable(await thrownBy(client.getOriginProduct('100')))).toBe(false);
      expect(isNaverUnavailable(await thrownBy(client.updateProductStock('100', 1)))).toBe(false);
    });

    // 토큰이 없으면 어느 상품도 못 보낸다. 같은 403 이라도 상품 API 가 준 것과 뜻이 다르다.
    it.each([400, 403])('토큰 발급이 %s 로 거절되면 장애이고, 상태는 그대로 실린다', async (status) => {
      request.mockImplementation(() => throwError(() => http(status)));

      const error = await thrownBy(client.getOriginProduct('100'));

      expect(isNaverUnavailable(error)).toBe(true);
      expect(error).toMatchObject({ status, response: { status } });
    });

    it('시크릿이 자리표시 값이라 토큰을 못 받아도 장애다', async () => {
      process.env.NAVER_CLIENT_SECRET = '1';

      const error = await thrownBy(client.getOriginProduct('100'));

      expect(isNaverUnavailable(error)).toBe(true);
      expect(error).toMatchObject({ message: expect.stringContaining('NAVER_CLIENT_SECRET') });
      expect(request).not.toHaveBeenCalled();
    });

    it('401 을 받고 토큰을 새로 받다 실패해도 장애다', async () => {
      request
        .mockImplementationOnce(() => of({ data: { access_token: 'token', expires_in: 10_800 } }))
        .mockImplementationOnce(() => throwError(() => http(401)))
        .mockImplementationOnce(() => throwError(() => http(403)));

      const error = await thrownBy(client.getOriginProduct('100'));

      expect(isNaverUnavailable(error)).toBe(true);
      expect(error).toMatchObject({ status: 403 });
    });

    it('NAVER_READ_ONLY 로 막은 것은 장애가 아니다', async () => {
      process.env.NAVER_READ_ONLY = 'true';

      expect(isNaverUnavailable(await thrownBy(client.updateProductStock('100', 1)))).toBe(false);
    });
  });
});
