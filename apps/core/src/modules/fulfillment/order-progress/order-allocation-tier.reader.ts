import { Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { CombinedAllocationTier, combinedTierOf } from '../allocation-tier/combined-tier';
import type { AllocationTier } from '../stock-allocation/allocate';

export type OrderAllocationTier = {
  /** 순위 명령의 대상(판매주문 하나에 출고주문은 많아야 하나) */
  fulfillmentOrderId: string;
  /** 살아 있는 항목의 순위 — 모두 같으면 그 값, 갈리면 mixed. 살아 있는 항목이 없으면 null */
  allocationTier: CombinedAllocationTier | null;
};

/**
 * 정체 보드 줄의 재고 배정 순위 — 보류·후순위 주문이 보드에서 그렇게 보이고 거기서 풀 수 있게(설계 §8).
 * 판정 SQL 에 끼우지 않고, 쪽의 주문 묶음을 SQL 한 번으로 읽는다(N+1 없음).
 */
@Injectable()
export class OrderAllocationTierReader {
  constructor(@InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>) {}

  /** 출고주문이 없는 주문은 맵에 없다 */
  async forOrders(salesOrderIds: string[], tx?: DbTx): Promise<Map<string, OrderAllocationTier>> {
    if (salesOrderIds.length === 0) return new Map();
    return this.dbService.run(async (trx) => {
      const fo = wmsTables.fulfillmentOrders;
      const items = wmsTables.fulfillmentOrderItems;
      const rows = await trx
        .selectDistinct({
          salesOrderId: sql<string>`${fo.salesOrderId}`,
          fulfillmentOrderId: fo.id,
          tier: sql<AllocationTier | null>`${items.allocationTier}`,
        })
        .from(fo)
        .leftJoin(items, and(eq(items.fulfillmentOrderId, fo.id), sql`${items.qty} - ${items.canceledQty} > 0`))
        .where(inArray(fo.salesOrderId, salesOrderIds));

      const byOrder = new Map<string, { fulfillmentOrderId: string; tiers: AllocationTier[] }>();
      for (const row of rows) {
        const entry = byOrder.get(row.salesOrderId) ?? { fulfillmentOrderId: row.fulfillmentOrderId, tiers: [] };
        if (row.tier) entry.tiers.push(row.tier);
        byOrder.set(row.salesOrderId, entry);
      }
      return new Map(
        [...byOrder].map(([salesOrderId, entry]) => [
          salesOrderId,
          { fulfillmentOrderId: entry.fulfillmentOrderId, allocationTier: combinedTierOf(entry.tiers) },
        ]),
      );
    }, tx);
  }
}
