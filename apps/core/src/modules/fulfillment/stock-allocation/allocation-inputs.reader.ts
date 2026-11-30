import { sql, SQL } from 'drizzle-orm';
import { DbTx } from '../../inventory/schema/inventory.schema';
import { ACTIVE_SHIPMENT_STATUSES } from '../fulfillment-order/fulfillment-order-projection';
import { loadSellmateLineIds } from '../services/sellmate-handed-over-shipments';
import type { AllocationTier, DemandLine } from './allocate';

/**
 * 재고 배정 함수의 입력을 DB 에서 읽는다 (설계 §1).
 *
 * - **수요 줄**: `draft` 인 창고 상자 가운데 살아 있는 배치 작업 항목이 없는 상자의 줄.
 * - **고정분**: 그 키의 확정 예약 가운데 수요 줄도 떠돌이도 아닌 것 — 작업에 들어간 상자의 몫이다.
 * - **떠돌이**: 살아 있지 않은 상자(canceled·superseded·shipped·delivered)의 줄에 남은 확정 예약. 맞추기가 푼다.
 * - **나눌 재고** = ON_HAND 원장 합 − 고정분.
 *
 * 줄을 읽는 쿼리는 예약 테이블을 보지 않고 정렬도 하지 않는다 — 순서는 `allocate` 만 정한다(`allocation-purity.guard.spec.ts`).
 * 순위는 출고주문 항목의 `allocation_tier`, 채우는 순서는 상자 줄의 `fill_order` 에서 읽는다.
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
  /** 살아 있지 않은 상자의 줄에 남은 확정 예약 — 고정분에 들지 않는다 */
  strays: StrayReservation[];
}

/** 수요 줄도 고정분도 아닌 확정 예약 — 살아 있지 않은 상자(canceled·superseded·shipped·delivered)의 줄에 남은 것. 맞추기가 푼다. */
export interface StrayReservation {
  reservationId: string;
  lineId: string;
  shipmentId: string;
  qty: number;
}

interface DemandRow {
  line_id: string;
  shipment_id: string;
  fulfillment_order_item_id: string;
  sku_id: string;
  warehouse_id: string;
  qty: number | string;
  allocation_tier: AllocationTier;
  fill_order: number | string;
  discovered_at: Date | string;
}

interface StrayRow {
  reservation_id: string;
  line_id: string;
  shipment_id: string;
  warehouse_id: string;
  sku_id: string;
  quantity: number | string;
}

interface TotalsRow {
  warehouse_id: string;
  sku_id: string;
  on_hand: number | string;
  reserved: number | string;
  demand_reserved: number | string;
  stray_reserved: number | string;
}

/**
 * 키 없이(DB 전체를) 읽는 트랜잭션에서만 JIT 을 끈다 — 합계 쿼리의 상관 하위 질의(키마다 원장·예약 합) 때문에 추정 비용이
 * 수백만으로 잡혀 JIT 이 켜지고, 컴파일이 실행보다 길다(측정 L4: 수요 줄 2.6만·예약 20만 행에서 JIT 켜면 968ms, 끄면 243ms —
 * 그중 JIT 1,113ms 표시). 키를 주는 요청 경로는 추정 비용이 낮아 건드리지 않는다. `SET LOCAL` 이라 그 트랜잭션 끝까지 간다.
 */
async function withoutJit(trx: DbTx): Promise<void> {
  await trx.execute(sql`SET LOCAL jit = off`);
}

function keyOf(warehouseId: string, skuId: string): string {
  return `${warehouseId}:${skuId}`;
}

function keyFilter(keys: readonly StockKey[] | undefined): SQL {
  if (!keys) return sql``;
  const pairs = keys.map((key) => sql`(${key.warehouseId}::uuid, ${key.skuId}::uuid)`);
  return sql`AND (shipment.warehouse_id, line.sku_id) IN (${sql.join(pairs, sql`, `)})`;
}

const ACTIVE_STATUSES_SQL = sql.join(
  ACTIVE_SHIPMENT_STATUSES.map((status) => sql`${status}`),
  sql`, `,
);

function strayKeyFilter(keys: readonly StockKey[] | undefined): SQL {
  if (!keys) return sql``;
  const pairs = keys.map((key) => sql`(${key.warehouseId}::uuid, ${key.skuId}::uuid)`);
  return sql`AND (reservation.warehouse_id, reservation.sku_id) IN (${sql.join(pairs, sql`, `)})`;
}

