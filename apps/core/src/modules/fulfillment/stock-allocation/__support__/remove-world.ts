import { outbox_events } from '@app/events';
import { inArray, SQL, sql } from 'drizzle-orm';
import { DbTx } from '../../../inventory/schema/inventory.schema';
import type { World } from './allocation-world';

/** 커밋한 세계 하나를 지운다 — 그 창고의 상자·주문·명령 기록·이벤트와 그 SKU 의 원장·매칭까지. */
export async function removeWorld(tx: DbTx, world: World): Promise<void> {
  const ids = async (query: SQL): Promise<string[]> =>
    ((await tx.execute(query)) as unknown as Array<{ id: string }>).map((row) => row.id);
  const list = (values: readonly string[]) =>
    sql.join(
      values.map((value) => sql`${value}::uuid`),
      sql`, `,
    );

  const skuIds =
    await ids(sql`SELECT DISTINCT sku_id AS id FROM stock_ledgers WHERE warehouse_id = ${world.warehouseId}::uuid
    UNION SELECT DISTINCT sku_id FROM shipment_lines l JOIN shipments s ON s.id = l.shipment_id WHERE s.warehouse_id = ${world.warehouseId}::uuid`);
  const shipmentIds = await ids(sql`SELECT id FROM shipments WHERE warehouse_id = ${world.warehouseId}::uuid`);
  const fulfillmentOrderIds = await ids(
    sql`SELECT id FROM fulfillment_orders WHERE warehouse_id = ${world.warehouseId}::uuid`,
  );
  const salesOrderIds = fulfillmentOrderIds.length
    ? await ids(sql`SELECT DISTINCT sales_order_id AS id FROM fulfillment_orders
        WHERE id IN (${list(fulfillmentOrderIds)}) AND sales_order_id IS NOT NULL`)
    : [];
  const aggregateIds = [...shipmentIds, ...fulfillmentOrderIds, ...salesOrderIds, ...skuIds];

  if (aggregateIds.length) await tx.delete(outbox_events).where(inArray(outbox_events.aggregateId, aggregateIds));
  if (shipmentIds.length) {
    await tx.execute(sql`DELETE FROM fulfillment_command_requests WHERE resource_id IN (${list(shipmentIds)})`);
    const operationIds = await ids(
      sql`SELECT DISTINCT operation_id AS id FROM shipment_operation_members WHERE shipment_id IN (${list(shipmentIds)})`,
    );
    await tx.execute(sql`DELETE FROM shipment_operation_members WHERE shipment_id IN (${list(shipmentIds)})`);
    if (operationIds.length) await tx.execute(sql`DELETE FROM shipment_operations WHERE id IN (${list(operationIds)})`);
  }
  if (fulfillmentOrderIds.length) {
    // 순위 변경 기록 — 항목·효과가 출고주문 항목·상자 줄을 restrict 로 물고 있다(기록을 지우면 둘 다 cascade)
    const changeIds = await ids(sql`SELECT DISTINCT change_item.change_id AS id
        FROM allocation_tier_change_items change_item
        JOIN fulfillment_order_items item ON item.id = change_item.fulfillment_order_item_id
       WHERE item.fulfillment_order_id IN (${list(fulfillmentOrderIds)})`);
    if (changeIds.length) {
      await tx.execute(sql`DELETE FROM fulfillment_command_requests WHERE resource_id IN (${list(changeIds)})`);
      await tx.execute(sql`DELETE FROM allocation_tier_changes WHERE id IN (${list(changeIds)})`);
    }
  }
  await tx.execute(sql`DELETE FROM stock_reservations WHERE warehouse_id = ${world.warehouseId}::uuid`);
  if (shipmentIds.length) {
    await tx.execute(sql`DELETE FROM shipment_lines WHERE shipment_id IN (${list(shipmentIds)})`);
    await tx.execute(sql`DELETE FROM shipments WHERE id IN (${list(shipmentIds)})`);
  }
  if (fulfillmentOrderIds.length) {
    await tx.execute(
      sql`DELETE FROM fulfillment_order_items WHERE fulfillment_order_id IN (${list(fulfillmentOrderIds)})`,
    );
    await tx.execute(sql`DELETE FROM fulfillment_orders WHERE id IN (${list(fulfillmentOrderIds)})`);
  }
  if (salesOrderIds.length) {
    await tx.execute(sql`DELETE FROM sales_order_line_state_marks WHERE sales_order_id IN (${list(salesOrderIds)})`);
    await tx.execute(sql`DELETE FROM sales_order_lines WHERE sales_order_id IN (${list(salesOrderIds)})`);
    await tx.execute(sql`DELETE FROM sales_orders WHERE id IN (${list(salesOrderIds)})`);
  }
  if (skuIds.length) {
    const matchingIds = await ids(
      sql`SELECT DISTINCT product_matching_id AS id FROM product_variant_sku_links WHERE sku_id IN (${list(skuIds)})`,
    );
    await tx.execute(sql`DELETE FROM product_variant_sku_links WHERE sku_id IN (${list(skuIds)})`);
    if (matchingIds.length) await tx.execute(sql`DELETE FROM product_matchings WHERE id IN (${list(matchingIds)})`);
    await tx.execute(sql`DELETE FROM stock_ledgers WHERE sku_id IN (${list(skuIds)})`);
    await tx.execute(sql`DELETE FROM skus WHERE id IN (${list(skuIds)})`);
  }
  await tx.execute(sql`DELETE FROM holders WHERE id = ${world.holderId}::uuid`);
  await tx.execute(sql`DELETE FROM locations WHERE warehouse_id = ${world.warehouseId}::uuid`);
  await tx.execute(sql`DELETE FROM warehouses WHERE id = ${world.warehouseId}::uuid`);
}
