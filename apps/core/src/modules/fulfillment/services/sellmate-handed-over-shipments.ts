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
import { and, eq, inArray, isNotNull, isNull, notInArray, or, sql, SQL } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { coreAddedLineSql } from '../../sales-order/lines/core-added-line';
import { inChunks } from './in-chunks';
import { WAYBILL_TERMINAL_STATUSES } from '../waybill/waybill.constants';

// 상자 확정·출고 준비 리더와 같은 꼴 — 판매주문 줄은 소문자 uuid 꼴만 기본키로 찾는다
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function loadSellmateShipmentIds(trx: DbTx, shipmentIds: readonly string[]): Promise<Set<string>> {
  return new Set((await loadSellmateLines(trx, shipmentIds)).map((line) => line.shipmentId));
}

/**
 * 셀메이트 발송파일로 송장이 올라간 주문의 줄이 든 상자 — 셀메이트가 이미 내보낸 주문이라 WMS 가 새 송장을 내지 않는다.
 * 줄 판정은 위와 같다(core 가 더한 줄은 앱이 보낸다). 여러 주문이 섞인 상자는 하나라도 걸리면 상자 전체다.
 */
export async function loadSellmateUploadedShipmentIds(trx: DbTx, shipmentIds: readonly string[]): Promise<Set<string>> {
  return new Set((await loadSellmateLines(trx, shipmentIds, 'uploaded')).map((line) => line.shipmentId));
}

/** 셀메이트 송장 적용(배타)과 WMS 새 송장(공유)이 같은 키로 줄 선다 — 적용이 판정하는 동안 발급이 끼어들지 않게 */
export const SELLMATE_WAYBILL_APPLY_LOCK = 'sellmate_waybill.apply';

export async function lockSellmateWaybillApplyShared(trx: DbTx): Promise<void> {
  await trx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtext(${SELLMATE_WAYBILL_APPLY_LOCK}))`);
}

/**
 * 셀메이트 적용의 대칭 판정 — 주어진 판매주문 가운데 살아 있는 WMS 송장(대기 포함)이 붙은 상자에 그 주문의 줄이 든 주문.
 * 상자 판정과 같이 core 가 더한 줄만 든 상자는 세지 않는다(그 상자는 앱이 보낸다).
 */
export async function loadOrdersWithActiveWmsWaybill(
  trx: DbTx,
  salesOrderIds: readonly string[],
): Promise<Set<string>> {
  if (salesOrderIds.length === 0) return new Set();
  const rows = await trx
    .selectDistinct({
      salesOrderId: wmsTables.fulfillmentOrders.salesOrderId,
      salesOrderLineId: wmsTables.fulfillmentOrderItems.salesOrderLineId,
    })
    .from(wmsTables.waybills)
    .innerJoin(wmsTables.shipmentLines, eq(wmsTables.shipmentLines.shipmentId, wmsTables.waybills.shipmentId))
    .innerJoin(
      wmsTables.fulfillmentOrderItems,
      eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
    )
    .innerJoin(
      wmsTables.fulfillmentOrders,
      eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
    )
    .where(
      and(
        inArray(wmsTables.fulfillmentOrders.salesOrderId, [...new Set(salesOrderIds)]),
        notInArray(wmsTables.waybills.status, [...WAYBILL_TERMINAL_STATUSES]),
      ),
    );
  const coreAdded = await loadCoreAddedLineIds(
    trx,
    rows.map((row) => row.salesOrderLineId),
  );
  return new Set(
    rows.flatMap(({ salesOrderId, salesOrderLineId }) =>
      salesOrderId !== null && !(salesOrderLineId !== null && coreAdded.has(salesOrderLineId)) ? [salesOrderId] : [],
    ),
  );
}

/** 앱이 보내지 않는 상자 — T 에 넘긴 주문이거나 셀메이트 송장이 올라간 주문. 발급·배치 후보·상자 확정이 본다. */
export async function loadNotOursShipmentIds(trx: DbTx, shipmentIds: readonly string[]): Promise<Set<string>> {
  const [handedOver, uploaded] = [
    await loadSellmateShipmentIds(trx, shipmentIds),
    await loadSellmateUploadedShipmentIds(trx, shipmentIds),
  ];
  return new Set([...handedOver, ...uploaded]);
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

/**
 * 셀메이트 주문 집합 — handed_over: T 에 넘긴 주문(드레인), uploaded: 셀메이트 발송파일로 송장이 올라간 주문(일일 운영).
 * 둘 다 «셀메이트가 실물을 내보낸 주문»이고 줄 판정(core 가 더한 줄 제외)은 같다. 무효가 된 업로드 송장은 세지 않는다.
 */
type SellmateOrderSet = 'handed_over' | 'uploaded';

function markedOrders(trx: DbTx, set: SellmateOrderSet) {
  return set === 'handed_over'
    ? trx.select({ id: wmsTables.sellmateHandedOverOrders.salesOrderId }).from(wmsTables.sellmateHandedOverOrders)
    : trx
        .select({ id: wmsTables.sellmateWaybills.salesOrderId })
        .from(wmsTables.sellmateWaybills)
        .where(isNull(wmsTables.sellmateWaybills.voidedAt));
}

async function loadSellmateLines(
  trx: DbTx,
  shipmentIds: readonly string[],
  set: SellmateOrderSet = 'handed_over',
): Promise<Array<{ lineId: string; shipmentId: string }>> {
  const lines: Array<{ lineId: string; shipmentId: string }> = [];
  for (const chunk of inChunks(shipmentIds, SHIPMENT_ID_CHUNK)) {
    lines.push(...(await loadSellmateLinesOf(trx, chunk, set)));
  }
  return lines;
}

async function loadSellmateLinesOf(
  trx: DbTx,
  shipmentIds: readonly string[],
  set: SellmateOrderSet,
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
    .where(
      and(
        inArray(wmsTables.shipmentLines.shipmentId, [...shipmentIds]),
        inArray(wmsTables.fulfillmentOrders.salesOrderId, markedOrders(trx, set)),
      ),
    );

  if (candidates.length === 0) {
    return [];
  }

  const coreAddedLineIds = await loadCoreAddedLineIds(
    trx,
    candidates.map(({ salesOrderLineId }) => salesOrderLineId),
  );

  return candidates.flatMap(({ lineId, shipmentId, salesOrderLineId }) =>
    salesOrderLineId !== null && coreAddedLineIds.has(salesOrderLineId) ? [] : [{ lineId, shipmentId }],
  );
}

/** 판매주문 줄 참조 가운데 core 가 더한 줄(교환·보낼 것 더하기)의 id — 그 줄은 앱이 보낸다 */
async function loadCoreAddedLineIds(trx: DbTx, refs: ReadonlyArray<string | null>): Promise<Set<string>> {
  // 출고 품목의 판매주문 줄 참조는 문자열이라 조인하면 인덱스를 못 쓴다 — 기본키로 따로 찾는다
  const lineIds = [...new Set(refs.flatMap((ref) => (ref && UUID.test(ref) ? [ref] : [])))];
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
  return new Set(coreAddedRows.map((row) => row.id));
}
