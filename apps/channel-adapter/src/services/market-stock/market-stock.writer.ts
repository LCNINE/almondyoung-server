import type { MarketStockItem } from '../../types';
import type { MarketChannel } from './market-channels';
import type { PlannedSend } from './market-stock.plan';

export type StockSend = { channelItemId: string; quantity: number };
/** `reason` 은 채널 노출 관리 화면에 그대로 보인다. */
export type Unsendable = { channelItemId: string; reason: string };
export type PreparedWrite = { sends: StockSend[] };
/** rejected = 그 상품만, unavailable = 채널 전체, paused = 부르지 않았다 */
export type StockFailureKind = 'rejected' | 'unavailable' | 'paused';

/** 채널마다 다른 것만 — DB 를 모른다. 순서와 기록은 `MarketStockSender` 가 맡는다. */
export interface MarketStockWriter {
  readonly channel: MarketChannel;
  /** 거절 뒤 다음 묶음까지 쉬는 시간. */
  readonly restAfterRejectionMs: number;
  /** 한 번에 읽고 쓰는 단위로 나눈다. `key` 는 `prepare` 에 넘기고 로그에 남긴다. */
  batches(
    plan: readonly PlannedSend[],
    items: ReadonlyMap<string, MarketStockItem>,
  ): { batches: { key: string; sends: StockSend[] }[]; unsendable: Unsendable[] };
  prepare(key: string, sends: readonly StockSend[]): Promise<{ write: PreparedWrite; unsupported: Unsendable[] }>;
  /** `write.sends` 는 `prepare` 가 준 것에서 걸러 낸 것일 수 있다. */
  write(write: PreparedWrite): Promise<void>;
  failureKind(error: unknown): StockFailureKind;
}
