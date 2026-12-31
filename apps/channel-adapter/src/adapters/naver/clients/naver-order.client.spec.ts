import { HttpService } from '@nestjs/axios';
import { of, throwError } from 'rxjs';
import { NaverAuthService } from './naver-auth.client';
import { NaverOrderClient } from './naver-order.client';
import { naverThrottle } from './naver-throttle';

const SECRET = '$2a$04$abcdefghijklmnopqrstuu';
const httpError = (status: number, data: unknown = {}) =>
  throwError(() =>
    Object.assign(new Error(`Request failed with status code ${status}`), {
      response: { status, data },
      config: { headers: { Authorization: 'Bearer secret-token' } },
    }),
  );

describe('NaverOrderClient', () => {
  const request = jest.fn();
  let client: NaverOrderClient;
  let issued: number;
  let reply: jest.Mock;
  const envBefore = { ...process.env };

  /** 토큰 발급을 뺀 호출 */
  const calls = () =>
    request.mock.calls.map(([config]) => config).filter((config) => !config.url.endsWith('/oauth2/token'));

  beforeEach(() => {
    process.env.NAVER_CLIENT_ID = 'client';
    process.env.NAVER_CLIENT_SECRET = SECRET;
    process.env.NAVER_API_ENDPOINT = 'https://naver.example/external/v1';
    delete process.env.NAVER_READ_ONLY;
    delete process.env.NAVER_USE_MOCK_SERVER;
    jest.spyOn(naverThrottle, 'acquire').mockResolvedValue();
    jest.spyOn(naverThrottle, 'backoff').mockResolvedValue();
    issued = 0;
    reply = jest.fn(() => of({ data: { data: [] } }));
    request.mockReset();
    request.mockImplementation((config: { url: string }) => {
      if (!config.url.endsWith('/oauth2/token')) return reply(config);
      issued += 1;
      return of({ data: { access_token: `token-${issued}`, expires_in: 10_800 } });
    });
    const http = Object.assign(new HttpService(), { request });
    client = new NaverOrderClient(http, new NaverAuthService(http));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    process.env = { ...envBefore };
  });

  describe('조회 파라미터', () => {
    it('조회 창의 끝과 moreSequence 를 그대로 싣고, 없으면 넣지 않는다', async () => {
      await client.getLastChangedStatuses({
        lastChangedFrom: '2026-08-19T00:00:00.000+09:00',
        lastChangedTo: '2026-08-19T06:00:00.000+09:00',
        moreSequence: '17',
      });
      await client.getLastChangedStatuses({ lastChangedFrom: '2026-08-19T00:00:00.000+09:00' });

      expect(calls()[0].params).toEqual({
        lastChangedFrom: '2026-08-19T00:00:00.000+09:00',
        lastChangedTo: '2026-08-19T06:00:00.000+09:00',
        moreSequence: '17',
        limitCount: 300,
      });
      expect(calls()[1].params).toEqual({ lastChangedFrom: '2026-08-19T00:00:00.000+09:00', limitCount: 300 });
    });

    // 2024-10-10 부터 상품주문 하나 안에서 일부 수량만 취소할 수 있다. 이 플래그 없이 조회하면
    // `currentClaim` 이 오지 않아 일부 수량 취소를 못 보고 원래 수량 그대로 출고한다 (discussions/1773).
    it('상세·조건 조회에 quantityClaimCompatibility: true 를 싣는다', async () => {
      await client.getOrderDetails(['1']);
      await client.queryProductOrders({ from: '2026-08-19T00:00:00.000Z', rangeType: 'PAYED_DATETIME' });

      expect(calls()[0].data).toEqual({ productOrderIds: ['1'], quantityClaimCompatibility: true });
      expect(calls()[1].params).toMatchObject({ rangeType: 'PAYED_DATETIME', quantityClaimCompatibility: true });
    });
  });

  describe('토큰', () => {
    it('한 번 받은 토큰을 다시 쓰고, 동시에 불러도 한 번만 받는다', async () => {
      await Promise.all([client.getOrderDetails(['1']), client.getOrderDetails(['2'])]);
      await client.getOrderDetails(['3']);

      expect(issued).toBe(1);
      expect(calls().map((config) => config.headers.Authorization)).toEqual(Array(3).fill('Bearer token-1'));
    });

    it('만료되기 전에 새로 받는다', async () => {
      jest.useFakeTimers({ now: 0, doNotFake: ['nextTick', 'setImmediate'] });
      await client.getOrderDetails(['1']);
      jest.setSystemTime((10_800 - 5 * 60) * 1000);
      await client.getOrderDetails(['1']);
      expect(issued).toBe(2);
    });

    it('401 이면 토큰을 새로 받아 한 번만 다시 보낸다', async () => {
      reply.mockReturnValueOnce(httpError(401));
      await client.getOrderDetails(['1']);
      expect(calls().map((config) => config.headers.Authorization)).toEqual(['Bearer token-1', 'Bearer token-2']);

      reply.mockImplementation(() => httpError(401));
      await expect(client.getOrderDetails(['1'])).rejects.toMatchObject({ status: 401 });
      expect(calls()).toHaveLength(4);
    });

    it('자리표시 시크릿이면 네이버를 부르지 않고 실패한다', async () => {
      process.env.NAVER_CLIENT_SECRET = '1';
      await expect(client.getOrderDetails(['1'])).rejects.toThrow('NAVER_CLIENT_SECRET');
      expect(request).not.toHaveBeenCalled();
    });
  });

  describe('읽기 전용', () => {
    beforeEach(() => {
      process.env.NAVER_READ_ONLY = 'true';
    });

    it('조회는 POST 여도 보낸다', async () => {
      await client.getOrderDetails(['1']);
      await client.getProductOrderIdsByOrderId('1');
      expect(calls()).toHaveLength(2);
    });

    it('쓰기는 보내기 전에 막는다', async () => {
      const dispatch = {
        productOrderId: '1',
        deliveryMethod: 'DELIVERY' as const,
        deliveryCompanyCode: 'HANJIN' as const,
        trackingNumber: '123',
        dispatchDate: new Date(Date.now() - 1000).toISOString(),
      };
      await expect(client.confirmOrders(['1'])).rejects.toThrow('NAVER_READ_ONLY');
      await expect(client.dispatchOrders([dispatch])).rejects.toThrow('NAVER_READ_ONLY');
      expect(calls()).toHaveLength(0);
    });
  });

  describe('실패', () => {
    it('429 는 쉬었다가 다시 보내고, 계속되면 그 상태로 실패한다', async () => {
      reply.mockReturnValueOnce(httpError(429));
      await expect(client.getOrderDetails(['1'])).resolves.toEqual({ data: [] });

      reply.mockImplementation(() => httpError(429));
      await expect(client.getOrderDetails(['1'])).rejects.toMatchObject({ status: 429 });
      expect(calls()).toHaveLength(5);
    });

    it('네이버의 코드·문구를 메시지에 싣고, 토큰은 오류에 남기지 않는다', async () => {
      reply.mockReturnValue(httpError(400, { code: '4000', message: '날짜 포맷을 확인해주세요.', traceId: 'tr-1' }));
      const error = await client.getOrderDetails(['1']).catch((e: unknown) => e);

      expect(error).toMatchObject({
        message: '네이버 400: POST /pay-order/seller/product-orders/query — 4000 날짜 포맷을 확인해주세요. tr-1',
        response: { status: 400, data: { code: '4000' } },
      });
      expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain('secret-token');
    });

    it('한도는 주소 안의 번호와 무관하게 같은 API 로 센다', async () => {
      await client.getProductOrderIdsByOrderId('2026081900000');
      expect(naverThrottle.acquire).toHaveBeenLastCalledWith('GET /pay-order/seller/orders/:id/product-order-ids');
    });
  });
});
