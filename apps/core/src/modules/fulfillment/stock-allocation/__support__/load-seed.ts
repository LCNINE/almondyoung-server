import { randomUUID } from 'crypto';
import { sql, SQL } from 'drizzle-orm';
import { DbTx } from '../../../inventory/schema/inventory.schema';
import type { AllocationTier } from '../allocate';
import { seedHolder, seedWarehouseWithZone } from '../../services/__support__';

/**
 * 재고 배정 부하 측정(`allocation-load.integration.spec.ts`)의 시드 — `generate_series` 로 한 문장에 수천~수십만 행을 넣는다.
 * 서비스를 거치지 않는다(줄마다 서비스로 만들면 시드가 측정보다 오래 걸린다). 그래서 넣는 모양은 출고주문 생성이 만드는 꼴을
 * 손으로 따른다 — 줄마다 출고주문·항목·상자 하나, 항목 수량 = 활성 줄 수량(출고 불변식), 상자는 창고 소유.
 * 발견 시각은 판매주문 없이 출고주문의 생성 시각으로 준다(입력 읽기의 COALESCE 둘째 칸).
 *
 * 커밋하는 시드다 — 스크래치 DB 에서만 쓴다. 지우는 것은 `purgeLoadData`.
 */

export interface LoadKeys {
  warehouseId: string;
  locationId: string;
  holderId: string;
  /** 넣은 순서 */
  skuIds: string[];
}

/** uuid 배열을 한 매개변수로 — drizzle 은 JS 배열을 매개변수 목록으로 펼치므로 Postgres 배열 글자로 넘긴다 */
function uuidArray(ids: readonly string[]): SQL {
  return sql`${`{${ids.join(',')}}`}::uuid[]`;
}

const RECIPIENT = sql`'{"recipientName":"load","phone":"010-0000-0000","postalCode":"00000","roadAddress":"load","detailAddress":"1"}'::jsonb`;

/** 창고 하나·SKU `count` 개 */
export async function seedLoadKeys(tx: DbTx, count: number): Promise<LoadKeys> {
  const { warehouseId, locationId } = await seedWarehouseWithZone(tx);
  const { holderId } = await seedHolder(tx);
  const run = randomUUID().slice(0, 8).toUpperCase();
  // execute() 원시 결과 타이핑 — allocation-inputs.reader.ts 와 같은 문서화된 캐스트
  const rows = (await tx.execute(sql`
    INSERT INTO skus (name, code, holder_id)
    SELECT 'load-sku', ${`LOAD-${run}-`} || lpad(n::text, 6, '0'), ${holderId}::uuid
      FROM generate_series(1, ${count}) AS n
    RETURNING id, code
  `)) as unknown as Array<{ id: string; code: string }>;
  const skuIds = rows.sort((a, b) => (a.code < b.code ? -1 : 1)).map((row) => row.id);
  return { warehouseId, locationId, holderId, skuIds };
}

/** SKU 마다 ON_HAND 원장 한 행(이벤트 없이) — 입력 읽기는 원장 합만 본다 */
export async function seedOnHand(tx: DbTx, keys: LoadKeys, skuIds: readonly string[], qty: number): Promise<void> {
  if (skuIds.length === 0 || qty <= 0) return;
  await tx.execute(sql`
    INSERT INTO stock_ledgers (sku_id, warehouse_id, location_id, stock_state, qty)
    SELECT sku_id, ${keys.warehouseId}::uuid, ${keys.locationId}::uuid, 'ON_HAND', ${qty}
      FROM unnest(${uuidArray(skuIds)}) AS sku(sku_id)
  `);
}

export interface SeedLinesOptions {
  /** SKU 마다 줄 수 */
  linesPerSku: number;
  /** 줄 수량(= 항목 수량) */
  qty?: number;
  status?: 'draft' | 'planned' | 'shipped';
  tier?: AllocationTier;
  /** 첫 줄의 발견 시각 — SKU 안에서 줄마다 1초씩 늦다 */
  discoveredFrom: Date;
  /**
   * 줄마다 확정 예약 행 — `confirmed` 는 줄 수량만큼 한 행, `released` 는 이미 놓은 행 `count` 개(출고 소모·옛 해제의 흔적).
   * 확정은 줄 `reserved_qty` 와 항목 `reserved_qty` 에도 싣는다. 출고된 줄은 항목의 `shipped_qty` 를 채운다.
   */
  reservations?: { confirmed?: boolean; released?: number };
}

