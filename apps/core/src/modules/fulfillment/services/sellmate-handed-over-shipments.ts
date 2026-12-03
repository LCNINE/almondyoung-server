/**
 * 셀메이트 상자 판정(#1412) — 컷오버 드레인 동안 셀메이트가 끝까지 내보내는 주문의 상자를 앱 출고 경로에서 뗀다.
 *
 * 경계는 «셀메이트에 넘긴 주문» 집합(`sellmate_handed_over_orders`, T 에 `evening-reconcile init` 이 한 번 쓴다)이다.
 * 시각으로 자르지 않는다 — 마지막 수집과 T 사이 주문, T 뒤 입금된 주문이 틀린다(2026-11-17 결정).
 *
 * 셀메이트 줄 = 넘긴 판매주문의 FO 에 속하고, 판매주문 줄이 core 가 더한 줄(교환·보낼 것 더하기)이 아닌 줄.
 * 교환품·더한 줄은 같은 판매주문에 붙지만 앱이 보낸다. 판매주문 줄 참조가 비었거나 uuid 꼴이 아니면 셀메이트 줄로 본다(이중 출고보다 늦은 출고가 낫다).
 * 셀메이트 상자 = 셀메이트 줄이 하나라도 든 상자.
 *
 * 수명: 드레인 끝에 #1243 이 그 상자들을 닫으면 결과가 늘 비어 할 일이 없어진다. 2단계 정리 때 뺀다.
 */
import { and, eq, inArray, isNotNull, or, sql, SQL } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { coreAddedLineSql } from '../../sales-order/lines/core-added-line';
import { inChunks } from './in-chunks';

// 상자 확정·출고 준비 리더와 같은 꼴 — 판매주문 줄은 소문자 uuid 꼴만 기본키로 찾는다
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function loadSellmateShipmentIds(trx: DbTx, shipmentIds: readonly string[]): Promise<Set<string>> {
  return new Set((await loadSellmateLines(trx, shipmentIds)).map((line) => line.shipmentId));
}

/** 같은 판정을 줄 단위로 — 주어진 상자들의 줄 가운데 셀메이트 줄의 id. 재고 배정이 줄마다 «넘긴 주문인가»를 읽는다. */
export async function loadSellmateLineIds(trx: DbTx, shipmentIds: readonly string[]): Promise<Set<string>> {
  return new Set((await loadSellmateLines(trx, shipmentIds)).map((line) => line.lineId));
}

/**
 * 같은 판정을 SQL 술어로 — 목록 정렬(`allocationOrderSql`)이 줄마다 «넘긴 주문의 줄인가»를 쿼리 안에서 본다.
 * 위 `loadSellmateLinesOf` 와 뜻이 같아야 한다: 넘긴 판매주문의 FO 이고, 판매주문 줄 참조가 소문자 uuid 꼴이며 그 줄이
 * core 가 더한 줄이면 제외. 참조가 비었거나 uuid 꼴이 아니면 넘긴 줄이다. 두 정의는 `allocation-order.sql.integration.spec.ts` 가 견준다.
 * 별칭: item(fulfillment_order_items) · fo(fulfillment_orders).
 */
export function sellmateLineSql(aliases: { item: SQL; fo: SQL }): SQL {
  const { item, fo } = aliases;
  return sql`(EXISTS (
    SELECT 1 FROM sellmate_handed_over_orders handed_over WHERE handed_over.sales_order_id = ${fo}.sales_order_id
  ) AND NOT EXISTS (
    SELECT 1 FROM sales_order_lines core_added_line
     WHERE core_added_line.id = CASE
             WHEN ${item}.sales_order_line_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             THEN ${item}.sales_order_line_id::uuid
           END
       AND ${coreAddedLineSql(sql`core_added_line`)}
  ))`;
}

