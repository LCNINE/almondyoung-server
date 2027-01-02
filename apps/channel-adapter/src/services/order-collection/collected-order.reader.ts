import { Injectable } from '@nestjs/common';
import type { SalesChannel } from '@packages/event-contracts/streams';
import { MarketStockRepository } from '../market-stock/market-stock.repository';
import { PollingChangeHashService } from '../polling-change-hash.service';

/** 주문 전체 취소 관측의 `eventKey`. */
export const ORDER_CANCELLED_KEY = 'cancelled';

/** core 로 낸 관측의 기록(`polling_change_hashes`). 오케스트레이터가 이벤트 적재와 같은 트랜잭션에서 남긴다. */
export const ORDER_LIFECYCLE_RESOURCE = 'order_lifecycle';

export function lifecycleResourceIdOf(externalOrderId: string, eventKey: string): string {
  return `${externalOrderId}:${eventKey}`;
}

/** 채널 주문을 우리가 어디까지 처리했는지 — source 가 채널을 다시 부를지 정하는 근거다. */
@Injectable()
export class CollectedOrderReader {
  constructor(
    private readonly repository: MarketStockRepository,
    private readonly observed: PollingChangeHashService,
  ) {}

  collectedOrderIds(channel: SalesChannel, externalOrderIds: readonly string[]): Promise<Set<string>> {
    return this.repository.collectedOrderIds(channel, externalOrderIds);
  }

  /** 주문 전체 취소를 이미 core 로 낸 주문. */
  async cancelledOrderIds(channel: SalesChannel, externalOrderIds: readonly string[]): Promise<Set<string>> {
    const cancelled = new Set<string>();
    for (const externalOrderId of externalOrderIds) {
      const resourceId = lifecycleResourceIdOf(externalOrderId, ORDER_CANCELLED_KEY);
      if (await this.observed.getStoredHash(channel, ORDER_LIFECYCLE_RESOURCE, resourceId)) {
        cancelled.add(externalOrderId);
      }
    }
    return cancelled;
  }
}