/**
 * SKU 마다 줄 `linesPerSku` 개를 넣는다 — 줄마다 출고주문·항목·상자 하나. 돌려주는 값은 SKU 순서·SKU 안의 발견 순으로 정렬한
 * (줄, 항목, 상자) id.
 */
export async function seedLines(
  tx: DbTx,
  keys: LoadKeys,
  skuIds: readonly string[],
  options: SeedLinesOptions,
): Promise<Array<{ lineId: string; itemId: string; shipmentId: string; skuId: string }>> {
  const qty = options.qty ?? 1;
  const status = options.status ?? 'draft';
  const tier = options.tier ?? 'normal';
  const confirmed = options.reservations?.confirmed ?? false;
  const released = options.reservations?.released ?? 0;
  const shipped = status === 'shipped';
  const table = `load_lines_${randomUUID().replaceAll('-', '')}`;
  const t = sql.raw(table);

  await tx.execute(sql`
    CREATE TEMP TABLE ${t} ON COMMIT DROP AS
    SELECT gen_random_uuid() AS fo_id, gen_random_uuid() AS item_id, gen_random_uuid() AS shipment_id,
           gen_random_uuid() AS line_id, sku.sku_id, sku.ord, n,
           ${options.discoveredFrom.toISOString()}::timestamptz + (n - 1) * interval '1 second' AS discovered_at
      FROM unnest(${uuidArray(skuIds)}) WITH ORDINALITY AS sku(sku_id, ord)
     CROSS JOIN generate_series(1, ${options.linesPerSku}) AS n
  `);
  await tx.execute(sql`
    INSERT INTO fulfillment_orders (id, warehouse_id, status, total_items, total_qty, total_reserved_qty, created_at)
    SELECT fo_id, ${keys.warehouseId}::uuid, ${shipped ? 'shipped' : 'created'}, 1, ${qty},
           ${confirmed ? qty : 0}, discovered_at
      FROM ${t}
  `);
  await tx.execute(sql`
    INSERT INTO fulfillment_order_items (id, fulfillment_order_id, sku_id, qty, reserved_qty, shipped_qty, allocation_tier)
    SELECT item_id, fo_id, sku_id, ${qty}, ${confirmed ? qty : 0}, ${shipped ? qty : 0}, ${tier} FROM ${t}
  `);
  await tx.execute(sql`
    INSERT INTO shipments (id, warehouse_id, status, recipient_snapshot)
    SELECT shipment_id, ${keys.warehouseId}::uuid, ${status}::shipment_status, ${RECIPIENT} FROM ${t}
  `);
  await tx.execute(sql`
    INSERT INTO shipment_lines (id, shipment_id, fulfillment_order_item_id, sku_id, qty, reserved_qty)
    SELECT line_id, shipment_id, item_id, sku_id, ${qty}, ${confirmed ? qty : 0} FROM ${t}
  `);
  if (confirmed) {
    await tx.execute(sql`
      INSERT INTO stock_reservations (target_type, target_id, shipment_line_id, sku_id, warehouse_id, quantity, status, reason)
      SELECT 'SHIPMENT_LINE', line_id, line_id, sku_id, ${keys.warehouseId}::uuid, ${qty}, 'confirmed', 'load-seed'
        FROM ${t}
    `);
  }
  if (released > 0) {
    await tx.execute(sql`
      INSERT INTO stock_reservations
        (target_type, target_id, shipment_line_id, sku_id, warehouse_id, quantity, status, reason, state_reason, invalidated_at)
      SELECT 'SHIPMENT_LINE', line_id, line_id, sku_id, ${keys.warehouseId}::uuid, ${qty}, 'released', 'load-seed',
             'load-seed:released', discovered_at
        FROM ${t} CROSS JOIN generate_series(1, ${released})
    `);
  }
  const rows = (await tx.execute(sql`
    SELECT line_id, item_id, shipment_id, sku_id FROM ${t} ORDER BY ord, n
  `)) as unknown as Array<{ line_id: string; item_id: string; shipment_id: string; sku_id: string }>;
  await tx.execute(sql`DROP TABLE ${t}`);
  return rows.map((row) => ({
    lineId: row.line_id,
    itemId: row.item_id,
    shipmentId: row.shipment_id,
    skuId: row.sku_id,
  }));
}