/** 떠돌이 확정 예약을 고르는 FROM·WHERE. 별칭: reservation · line · shipment. */
function strayReservationsSql(keys: readonly StockKey[] | undefined): SQL {
  return sql`
      FROM stock_reservations reservation
      JOIN shipment_lines line ON line.id = reservation.shipment_line_id
      JOIN shipments shipment ON shipment.id = line.shipment_id
     WHERE reservation.status = 'confirmed'
       AND shipment.status NOT IN (${ACTIVE_STATUSES_SQL})
       ${strayKeyFilter(keys)}`;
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
 * `keys` 를 주면 **그 키 전부**를 돌려준다(수요 줄이 없어도 `lines: []`). 안 주면 수요 줄이나 떠돌이 예약이 있는 모든 키.
 * `lines`·`strays` 의 순서는 보장하지 않는다.
 */
export async function readAllocationInputs(trx: DbTx, keys?: readonly StockKey[]): Promise<AllocationInput[]> {
  if (keys && keys.length === 0) return [];
  if (!keys) await withoutJit(trx);

  // execute() 원시 결과 타이핑 — warehouse-availability.ts 와 같은 문서화된 캐스트
  const demandRows = (await trx.execute(sql`
    SELECT line.id AS line_id,
           line.shipment_id,
           line.fulfillment_order_item_id,
           line.sku_id,
           shipment.warehouse_id,
           line.qty,
           item.allocation_tier,
           line.fill_order,
           COALESCE(
             (SELECT sales_order.created_at FROM sales_orders sales_order WHERE sales_order.id = fo.sales_order_id),
             fo.created_at
           ) AS discovered_at
    ${demandLinesSql(keys)}
  `)) as unknown as DemandRow[];

  const strayRows = (await trx.execute(sql`
    SELECT reservation.id AS reservation_id,
           reservation.shipment_line_id AS line_id,
           line.shipment_id,
           reservation.warehouse_id,
           reservation.sku_id,
           reservation.quantity
    ${strayReservationsSql(keys)}
  `)) as unknown as StrayRow[];

  // 키를 줬으면 그 키 전부, 아니면 수요 줄이나 떠돌이가 있는 키
  const stockKeySql = keys
    ? sql`SELECT DISTINCT * FROM (VALUES ${sql.join(
        keys.map((key) => sql`(${key.warehouseId}::uuid, ${key.skuId}::uuid)`),
        sql`, `,
      )}) AS given(warehouse_id, sku_id)`
    : sql`SELECT warehouse_id, sku_id FROM demand
          UNION
          SELECT reservation.warehouse_id, reservation.sku_id ${strayReservationsSql(undefined)}`;

  // 실물과 예약 합은 한 문장에서 읽는다 — 따로 읽으면 그 사이에 출고 소모가 커밋돼 torn read 가 난다.
  // 수요 줄에 붙은 예약 합은 키마다 다시 훑지 않고 한 번의 GROUP BY 로 낸다(키 × 줄이 되지 않게).
  const totalRows = (await trx.execute(sql`
    WITH demand AS (
      SELECT line.id AS line_id, shipment.warehouse_id, line.sku_id
      ${demandLinesSql(keys)}
    ),
    stock_key AS (
      ${stockKeySql}
    ),
    demand_reserved AS (
      SELECT demand.warehouse_id, demand.sku_id, SUM(reservation.quantity) AS quantity
        FROM demand
        JOIN stock_reservations reservation
          ON reservation.shipment_line_id = demand.line_id
         AND reservation.status = 'confirmed'
       GROUP BY demand.warehouse_id, demand.sku_id
    ),
    stray_reserved AS (
      SELECT reservation.warehouse_id, reservation.sku_id, SUM(reservation.quantity) AS quantity
      ${strayReservationsSql(keys)}
       GROUP BY reservation.warehouse_id, reservation.sku_id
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
           COALESCE(demand_reserved.quantity, 0) AS demand_reserved,
           COALESCE(stray_reserved.quantity, 0) AS stray_reserved
      FROM stock_key
      LEFT JOIN demand_reserved
        ON demand_reserved.warehouse_id = stock_key.warehouse_id
       AND demand_reserved.sku_id = stock_key.sku_id
      LEFT JOIN stray_reserved
        ON stray_reserved.warehouse_id = stock_key.warehouse_id
       AND stray_reserved.sku_id = stock_key.sku_id
  `)) as unknown as TotalsRow[];

  const handedOverLineIds = await loadSellmateLineIds(trx, [...new Set(demandRows.map((row) => row.shipment_id))]);

  const linesByKey = new Map<string, DemandLine[]>();
  for (const row of demandRows) {
    const key = keyOf(row.warehouse_id, row.sku_id);
    const lines = linesByKey.get(key) ?? [];
    lines.push({
      lineId: row.line_id,
      shipmentId: row.shipment_id,
      fulfillmentOrderItemId: row.fulfillment_order_item_id,
      qty: Number(row.qty),
      tier: row.allocation_tier,
      handedOver: handedOverLineIds.has(row.line_id),
      discoveredAt: new Date(row.discovered_at),
      fillOrder: Number(row.fill_order),
    });
    linesByKey.set(key, lines);
  }

  const straysByKey = new Map<string, StrayReservation[]>();
  for (const row of strayRows) {
    const key = keyOf(row.warehouse_id, row.sku_id);
    const strays = straysByKey.get(key) ?? [];
    strays.push({
      reservationId: row.reservation_id,
      lineId: row.line_id,
      shipmentId: row.shipment_id,
      qty: Number(row.quantity),
    });
    straysByKey.set(key, strays);
  }

  return totalRows.map((row) => {
    const key = keyOf(row.warehouse_id, row.sku_id);
    const onHand = Number(row.on_hand);
    const pinnedQty = Number(row.reserved) - Number(row.demand_reserved) - Number(row.stray_reserved);
    return {
      warehouseId: row.warehouse_id,
      skuId: row.sku_id,
      onHand,
      pinnedQty,
      freeQty: onHand - pinnedQty,
      lines: linesByKey.get(key) ?? [],
      strays: straysByKey.get(key) ?? [],
    };
  });
}

/** 수요 줄마다 지금 확정 예약 합. 예약이 없는 줄은 맵에 없다. `allocate` 의 입력이 아니다 — 결과와 견줄 값이다. */
export async function readCurrentAllocation(trx: DbTx, keys?: readonly StockKey[]): Promise<Map<string, number>> {
  if (keys && keys.length === 0) return new Map();
  if (!keys) await withoutJit(trx);

  const rows = (await trx.execute(sql`
    SELECT reservation.shipment_line_id AS line_id, SUM(reservation.quantity) AS quantity
      FROM stock_reservations reservation
     WHERE reservation.status = 'confirmed'
       AND reservation.shipment_line_id IN (SELECT line.id ${demandLinesSql(keys)})
     GROUP BY reservation.shipment_line_id
  `)) as unknown as Array<{ line_id: string; quantity: number | string }>;

  return new Map(rows.map((row) => [row.line_id, Number(row.quantity)]));
}

/** 한 키의 고정분만 — 작업에 들어간 상자가 쥔 확정 예약 합. 원장 명령의 차감 가드가 쓴다. */
export async function readPinnedQty(trx: DbTx, key: StockKey): Promise<number> {
  // 수요 줄·떠돌이 정의는 `readAllocationInputs` 의 합계 문장과 같은 조각을 쓴다. 줄·원장·셀메이트 줄은 읽지 않는다 —
  // 고정분 = 키의 확정 예약 합 − 수요 줄에 붙은 확정 합 − 떠돌이 확정 합.
  const keys = [key];
  const [row] = (await trx.execute(sql`
    SELECT COALESCE((
             SELECT SUM(reservation.quantity) FROM stock_reservations reservation
              WHERE reservation.sku_id = ${key.skuId}::uuid
                AND reservation.warehouse_id = ${key.warehouseId}::uuid
                AND reservation.status = 'confirmed'
           ), 0)
         - COALESCE((
             SELECT SUM(reservation.quantity) FROM stock_reservations reservation
              WHERE reservation.status = 'confirmed'
                AND reservation.shipment_line_id IN (SELECT line.id ${demandLinesSql(keys)})
           ), 0)
         - COALESCE((
             SELECT SUM(reservation.quantity) ${strayReservationsSql(keys)}
           ), 0) AS pinned
  `)) as unknown as Array<{ pinned: number | string }>;
  return Number(row.pinned);
}

/**
 * 한 상자의 줄이 닿는 (창고, SKU) — 상자의 상태가 바뀌어 그 줄 전부가 수요 줄이 되거나 그만둘 때 맞출 키다.
 * 입점사 상자(창고 없음)는 우리 재고를 쓰지 않으므로 빈 배열.
 */
export async function readShipmentStockKeys(trx: DbTx, shipmentId: string): Promise<StockKey[]> {
  const rows = (await trx.execute(sql`
    SELECT DISTINCT shipment.warehouse_id AS warehouse_id, line.sku_id AS sku_id
      FROM shipment_lines line
      JOIN shipments shipment ON shipment.id = line.shipment_id
     WHERE shipment.id = ${shipmentId}::uuid
       AND shipment.warehouse_id IS NOT NULL
  `)) as unknown as Array<{ warehouse_id: string; sku_id: string }>;
  return rows.map((row) => ({ warehouseId: row.warehouse_id, skuId: row.sku_id }));
}
