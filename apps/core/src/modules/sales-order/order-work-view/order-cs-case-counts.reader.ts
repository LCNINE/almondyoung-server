import { Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';

const B = wmsTables.businessLinks;

/** 목록 한 쪽에 걸린 CS 사례 수. 링크 방향이 어느 쪽이든 같은 사례는 한 번만 센다. */
@Injectable()
export class OrderCsCaseCountsReader {
  constructor(@InjectTypedDb<typeof wmsSchema>() private readonly db: DbService<typeof wmsSchema>) {}

  async forOrders(salesOrderIds: string[]): Promise<Record<string, number>> {
    const ids = [...new Set(salesOrderIds)];
    if (ids.length === 0) return {};

    const orderId = sql<string>`case when ${B.sourceType} = 'sales_order' then ${B.sourceId} else ${B.targetId} end`;
    const caseId = sql<string>`case when ${B.sourceType} = 'cs_case' then ${B.sourceId} else ${B.targetId} end`;
    const rows = await this.db.run(async (tx) => {
      const found = await tx
        .select({ orderId, count: sql<number>`count(distinct ${caseId})::int` })
        .from(B)
        .where(
          or(
            and(eq(B.sourceType, 'sales_order'), inArray(B.sourceId, ids), eq(B.targetType, 'cs_case')),
            and(eq(B.sourceType, 'cs_case'), eq(B.targetType, 'sales_order'), inArray(B.targetId, ids)),
          ),
        )
        .groupBy(orderId);

      return found;
    });

    return Object.fromEntries(rows.map((row) => [row.orderId, row.count]));
  }
}