/** 판정용 — 표의 행 수. 지운 뒤 처음과 같은지 견준다 */
export async function tableRowCounts(tx: DbTx): Promise<Map<string, number>> {
  const tables = (await tx.execute(sql`
    SELECT table_schema, table_name FROM information_schema.tables
     WHERE table_schema IN ('public', 'event') AND table_type = 'BASE TABLE'
     ORDER BY table_schema, table_name
  `)) as unknown as Array<{ table_schema: string; table_name: string }>;
  const counts = new Map<string, number>();
  for (const { table_schema: schema, table_name: name } of tables) {
    const [row] = (await tx.execute(
      sql.raw(`SELECT count(*)::int AS n FROM "${schema}"."${name}"`),
    )) as unknown as Array<{ n: number }>;
    counts.set(`${schema}.${name}`, row.n);
  }
  return counts;
}

interface ForeignKey {
  child: string;
  column: string;
  parent: string;
}

/**
 * 측정이 만든 행을 지운다 — 뿌리(창고·보관 주체·판매주문·배송 프로필·상품 매칭) id 에서 외래 키를 거꾸로 따라가며
 * 그 행을 가리키는 행부터 지운다. 외래 키가 없는 기록(outbox·명령 요청·감사 로그)은 지운 행의 id 로 따로 지운다.
 * 스크래치 DB 전용 — 뿌리에 닿지 않는 남의 행은 건드리지 않는다.
 */
