import { sql, SQL } from 'drizzle-orm';
import { DbTx } from '../../inventory/schema/inventory.schema';
import { loadSellmateLineIds } from '../services/sellmate-handed-over-shipments';
import type { AllocationTier, DemandLine } from './allocate';

/**
 * 재고 배정 함수의 입력을 DB 에서 읽는다 (설계 §1).
 *
 * - **수요 줄**: `draft` 인 창고 상자 가운데 살아 있는 배치 작업 항목이 없는 상자의 줄.
 * - **고정분**: 그 키의 확정 예약 가운데 수요 줄에 붙지 않은 것 전부 — 작업에 들어간 상자의 몫이다.
 * - **나눌 재고** = ON_HAND 원장 합 − 고정분.
 *
 * 줄을 읽는 쿼리는 예약 테이블을 보지 않고 정렬도 하지 않는다 — 순서는 `allocate` 만 정한다(`allocation-purity.guard.spec.ts`).
 * 이 단계의 순위는 출고주문의 `stock_allocation` 에서 읽는다(`priority` 아니면 보통). 순위 칼럼과 줄 순서 칼럼은 2단계에 생긴다.
 */
export interface StockKey {
  warehouseId: string;
  skuId: string;
}

export interface AllocationInput extends StockKey {
  /** ON_HAND 원장 합 — `readWarehouseAvailability` 와 같은 범위(창고의 모든 위치) */
  onHand: number;
  /** 작업에 들어간 상자가 쥔 확정 예약 합 */
  pinnedQty: number;
  /** onHand − pinnedQty. 음수일 수 있다 — 0 으로 보는 것은 `allocate` 의 일이다 */
  freeQty: number;
  lines: DemandLine[];
}

interface DemandRow {
  line_id: string;
  shipment_id: string;
  fulfillment_order_item_id: string;
  sku_id: string;
  warehouse_id: string;
  qty: number | string;
  stock_allocation: string;
  discovered_at: Date | string;
}

interface TotalsRow {
  warehouse_id: string;
  sku_id: string;
  on_hand: number | string;
  reserved: number | string;
  demand_reserved: number | string;
}

function keyOf(warehouseId: string, skuId: string): string {
  return `${warehouseId}:${skuId}`;
}

function keyFilter(keys: readonly StockKey[] | undefined): SQL {
  if (!keys) return sql``;
  const pairs = keys.map((key) => sql`(${key.warehouseId}::uuid, ${key.skuId}::uuid)`);
  return sql`AND (shipment.warehouse_id, line.sku_id) IN (${sql.join(pairs, sql`, `)})`;
}

/** 수요 줄을 고르는 FROM·WHERE. 별칭: line(shipment_lines) · shipment · item · fo. */
function demandLinesSql(keys: readonly StockKey[] | undefined): SQL {
  return sql`
      FROM shipment_lines line
      JOIN shipments shipment ON shipment.id = line.shipment_id
      JOIN fulfillment_order_items item ON item.id = line.fulfillment_order_item_id
      JOIN fulfillment_orders fo ON fo.id = item.fulfillment_order_id
     WHERE shipment.status = 'draft'
       AND shipment.warehouse_id IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM outbound_batch_work_items work_item
          WHERE work_item.shipment_id = shipment.id
            AND work_item.status NOT IN ('excluded', 'completed')
       )
       ${keyFilter(keys)}`;
}

/**
 * `keys` 를 주면 그 키만, 안 주면 수요 줄이 하나라도 있는 모든 키. 수요 줄이 없는 키는 결과에 없다.
 * `lines` 의 순서는 보장하지 않는다.
 */
