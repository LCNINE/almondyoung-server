import { Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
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

  /** 출고주문 항목들이 모두 이 주문의 것인가(없는 id 도 «아니다») */
  async itemsInOrder(tx: DbTx, salesOrderId: string, itemIds: string[]): Promise<boolean> {
    const ids = [...new Set(itemIds)];
    if (ids.length === 0) return true;
    const rows = await tx
      .select({ id: wmsTables.fulfillmentOrderItems.id })
      .from(wmsTables.fulfillmentOrderItems)
      .where(
        and(
          inArray(wmsTables.fulfillmentOrderItems.id, ids),
          eq(wmsTables.fulfillmentOrderItems.salesOrderId, salesOrderId),
        ),
      );
    return rows.length === ids.length;
  }

  /** 주문 라인이 이 주문의 것인가 */
  async lineInOrder(tx: DbTx, salesOrderId: string, salesOrderLineId: string): Promise<boolean> {
    const [row] = await tx
      .select({ id: wmsTables.salesOrderLines.id })
      .from(wmsTables.salesOrderLines)
      .where(
        and(
          eq(wmsTables.salesOrderLines.id, salesOrderLineId),
          eq(wmsTables.salesOrderLines.salesOrderId, salesOrderId),
        ),
      )
      .limit(1);
    return Boolean(row);
  }

  /** 상자가 이 주문의 것인가 — 줄이 이 주문의 출고주문 항목에 달렸거나, 이 주문의 출고주문을 위해 열린 상자 */
  async shipmentInOrder(tx: DbTx, salesOrderId: string, shipmentId: string): Promise<boolean> {
    const [byLine] = await tx
      .select({ id: wmsTables.shipmentLines.id })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .where(
        and(
          eq(wmsTables.shipmentLines.shipmentId, shipmentId),
          eq(wmsTables.fulfillmentOrderItems.salesOrderId, salesOrderId),
        ),
      )
      .limit(1);
    if (byLine) return true;
    const [byOpened] = await tx
      .select({ id: wmsTables.shipments.id })
      .from(wmsTables.shipments)
      .innerJoin(
        wmsTables.fulfillmentOrders,
        eq(wmsTables.fulfillmentOrders.id, wmsTables.shipments.openedForFulfillmentOrderId),
      )
      .where(and(eq(wmsTables.shipments.id, shipmentId), eq(wmsTables.fulfillmentOrders.salesOrderId, salesOrderId)))
      .limit(1);
    return Boolean(byOpened);
  }

  /** 상자들의 상태·버전 — 지문 재료. id 순으로 정렬한다 */
  async shipmentVersions(
    tx: DbTx,
    shipmentIds: string[],
  ): Promise<{ id: string; status: string; manifestVersion: number; reservationVersion: number }[]> {
    if (shipmentIds.length === 0) return [];
    const rows = await tx
      .select({
        id: wmsTables.shipments.id,
        status: wmsTables.shipments.status,
        manifestVersion: wmsTables.shipments.manifestVersion,
        reservationVersion: wmsTables.shipments.reservationVersion,
      })
      .from(wmsTables.shipments)
      .where(inArray(wmsTables.shipments.id, [...new Set(shipmentIds)]));
    return rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /** SKU 코드 — 효과 문구용. 없는 id 는 빠진다 */
  async skuCodes(tx: DbTx, skuIds: string[]): Promise<Map<string, string>> {
    const ids = [...new Set(skuIds)];
    if (ids.length === 0) return new Map();
    const rows = await tx
      .select({ id: wmsTables.skus.id, code: wmsTables.skus.code })
      .from(wmsTables.skus)
      .where(inArray(wmsTables.skus.id, ids));
    return new Map(rows.map((row) => [row.id, row.code]));
  }
}