/**
 * 같은 판정을 출고주문 항목 단위로 — 주어진 항목 가운데 셀메이트 줄의 항목(줄이 없는 항목도 판정한다).
 * 순위 명령이 «넘긴 주문의 항목은 순위를 바꿀 수 없다»를 본다. 술어는 `sellmateLineSql` 하나다(core 가 더한 줄 제외 규칙 포함).
 */
export async function loadSellmateItemIds(trx: DbTx, itemIds: readonly string[]): Promise<Set<string>> {
  if (itemIds.length === 0) return new Set();
  // execute() 원시 결과 타이핑 — 이 저장소의 문서화된 캐스트
  const rows = (await trx.execute(sql`
    SELECT item.id
      FROM fulfillment_order_items item
      JOIN fulfillment_orders fo ON fo.id = item.fulfillment_order_id
     WHERE item.id IN (${sql.join(
       itemIds.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})
       AND ${sellmateLineSql({ item: sql`item`, fo: sql`fo` })}
  `)) as unknown as Array<{ id: string }>;
  return new Set(rows.map((row) => row.id));
}

/** 한 번에 IN (…) 에 넣는 상자 id 수 — 재고 배정 판정은 draft 상자 전부를 넘긴다. */
const SHIPMENT_ID_CHUNK = 10_000;

async function loadSellmateLines(
  trx: DbTx,
  shipmentIds: readonly string[],
): Promise<Array<{ lineId: string; shipmentId: string }>> {
  const lines: Array<{ lineId: string; shipmentId: string }> = [];
  for (const chunk of inChunks(shipmentIds, SHIPMENT_ID_CHUNK)) {
    lines.push(...(await loadSellmateLinesOf(trx, chunk)));
  }
  return lines;
}

async function loadSellmateLinesOf(
  trx: DbTx,
  shipmentIds: readonly string[],
): Promise<Array<{ lineId: string; shipmentId: string }>> {
  if (shipmentIds.length === 0) {
    return [];
  }

  const candidates = await trx
    .select({
      lineId: wmsTables.shipmentLines.id,
      shipmentId: wmsTables.shipmentLines.shipmentId,
      salesOrderLineId: wmsTables.fulfillmentOrderItems.salesOrderLineId,
    })
    .from(wmsTables.shipmentLines)
    .innerJoin(
      wmsTables.fulfillmentOrderItems,
      eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
    )
    .innerJoin(
      wmsTables.fulfillmentOrders,
      eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
    )
    .innerJoin(
      wmsTables.sellmateHandedOverOrders,
      eq(wmsTables.sellmateHandedOverOrders.salesOrderId, wmsTables.fulfillmentOrders.salesOrderId),
    )
    .where(inArray(wmsTables.shipmentLines.shipmentId, [...shipmentIds]));

  if (candidates.length === 0) {
    return [];
  }

  // 출고 품목의 판매주문 줄 참조는 문자열이라 조인하면 인덱스를 못 쓴다 — 기본키로 따로 찾는다
  const lineIds = [
    ...new Set(
      candidates.flatMap(({ salesOrderLineId }) =>
        salesOrderLineId && UUID.test(salesOrderLineId) ? [salesOrderLineId] : [],
      ),
    ),
  ];
  const coreAddedRows =
    lineIds.length === 0
      ? []
      : await trx
          .select({ id: wmsTables.salesOrderLines.id })
          .from(wmsTables.salesOrderLines)
          .where(
            and(
              inArray(wmsTables.salesOrderLines.id, lineIds),
              or(
                isNotNull(wmsTables.salesOrderLines.exchangeReturnLineId),
                isNotNull(wmsTables.salesOrderLines.extraSendReason),
              ),
            ),
          );
  const coreAddedLineIds = new Set(coreAddedRows.map((row) => row.id));

  return candidates.flatMap(({ lineId, shipmentId, salesOrderLineId }) =>
    salesOrderLineId !== null && coreAddedLineIds.has(salesOrderLineId) ? [] : [{ lineId, shipmentId }],
  );
}
