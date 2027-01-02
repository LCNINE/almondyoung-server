import type { UnsettledLine } from '../market-stock.repository';

/** 단위 스펙용 저장소 — `MarketStockRepository` 중 추적기가 쓰는 만큼만, 한 채널로 흉내 낸다. */
export class InMemoryMarketStock {
  readonly lines = new Map<string, UnsettledLine[]>();
  readonly resend = new Set<string>();
  readonly parents = new Map<string, string>();

  /** `mappings` 의 키는 `채널:주문번호` 다(`wms_order_mappings`). */
  constructor(private readonly mappings: ReadonlyMap<string, unknown> = new Map()) {}

  async unsettledLines(_channel: string, externalOrderIds?: readonly string[]): Promise<Map<string, UnsettledLine[]>> {
    return new Map([...this.lines].filter(([id]) => !externalOrderIds || externalOrderIds.includes(id)));
  }

  async replaceUnsettled(_channel: string, externalOrderId: string, lines: readonly UnsettledLine[]): Promise<void> {
    if (lines.length === 0) this.lines.delete(externalOrderId);
    else this.lines.set(externalOrderId, [...lines]);
  }

  async deleteUnsettled(_channel: string, externalOrderIds: readonly string[]): Promise<void> {
    for (const id of externalOrderIds) this.lines.delete(id);
  }

  async collectedOrderIds(channel: string, externalOrderIds: readonly string[]): Promise<Set<string>> {
    return new Set(externalOrderIds.filter((id) => this.mappings.has(`${channel}:${id}`)));
  }

  async rememberParents(_channel: string, parents: ReadonlyMap<string, string>): Promise<void> {
    for (const [channelItemId, parent] of parents) this.parents.set(channelItemId, parent);
  }

  async requestResend(_channel: string, channelItemIds: readonly string[]): Promise<void> {
    for (const id of channelItemIds) this.resend.add(id);
  }
}