export async function readAllocationInputs(trx: DbTx, keys?: readonly StockKey[]): Promise<AllocationInput[]> {
  if (keys && keys.length === 0) return [];

  // execute() 원시 결과 타이핑 — warehouse-availability.ts 와 같은 문서화된 캐스트
  const demandRows = (await trx.execute(sql`
    SELECT line.id AS line_id,
           line.shipment_id,
           line.fulfillment_order_item_id,
           line.sku_id,
           shipment.warehouse_id,
           line.qty,
           fo.stock_allocation,
           COALESCE(
             (SELECT sales_order.created_at FROM sales_orders sales_order WHERE sales_order.id = fo.sales_order_id),
             fo.created_at
           ) AS discovered_at
    ${demandLinesSql(keys)}
  `)) as unknown as DemandRow[];
  if (demandRows.length === 0) return [];

  // 실물과 예약 합은 한 문장에서 읽는다 — 따로 읽으면 그 사이에 출고 소모가 커밋돼 torn read 가 난다.
  // 수요 줄에 붙은 예약 합은 키마다 다시 훑지 않고 한 번의 GROUP BY 로 낸다(키 × 줄이 되지 않게).
  const totalRows = (await trx.execute(sql`
    WITH demand AS (
      SELECT line.id AS line_id, shipment.warehouse_id, line.sku_id
      ${demandLinesSql(keys)}
    ),
    stock_key AS (
      SELECT DISTINCT warehouse_id, sku_id FROM demand
    ),
    demand_reserved AS (
      SELECT demand.warehouse_id, demand.sku_id, SUM(reservation.quantity) AS quantity
        FROM demand
        JOIN stock_reservations reservation
          ON reservation.shipment_line_id = demand.line_id
         AND reservation.status = 'confirmed'
       GROUP BY demand.warehouse_id, demand.sku_id
    )
    SELECT stock_key.warehouse_id,
           stock_key.sku_id,
           COALESCE((
             SELECT SUM(ledger.qty) FROM stock_ledgers ledger
              WHERE ledger.sku_id = stock_key.sku_id
                AND ledger.warehouse_id = stock_key.warehouse_id
                AND ledger.stock_state = 'ON_HAND'
           ), 0) AS on_hand,
           COALESCE((
             SELECT SUM(reservation.quantity) FROM stock_reservations reservation
              WHERE reservation.sku_id = stock_key.sku_id
                AND reservation.warehouse_id = stock_key.warehouse_id
                AND reservation.status = 'confirmed'
           ), 0) AS reserved,
           COALESCE(demand_reserved.quantity, 0) AS demand_reserved
      FROM stock_key
      LEFT JOIN demand_reserved
        ON demand_reserved.warehouse_id = stock_key.warehouse_id
       AND demand_reserved.sku_id = stock_key.sku_id
  `)) as unknown as TotalsRow[];

  const handedOverLineIds = await loadSellmateLineIds(trx, [...new Set(demandRows.map((row) => row.shipment_id))]);

  const linesByKey = new Map<string, DemandLine[]>();
  for (const row of demandRows) {
    const tier: AllocationTier = row.stock_allocation === 'priority' ? 'priority' : 'normal';
    const key = keyOf(row.warehouse_id, row.sku_id);
    const lines = linesByKey.get(key) ?? [];
    lines.push({
      lineId: row.line_id,
      shipmentId: row.shipment_id,
      fulfillmentOrderItemId: row.fulfillment_order_item_id,
      qty: Number(row.qty),
      tier,
      handedOver: handedOverLineIds.has(row.line_id),
      discoveredAt: new Date(row.discovered_at),
      fillOrder: 0,
    });
    linesByKey.set(key, lines);
  }

  return totalRows.flatMap((row) => {
    const lines = linesByKey.get(keyOf(row.warehouse_id, row.sku_id));
    // 두 문장 사이에 수요 줄이 생긴 키 — 줄을 못 읽었으니 이번에는 내지 않는다
    if (!lines) return [];
    const onHand = Number(row.on_hand);
    const pinnedQty = Number(row.reserved) - Number(row.demand_reserved);
    return [
      { warehouseId: row.warehouse_id, skuId: row.sku_id, onHand, pinnedQty, freeQty: onHand - pinnedQty, lines },
    ];
  });
}

/** 수요 줄마다 지금 확정 예약 합. 예약이 없는 줄은 맵에 없다. `allocate` 의 입력이 아니다 — 결과와 견줄 값이다. */
export async function readCurrentAllocation(trx: DbTx, keys?: readonly StockKey[]): Promise<Map<string, number>> {
  if (keys && keys.length === 0) return new Map();

  const rows = (await trx.execute(sql`
    SELECT reservation.shipment_line_id AS line_id, SUM(reservation.quantity) AS quantity
      FROM stock_reservations reservation
     WHERE reservation.status = 'confirmed'
       AND reservation.shipment_line_id IN (SELECT line.id ${demandLinesSql(keys)})
     GROUP BY reservation.shipment_line_id
  `)) as unknown as Array<{ line_id: string; quantity: number | string }>;

  return new Map(rows.map((row) => [row.line_id, Number(row.quantity)]));
}
