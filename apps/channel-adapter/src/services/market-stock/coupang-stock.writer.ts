import { Injectable } from '@nestjs/common';
import { isCoupangUnavailable } from '../../adapters/coupang/clients/coupang-base.client.service';
import { CoupangProductClient } from '../../adapters/coupang/clients/coupang-product.client.service';
import { CoupangPausedError } from '../../adapters/coupang/clients/coupang-rate-limiter';
import type { PlannedSend } from './market-stock.plan';
import type { MarketStockWriter, PreparedWrite, StockFailureKind, StockSend, Unsendable } from './market-stock.writer';

/** 쿠팡만 부른다 — DB 를 모른다. */
@Injectable()
export class CoupangStockWriter implements MarketStockWriter {
  readonly channel = 'coupang';
  /** 쿠팡은 짧은 시간에 오류가 몰리면 호출 전체를 막는다 — 주문 수집도 같이 멈춘다. */
  readonly restAfterRejectionMs = 2000;

  constructor(private readonly client: CoupangProductClient) {}

  /** 쿠팡은 옵션(vendorItemId) 하나씩만 받는다. */
  batches(plan: readonly PlannedSend[]) {
    const batches = plan.map(({ channelItemId, quantity }) => ({
      key: channelItemId,
      sends: [{ channelItemId, quantity }],
    }));
    const unsendable: Unsendable[] = [];
    return { batches, unsendable };
  }

  prepare(
    vendorItemId: string,
    sends: readonly StockSend[],
  ): Promise<{ write: PreparedWrite; unsupported: Unsendable[] }> {
    // id 가 주소에 그대로 실린다.
    if (/^\d+$/.test(vendorItemId)) return Promise.resolve({ write: { sends: [...sends] }, unsupported: [] });
    const unsupported = sends.map(({ channelItemId }) => ({ channelItemId, reason: '쿠팡 옵션 ID 가 아니다' }));
    return Promise.resolve({ write: { sends: [] }, unsupported });
  }

  async write({ sends }: PreparedWrite): Promise<void> {
    for (const { channelItemId, quantity } of sends) await this.client.updateStock(channelItemId, quantity);
  }

  failureKind(error: unknown): StockFailureKind {
    // 멈춤 오류는 상태 코드가 없어 장애로도 읽힌다 — 먼저 가른다.
    if (error instanceof CoupangPausedError) return 'paused';
    return isCoupangUnavailable(error) ? 'unavailable' : 'rejected';
  }
}
