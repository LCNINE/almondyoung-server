import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DbTx, wmsTables } from '../inventory/schema/inventory.schema';

/** 편집 대상이 그 주문 것인지와 지문 재료를 읽는다 — 편집 종류 공통. 관문의 트랜잭션 안에서만 부른다 */
@Injectable()
export class OrderEditTargetReader {
  /** 주문 상태와 그 출고주문 id(주문당 0..1). 주문이 없으면 null */
  async orderState(
    tx: DbTx,
    salesOrderId: string,
  ): Promise<{ status: string; fulfillmentOrderId: string | null } | null> {
    const [order] = await tx
      .select({ status: wmsTables.salesOrders.status })
      .from(wmsTables.salesOrders)
      .where(eq(wmsTables.salesOrders.id, salesOrderId))
      .limit(1);
    if (!order) return null;
    const [fulfillmentOrder] = await tx
      .select({ id: wmsTables.fulfillmentOrders.id })
      .from(wmsTables.fulfillmentOrders)
      .where(eq(wmsTables.fulfillmentOrders.salesOrderId, salesOrderId))
      .limit(1);
    return { status: order.status, fulfillmentOrderId: fulfillmentOrder?.id ?? null };
  }
}
