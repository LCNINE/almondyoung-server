import { OutboundTenant } from '@app/tenancy';
import { Inject, Injectable } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { firstValueFrom } from 'rxjs';
import { z } from 'zod';
import type { SalesChannel } from '@packages/event-contracts/streams';

/** 마켓은 팔았는데 core 에 아직 판매주문이 없는 수량. */
export type PendingMarketItem = { channelCode: SalesChannel; channelItemId: string; quantity: number };

const ResponseSchema = z.object({
  items: z.array(
    z.object({
      channelItemId: z.string().min(1),
      variantId: z.string().min(1),
      /** `null` 이면 보내지 않는다 — 0(품절)과 다르다. */
      quantity: z.number().int().nonnegative().nullable(),
      reason: z.string(),
    }),
  ),
});
export type MarketQuantity = z.infer<typeof ResponseSchema>['items'][number];

/**
 * 채널의 리스팅마다 마켓에 보낼 수량을 core 에 묻는다 (#1246). 재고 규칙은 core 가 정한다.
 * 실패도 틀린 응답도 던진다 — 빈 목록이나 0 으로 읽으면 품절을 놓치거나 멀쩡한 상품을 품절시킨다.
 */
@Injectable()
export class MarketQuantityClient {
  private readonly baseUrl: string;

  constructor(
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
    @Inject(OutboundTenant) private readonly outboundTenant: Pick<OutboundTenant, 'headers'>,
  ) {
    this.baseUrl = this.configService.get<string>('PIM_API_URL') || 'http://localhost:3001';
  }

  /** `pendingItems` 는 모든 마켓의 것이다 — 마켓끼리 같은 창고 재고를 나눠 쓴다. */
  async fetch(channelCode: SalesChannel, pendingItems: readonly PendingMarketItem[]): Promise<MarketQuantity[]> {
    const internalKey = this.configService.get<string>('CORE_INTERNAL_KEY');
    if (!internalKey) throw new Error('CORE_INTERNAL_KEY 가 설정되지 않아 마켓에 보낼 수량을 조회할 수 없다.');
    const response = await firstValueFrom(
      this.httpService.post<unknown>(
        `${this.baseUrl}/internal/channel-listings/market-quantities`,
        { channelCode, pendingItems },
        { headers: { Authorization: `Bearer ${internalKey}`, ...this.outboundTenant.headers() }, timeout: 30_000 },
      ),
    );
    const parsed = ResponseSchema.safeParse(response.data);
    if (!parsed.success) throw new Error(`core 마켓 수량 응답 모양이 틀리다: ${parsed.error.message}`);
    return parsed.data.items;
  }
}