export async function purgeLoadData(
  tx: DbTx,
  roots: Partial<Record<'warehouses' | 'holders' | 'sales_orders' | 'delivery_profiles', readonly string[]>> & {
    /** 감사 로그·상자 명령 기록을 남긴 행위자 */
    actorIds?: readonly string[];
    /** 입고 등 창고 명령의 멱등 키(`inventory_idempotency_requests.key`) */
    idempotencyKeys?: readonly string[];
  },
): Promise<void> {
  const fks = (await tx.execute(sql`
    SELECT child.relname AS child, child_column.attname AS "column", parent.relname AS parent
      FROM pg_constraint constraint_row
      JOIN pg_class child ON child.oid = constraint_row.conrelid
      JOIN pg_class parent ON parent.oid = constraint_row.confrelid
      JOIN pg_attribute child_column ON child_column.attrelid = constraint_row.conrelid
                                    AND child_column.attnum = constraint_row.conkey[1]
      JOIN pg_attribute parent_column ON parent_column.attrelid = constraint_row.confrelid
                                     AND parent_column.attnum = constraint_row.confkey[1]
     WHERE constraint_row.contype = 'f'
       AND array_length(constraint_row.conkey, 1) = 1
       AND parent_column.attname = 'id'
  `)) as unknown as ForeignKey[];
  const withId = new Set(
    (
      (await tx.execute(sql`
        SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'id'
      `)) as unknown as Array<{ table_name: string }>
    ).map((row) => row.table_name),
  );
  // 자식부터 지우므로 외래 키 검사가 필요 없다 — 켜 두면 지우는 행마다 색인 없는 참조 칸을 훑어 수십만 행에서 몇 시간이 걸린다.
  // 빠뜨린 자식은 지운 뒤 표마다 행 수를 견주는 쪽(측정 스펙의 afterAll)이 드러낸다. 로컬 슈퍼유저 전용 설정이다.
  await tx.execute(sql`SET LOCAL session_replication_role = replica`);
  await tx.execute(sql`CREATE TEMP TABLE purge_all (id text) ON COMMIT DROP`);
  let serial = 0;

  const purge = async (table: string, where: string, depth: number): Promise<void> => {
    if (depth > 40) throw new Error(`purge 가 너무 깊다: ${table}`);
    const temp = `purge_${(serial += 1)}`;
    await tx.execute(sql.raw(`CREATE TEMP TABLE ${temp} ON COMMIT DROP AS SELECT id FROM "${table}" WHERE ${where}`));
    const [{ n }] = (await tx.execute(sql.raw(`SELECT count(*)::int AS n FROM ${temp}`))) as unknown as Array<{
      n: number;
    }>;
    if (n === 0) return;
    await tx.execute(sql.raw(`INSERT INTO purge_all SELECT id::text FROM ${temp}`));
    for (const fk of fks.filter((candidate) => candidate.parent === table)) {
      const childWhere = `"${fk.column}" IN (SELECT id FROM ${temp})`;
      if (withId.has(fk.child)) await purge(fk.child, childWhere, depth + 1);
      else await tx.execute(sql.raw(`DELETE FROM "${fk.child}" WHERE ${childWhere}`));
    }
    await tx.execute(sql.raw(`DELETE FROM "${table}" WHERE id IN (SELECT id FROM ${temp})`));
  };

  const list = (ids: readonly string[]) => ids.map((id) => `'${id.replace(/[^0-9a-f-]/gi, '')}'`).join(', ');
  // 판매주문이 상품 매칭을 거쳐 SKU 를 잇는다 — 매칭은 링크의 부모라 SKU 에서 거꾸로 닿지 않는다. 먼저 모은다
  const matchingIds = roots.holders?.length
    ? (
        (await tx.execute(
          sql.raw(`SELECT DISTINCT link.product_matching_id AS id FROM product_variant_sku_links link
                     JOIN skus sku ON sku.id = link.sku_id WHERE sku.holder_id IN (${list(roots.holders)})`),
        )) as unknown as Array<{ id: string }>
      ).map((row) => row.id)
    : [];
  // 원장 이벤트의 묶음(journal)은 이벤트의 부모다 — 마찬가지로 먼저 모은다
  const journalIds = roots.warehouses?.length
    ? (
        (await tx.execute(
          sql.raw(`SELECT DISTINCT journal_id AS id FROM stock_events
                    WHERE journal_id IS NOT NULL
                      AND (from_warehouse_id IN (${list(roots.warehouses)}) OR to_warehouse_id IN (${list(roots.warehouses)}))`),
        )) as unknown as Array<{ id: string }>
      ).map((row) => row.id)
    : [];

  for (const [table, ids] of Object.entries(roots)) {
    if (table === 'actorIds' || table === 'idempotencyKeys' || !ids || ids.length === 0) continue;
    await purge(table, `id IN (${list(ids)})`, 0);
  }
  if (matchingIds.length) await purge('product_matchings', `id IN (${list(matchingIds)})`, 0);
  if (journalIds.length) await purge('stock_journals', `id IN (${list(journalIds)})`, 0);

  await tx.execute(sql`DELETE FROM event.outbox_events WHERE aggregate_id IN (SELECT id FROM purge_all)`);
  await tx.execute(sql`DELETE FROM fulfillment_command_requests WHERE resource_id::text IN (SELECT id FROM purge_all)`);
  await tx.execute(
    sql`DELETE FROM sales_order_line_state_marks WHERE sales_order_id::text IN (SELECT id FROM purge_all)`,
  );
  if (roots.actorIds?.length) {
    await tx.execute(sql.raw(`DELETE FROM audit_logs WHERE user_id IN (${list(roots.actorIds)})`));
    await tx.execute(sql.raw(`DELETE FROM shipment_operations WHERE operator_id IN (${list(roots.actorIds)})`));
  }
  if (roots.idempotencyKeys?.length) {
    await tx.execute(
      sql.raw(`DELETE FROM inventory_idempotency_requests WHERE key IN (${list(roots.idempotencyKeys)})`),
    );
  }
}
