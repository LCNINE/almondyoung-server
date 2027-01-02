import { HttpService } from '@nestjs/axios';
import { throwError } from 'rxjs';
import { CoupangOrderClient } from './coupang-order.client.service';
import { coupangRateLimiter } from './coupang-rate-limiter';

describe('CoupangOrderClient', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.COUPANG_VENDOR_ID = 'A00000000';
    process.env.COUPANG_ACCESS_KEY = 'ak';
    process.env.COUPANG_SECRET_KEY = 'sk';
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

  it('주문번호 단건 조회의 실패는 상태 코드를 잃지 않는다 — 취소된 주문을 400 으로 가려낸다', async () => {
    const body = '{"code":400,"message":"해당 주문이 취소 또는 반품 되었습니다."}';
    const request = jest.fn().mockReturnValue(throwError(() => ({ response: { status: 400, data: body } })));
    const client = new CoupangOrderClient({ request } as unknown as HttpService);
    jest.spyOn(client['logger'], 'error').mockImplementation(() => undefined);

    await expect(client.getSingleOrderSheetByOrderId('200000000000000001')).rejects.toMatchObject({
      message: `쿠팡 발주서 단건 조회 (orderId) 실패: 쿠팡 400: ${body}`,
      status: 400,
    });
  });
});
