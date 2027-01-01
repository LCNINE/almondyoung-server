import { Injectable } from '@nestjs/common';
import { DbTx } from '../../inventory/schema/inventory.schema';
import { OrderAllocationTierReader } from './order-allocation-tier.reader';
import { OrderCsContext, OrderCsReader } from './order-cs.reader';
import { ListQuery, OrderProgressPage, OrderProgressReader } from './order-progress.reader';
import { OrderProgressSummary } from './order-progress.summary';
import { ReserveShortage, ReserveShortageReader } from './reserve-shortage.reader';

@Injectable()
export class OrderProgressService {
  constructor(
    private readonly reader: OrderProgressReader,
    private readonly shortageReader: ReserveShortageReader,
    private readonly csReader: OrderCsReader,
    private readonly tierReader: OrderAllocationTierReader,
  ) {}

  summary(): Promise<OrderProgressSummary> {
    return this.reader.summary(new Date());
  }

  /** 각 행에 연락처·상품·재고 배정 순위를, 예약 단계면 부족 품목·입고 예정도 싣는다 — 페이지 전체를 SQL 한 번씩으로(N+1 없음) */
  async listOrders(query: ListQuery, tx?: DbTx): Promise<OrderProgressPage> {
    const page = await this.reader.listOrders(query, new Date(), tx);
    const ids = page.items.map((i) => i.salesOrderId);
    const briefs = await this.csReader.briefs(ids, tx);
    const tiers = await this.tierReader.forOrders(ids, tx);
    const shortages =
      query.stage === 'reserve' ? await this.shortageReader.forOrders(ids, tx) : new Map<string, ReserveShortage>();
    return {
      ...page,
      items: page.items.map((i) => ({
        ...i,
        cs: briefs.get(i.salesOrderId) ?? null,
        shortage: shortages.get(i.salesOrderId) ?? null,
        allocationTier: tiers.get(i.salesOrderId)?.allocationTier ?? null,
        fulfillmentOrderId: tiers.get(i.salesOrderId)?.fulfillmentOrderId ?? null,
      })),
    };
  }

  /** 주문 하나의 부족 — 목록의 예약 단계와 같은 읽기라 두 화면의 값이 갈리지 않는다 */
  async reserveShortage(salesOrderId: string, tx?: DbTx): Promise<{ shortage: ReserveShortage | null }> {
    const shortages = await this.shortageReader.forOrders([salesOrderId], tx);
    return { shortage: shortages.get(salesOrderId) ?? null };
  }

  csContext(salesOrderId: string): Promise<OrderCsContext> {
    return this.csReader.context(salesOrderId);
  }
}
