import { Injectable } from '@nestjs/common';
import { InjectTypedDb } from '@app/db/decorators';
import { DbService } from '@app/db';
import { and, eq, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import { analyticsSchema, factCustomerOrders, factWalletRefunds } from '../../../schema';
import { kstWallClock } from '../../../shared/sql-time';
import type { CustomerOrderRow } from '../domain/customer-purchase-metrics';

/**
 * 취소되지 않은 고객 주문과 그 결제에 붙은 성공 환불 합계를 읽는다.
 * 환불은 조회할 때 결제 intent 로 붙이므로, 환불 이벤트가 주문보다 먼저 와도 결과가 같다.
 * 주문에 붙지 않는 intent(멤버십 결제 등)의 환불은 붙을 주문이 없어 빠진다.
 */
@Injectable()
export class CustomerPurchaseReader {
  constructor(
    @InjectTypedDb<typeof analyticsSchema>()
    private readonly dbService: DbService<typeof analyticsSchema>,
  ) {}

  loadOrderRows(): Promise<CustomerOrderRow[]> {
    return this.load(isNotNull(factCustomerOrders.customerId));
  }

  loadOrderRowsFor(userId: string): Promise<CustomerOrderRow[]> {
    return this.load(eq(factCustomerOrders.customerId, userId));
  }

  private async load(customerFilter: SQL): Promise<CustomerOrderRow[]> {
    const db = this.dbService.db;
    const refundTotals = db
      .select({
        intentId: factWalletRefunds.intentId,
        refundedAmount: sql<number>`sum(${factWalletRefunds.amount})`.as('refunded_amount'),
      })
      .from(factWalletRefunds)
      .groupBy(factWalletRefunds.intentId)
      .as('refund_totals');

    const rows = await db
      .select({
        customerId: factCustomerOrders.customerId,
        orderedOnKst: sql<string>`to_char(${kstWallClock(factCustomerOrders.orderedAt)}, 'YYYY-MM-DD')`,
        originalAmount: factCustomerOrders.originalAmount,
        refundedAmount: sql<string>`coalesce(${refundTotals.refundedAmount}, 0)`,
      })
      .from(factCustomerOrders)
      .leftJoin(refundTotals, eq(refundTotals.intentId, factCustomerOrders.walletIntentId))
      .where(and(customerFilter, isNull(factCustomerOrders.cancelledAt)));

    return rows.flatMap((row) =>
      row.customerId === null
        ? []
        : [
            {
              customerId: row.customerId,
              orderedOnKst: row.orderedOnKst,
              originalAmount: row.originalAmount,
              refundedAmount: Number(row.refundedAmount),
            },
          ],
    );
  }
}
