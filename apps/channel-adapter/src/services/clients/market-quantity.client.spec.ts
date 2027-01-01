import { outboundTenantForTesting } from '@app/tenancy';
import type { HttpService } from '@nestjs/axios';
import type { ConfigService } from '@nestjs/config';
import { of, throwError } from 'rxjs';
import { MarketQuantityClient } from './market-quantity.client';

const pendingItems = [{ channelCode: 'coupang' as const, channelItemId: 'c1', quantity: 2 }];

function setup(answer: unknown, env: Record<string, string> = { CORE_INTERNAL_KEY: 'k', PIM_API_URL: 'http://core' }) {
  const post = jest.fn((_url: string, _body: unknown, _config?: unknown) =>
    answer instanceof Error ? throwError(() => answer) : of({ data: answer }),
  );
  const client = new MarketQuantityClient(
    { post } as unknown as HttpService,
    { get: (key: string) => env[key] } as unknown as ConfigService,
    outboundTenantForTesting(),
  );
  return { client, post };
}

describe('MarketQuantityClient', () => {
  const items = [
    { channelItemId: 'n1', variantId: 'v1', quantity: 3, reason: 'SELLABLE' },
    { channelItemId: 'n2', variantId: 'v2', quantity: null, reason: 'MATCHING_MISSING' },
  ];

  it('다른 채널이 판 수량까지 실어 묻고 «보내지 않음»(null)을 그대로 돌려준다', async () => {
    const { client, post } = setup({ items });

    await expect(client.fetch('naver', pendingItems)).resolves.toEqual(items);

    expect(post).toHaveBeenCalledWith(
      'http://core/internal/channel-listings/market-quantities',
      { channelCode: 'naver', pendingItems },
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer k' }) }),
    );
  });

  it.each([
    ['목록이 없음', {}],
    ['본문이 비었음', undefined],
    ['수량 칸이 빠짐', { items: [{ channelItemId: 'n1', variantId: 'v1', reason: 'SELLABLE' }] }],
    ['수량이 음수', { items: [{ ...items[0], quantity: -1 }] }],
  ])('응답 모양이 틀리면 던진다: %s', async (_name, answer) => {
    await expect(setup(answer).client.fetch('naver', [])).rejects.toThrow('응답');
  });

  it('HTTP 오류와 내부 키 없음은 던진다 — 빈 목록으로 읽으면 품절을 놓친다', async () => {
    await expect(setup(new Error('502')).client.fetch('naver', [])).rejects.toThrow('502');
    await expect(setup({ items }, {}).client.fetch('naver', [])).rejects.toThrow('CORE_INTERNAL_KEY');
  });
});
