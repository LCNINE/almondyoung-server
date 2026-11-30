import { randomUUID } from 'crypto';
import { and, eq } from 'drizzle-orm';
import type { AllocationTier } from '../allocate';
import { DbTx, wmsTables } from '../../../inventory/schema/inventory.schema';
import {
  seedHolder,
  seedMatching,
  seedSalesOrder,
  seedSku,
  seedWarehouseWithZone,
  Wired,
} from '../../services/__support__';

/** 재고 배정 통합 스펙이 함께 쓰는 세계 — 창고 하나·SKU 하나에 주문을 차례로 얹는다. */
export type World = { warehouseId: string; locationId: string; holderId: string; skuId: string };
export type Box = { salesOrderId: string; fulfillmentOrderId: string; shipmentId: string; lineId: string };

export async function seedWorld(tx: DbTx, onHand: number): Promise<World> {
  const { warehouseId, locationId } = await seedWarehouseWithZone(tx);
  const { holderId } = await seedHolder(tx);
  const { skuId } = await seedSku(tx, holderId);
  const world = { warehouseId, locationId, holderId, skuId };
  if (onHand > 0) await addStock(tx, world, onHand);
  return world;
}

export async function addSku(tx: DbTx, world: World, onHand: number): Promise<string> {
  const { skuId } = await seedSku(tx, world.holderId);
  if (onHand > 0) await addStock(tx, world, onHand, skuId);
  return skuId;
}

export async function addStock(tx: DbTx, world: World, qty: number, skuId = world.skuId): Promise<void> {
  const key = and(
    eq(wmsTables.stockLedgers.skuId, skuId),
    eq(wmsTables.stockLedgers.warehouseId, world.warehouseId),
    eq(wmsTables.stockLedgers.locationId, world.locationId),
    eq(wmsTables.stockLedgers.stockState, 'ON_HAND'),
  );
  const [existing] = await tx.select().from(wmsTables.stockLedgers).where(key);
  if (existing) {
    await tx
      .update(wmsTables.stockLedgers)
      .set({ qty: existing.qty + qty })
      .where(key);
    return;
  }
  await tx.insert(wmsTables.stockLedgers).values({
    skuId,
    warehouseId: world.warehouseId,
    locationId: world.locationId,
    stockState: 'ON_HAND',
    qty,
  });
}

/**
 * 주문 하나(줄 하나)를 만들어 실제 경로(`fulfillments.create`)로 상자를 열고 배정을 맞춘다.
 * core 가 그 주문을 발견한 시각(`discoveredAt`)은 출고주문을 만들기 «전에» 적는다 — 상자를 열며 맞추기가 그 시각으로
 * 제자리를 찾으므로, 만든 뒤에 고치면 저장된 배정이 함수 결과와 조용히 어긋난 채 시작한다.
 * 어긋난 상태가 필요한 스펙은 `setDiscoveredAt` 으로 만든 뒤에 직접 고친다.
 */
export async function addOrder(
  tx: DbTx,
  wired: Wired,
  world: World,
  args: { qty: number; discoveredAt: string; skuId?: string },
): Promise<Box> {
  const line = { variantId: randomUUID(), quantity: args.qty, skuId: args.skuId ?? world.skuId };
  const { salesOrderId } = await seedSalesOrder(tx, { lines: [line] });
  await setDiscoveredAt(tx, salesOrderId, args.discoveredAt);
  await seedMatching(tx, { variantId: line.variantId, skuId: line.skuId });
  await wired.fulfillments.create({ salesOrderId, warehouseId: world.warehouseId }, tx);
  const [row] = await tx
    .select({
      lineId: wmsTables.shipmentLines.id,
      shipmentId: wmsTables.shipmentLines.shipmentId,
      fulfillmentOrderId: wmsTables.fulfillmentOrders.id,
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
    .where(eq(wmsTables.fulfillmentOrders.salesOrderId, salesOrderId));
  return { salesOrderId, ...row };
}

/**
 * 판매주문의 발견 시각(`sales_orders.created_at`)을 직접 고친다 — 맞추기를 부르지 않는다.
 * 출고주문을 만든 뒤에 부르면 저장된 배정과 함수 결과가 어긋난 상태를 만든다(판정자·맞추기 스펙이 쓴다).
 */
export async function setDiscoveredAt(tx: DbTx, salesOrderId: string, discoveredAt: string): Promise<void> {
  await tx
    .update(wmsTables.salesOrders)
    .set({ createdAt: new Date(discoveredAt) })
    .where(eq(wmsTables.salesOrders.id, salesOrderId));
}

/** 상자를 살아 있는 배치 작업 항목에 넣는다(상자는 draft 그대로). */
export async function putInBatch(tx: DbTx, world: World, shipmentId: string): Promise<void> {
  const [batch] = await tx
    .insert(wmsTables.outboundBatches)
    .values({ batchNumber: `alloc-${randomUUID()}`, warehouseId: world.warehouseId, pickingMethod: 'individual' })
    .returning();
  await tx.insert(wmsTables.outboundBatchWorkItems).values({ batchId: batch.id, shipmentId });
}

/** 상자 줄이 달린 출고주문 항목의 배정 순위를 직접 쓴다. */
export async function setTier(tx: DbTx, box: Box, tier: AllocationTier): Promise<void> {
  const [line] = await tx
    .select({ itemId: wmsTables.shipmentLines.fulfillmentOrderItemId })
    .from(wmsTables.shipmentLines)
    .where(eq(wmsTables.shipmentLines.id, box.lineId));
  await tx
    .update(wmsTables.fulfillmentOrderItems)
    .set({ allocationTier: tier })
    .where(eq(wmsTables.fulfillmentOrderItems.id, line.itemId));
}

/** 상자 줄의 채우는 순서를 직접 쓴다. */
export async function setFillOrder(tx: DbTx, lineId: string, fillOrder: number): Promise<void> {
  await tx.update(wmsTables.shipmentLines).set({ fillOrder }).where(eq(wmsTables.shipmentLines.id, lineId));
}
