import { of } from 'rxjs';
import { PaymentClientService } from './payment-client.service';

describe('PaymentClientService.refundByIntent', () => {
  function createService() {
    const httpService = {
      post: jest
        .fn()
        .mockReturnValue(of({ data: { intentId: 'i1', refunds: [{ id: 'r1', amount: 9900, status: 'SUCCEEDED' }] } })),
    };
    const configService = {
      get: jest.fn((key: string, fallback?: string) =>
        key === 'WALLET_API_URL' ? 'http://wallet' : key === 'WALLET_API_KEY' ? 'test-key' : fallback,
      ),
    };
    const service = new PaymentClientService(httpService as never, configService as never);
    return { service, httpService };
  }

  it('환불 바디에 구독료 환불 종류를 싣고 사유 코드는 그대로 둔다', async () => {
    const { service, httpService } = createService();

    await service.refundByIntent('i1', 9900, 'NOT_USING');

    expect(httpService.post).toHaveBeenCalledWith(
      'http://wallet/v1/payment-intents/i1/refund',
      expect.objectContaining({ kind: 'SUBSCRIPTION_FEE', reasonCode: 'NOT_USING', allowMembershipRefund: true }),
      expect.anything(),
    );
  });
});

describe('PaymentClientService.recordSettledManualRefund', () => {
  function createService(
    data: unknown = { recorded: true, refunds: [{ id: 'r1', amount: 9900, status: 'SUCCEEDED' }] },
  ) {
    const httpService = { post: jest.fn().mockReturnValue(of({ data })) };
    const configService = {
      get: jest.fn((key: string, fallback?: string) =>
        key === 'WALLET_API_URL' ? 'http://wallet' : key === 'WALLET_API_KEY' ? 'test-key' : fallback,
      ),
    };
    const service = new PaymentClientService(httpService as never, configService as never);

    return { service, httpService };
  }

  it('계약 id 를 reference 로 보내고 호출마다 새 Idempotency-Key 를 싣는다', async () => {
    const { service, httpService } = createService();

    const result = await service.recordSettledManualRefund('i1', 9900, 'contract-1');
    await service.recordSettledManualRefund('i1', 9900, 'contract-1');

    expect(httpService.post).toHaveBeenCalledWith(
      'http://wallet/v1/payment-intents/i1/refund/manual-settled',
      { amount: 9900, reference: 'contract-1' },
      {
        headers: {
          Authorization: 'Bearer test-key',
          'Content-Type': 'application/json',
          'Idempotency-Key': expect.any(String),
        },
      },
    );
    const keys = httpService.post.mock.calls.map(
      (call: unknown[]) => (call[2] as { headers: Record<string, string> }).headers['Idempotency-Key'],
    );
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[1]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[0]).not.toBe(keys[1]);
    expect(result).toEqual({ recorded: true });
  });

  it('wallet 이 기록하지 않았다고 답하면 recorded false', async () => {
    const { service } = createService({ recorded: false, refunds: [] });

    await expect(service.recordSettledManualRefund('i1', 9900, 'contract-1')).resolves.toEqual({ recorded: false });
  });
});

describe('PaymentClientService.listWalletRefunds', () => {
  it('wallet 환불 목록을 그대로 돌려준다', async () => {
    const rows = [{ id: 'r1', status: 'PENDING', amount: 9900, reasonCode: 'X', execution: 'MANUAL' }];
    const httpService = { get: jest.fn().mockReturnValue(of({ data: rows })) };
    const configService = {
      get: jest.fn((key: string, fallback?: string) =>
        key === 'WALLET_API_URL' ? 'http://wallet' : key === 'WALLET_API_KEY' ? 'test-key' : fallback,
      ),
    };
    const service = new PaymentClientService(httpService as never, configService as never);

    await expect(service.listWalletRefunds('i1')).resolves.toEqual(rows);
    expect(httpService.get).toHaveBeenCalledWith('http://wallet/v1/payment-intents/i1/refunds', {
      headers: { Authorization: 'Bearer test-key' },
    });
  });
});
