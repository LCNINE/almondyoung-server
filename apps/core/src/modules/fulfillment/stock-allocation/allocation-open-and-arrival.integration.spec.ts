import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { and, eq } from 'drizzle-orm';
import * as postgres from 'postgres';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { makeInboundService } from '../../inventory/inbound/services/__fixtures__/inbound-harness';
import {
  inRollbackTx,
  makeDb,
  makeDbService,
  seedMatching,
  seedSalesOrder,
  wireLogistics,
  Wired,
} from '../services/__support__';
import { ExchangeShipmentOpener } from '../exchange-shipment/exchange-shipment-opener';
import { addOrder, Box, seedWorld, setTier, World } from './__support__/allocation-world';

/**
 * 상자를 열 때와 입고할 때 배정을 맞춘다 (설계 §2·§3·§5).
 * 새 주문·교환으로 상자가 열리면 끝에서 한 번 맞추고, 입고는 원장 이벤트 안에서 맞춘다(커밋 뒤 재시도 없음).
 */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

/** 그 키의 줄마다 확정 예약 합. 확정 예약이 없는 줄은 빠진다. */
async function confirmedByLine(tx: DbTx, world: World): Promise<Record<string, number>> {
  const rows = await tx
    .select({ lineId: wmsTables.stockReservations.shipmentLineId, quantity: wmsTables.stockReservations.quantity })
    .from(wmsTables.stockReservations)
    .where(
      and(
        eq(wmsTables.stockReservations.skuId, world.skuId),
        eq(wmsTables.stockReservations.warehouseId, world.warehouseId),
        eq(wmsTables.stockReservations.status, 'confirmed'),
      ),
    );
  const result: Record<string, number> = {};
  for (const row of rows) result[row.lineId] = (result[row.lineId] ?? 0) + row.quantity;
  return result;
}

async function reservedQtyOf(tx: DbTx, lineId: string): Promise<number> {
  const [line] = await tx
    .select({ reservedQty: wmsTables.shipmentLines.reservedQty })
    .from(wmsTables.shipmentLines)
    .where(eq(wmsTables.shipmentLines.id, lineId));
  return line.reservedQty;
}

/** 그 줄의 예약 행이 마지막으로 놓인 까닭 */
async function releaseReasonsOf(tx: DbTx, lineId: string): Promise<(string | null)[]> {
  const rows = await tx
    .select({ stateReason: wmsTables.stockReservations.stateReason })
    .from(wmsTables.stockReservations)
    .where(
      and(eq(wmsTables.stockReservations.shipmentLineId, lineId), eq(wmsTables.stockReservations.status, 'released')),
    );
  return rows.map((row) => row.stateReason);
}

/** 상자 하나의 줄(줄 하나짜리 상자) */
async function onlyLineOf(tx: DbTx, shipmentId: string): Promise<{ id: string; itemId: string }> {
  const lines = await tx
    .select({ id: wmsTables.shipmentLines.id, itemId: wmsTables.shipmentLines.fulfillmentOrderItemId })
    .from(wmsTables.shipmentLines)
    .where(eq(wmsTables.shipmentLines.shipmentId, shipmentId));
  expect(lines).toHaveLength(1);
  return lines[0];
}

async function tierOf(tx: DbTx, itemId: string) {
  const [item] = await tx
    .select({ tier: wmsTables.fulfillmentOrderItems.allocationTier })
    .from(wmsTables.fulfillmentOrderItems)
    .where(eq(wmsTables.fulfillmentOrderItems.id, itemId));
  return item.tier;
}

/** 교환 줄 — 같은 판매주문에 더한 0원 줄(접수가 만드는 모양) */
async function addExchangeLine(tx: DbTx, box: Box, qty: number): Promise<{ id: string; variantId: string }> {
  const variantId = randomUUID();
  const [line] = await tx
    .insert(wmsTables.salesOrderLines)
    .values({ salesOrderId: box.salesOrderId, variantId, productName: 'exchange', quantity: qty, unitPrice: 0 })
    .returning();
  return { id: line.id, variantId };
}

describeIfDb('상자를 열 때와 입고할 때 배정을 맞춘다 (DB integration)', () => {
  jest.setTimeout(120_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let wired: Wired;
  let exchange: ExchangeShipmentOpener;

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
    wired = wireLogistics(makeDbService(db), 'v2');
    exchange = new ExchangeShipmentOpener(wired.shipmentReservations, wired.allocationSettler);
  });

  afterAll(async () => {
    await client.end();
  });

  it('새 주문은 발견 순 제자리에 들어가 뒤 주문이 쥔 재고를 가져온다', async () => {
    await inRollbackTx(db, async (tx) => {
      // 재고 2. 01-02 에 발견한 B 가 먼저 출고주문이 생겨 2 를 쥐고 있다
      const world = await seedWorld(tx, 2);
      const later = await addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-02T00:00:00Z' });
      expect(await confirmedByLine(tx, world)).toEqual({ [later.lineId]: 2 });

      // A 는 01-01 에 발견했지만 SKU 매칭이 늦어 이제야 출고주문이 생긴다(스펙 §2)
      const variantId = randomUUID();
      const { salesOrderId } = await seedSalesOrder(tx, { lines: [{ variantId, quantity: 2 }] });
      await tx
        .update(wmsTables.salesOrders)
        .set({ createdAt: new Date('2026-01-01T00:00:00Z') })
        .where(eq(wmsTables.salesOrders.id, salesOrderId));
      await seedMatching(tx, { variantId, skuId: world.skuId });
      const created = await wired.fulfillments.create({ salesOrderId, warehouseId: world.warehouseId }, tx);
      if (!created) throw new Error('출고주문이 생겨야 한다');
      const [shipment] = await tx
        .select({ id: wmsTables.shipments.id })
        .from(wmsTables.shipments)
        .innerJoin(wmsTables.shipmentLines, eq(wmsTables.shipmentLines.shipmentId, wmsTables.shipments.id))
        .innerJoin(
          wmsTables.fulfillmentOrderItems,
          eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
        )
        .where(eq(wmsTables.fulfillmentOrderItems.fulfillmentOrderId, created.id));
      const earlier = await onlyLineOf(tx, shipment.id);

      expect(await confirmedByLine(tx, world)).toEqual({ [earlier.id]: 2 });
      expect(await reservedQtyOf(tx, earlier.id)).toBe(2);
      expect(await reservedQtyOf(tx, later.lineId)).toBe(0);
      expect(await releaseReasonsOf(tx, later.lineId)).toEqual([`alloc:shipment:open:${shipment.id}`]);
      // 새 주문의 항목은 보통
      expect(await tierOf(tx, earlier.itemId)).toBe('normal');
    });
  });

  it('보류한 주문에 교환 상자가 열리면 새 항목도 보류다', async () => {
    await inRollbackTx(db, async (tx) => {
      // 재고가 넉넉해도 보류한 주문의 교환품은 재고를 잡지 않는다
      const world = await seedWorld(tx, 5);
      const box = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-01T00:00:00Z' });
      await setTier(tx, box, 'hold');
      await wired.allocationSettler.settle([world], { kind: 'bulk', runId: 'spec' }, tx);
      expect(await confirmedByLine(tx, world)).toEqual({});

      const line = await addExchangeLine(tx, box, 2);
      const opened = await exchange.open(tx, {
        salesOrderId: box.salesOrderId,
        lines: [
          {
            salesOrderLineId: line.id,
            variantId: line.variantId,
            quantity: 2,
            composition: [{ skuId: world.skuId, qtyPerUnit: 1 }],
          },
        ],
        recipientSnapshot: { name: 'IT', address1: 'x' },
        entrancePassword: null,
      });

      const exchangeLine = await onlyLineOf(tx, opened.shipmentId);
      expect(await tierOf(tx, exchangeLine.itemId)).toBe('hold');
      expect(await confirmedByLine(tx, world)).toEqual({});
      // 아무것도 받지 못한 새 상자도 투영은 맞는다
      expect(await reservedQtyOf(tx, exchangeLine.id)).toBe(0);
    });
  });

  it('보통인 주문의 교환 상자는 끝에서 한 번 맞춰 재고를 받는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const box = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-01T00:00:00Z' });
      const settle = jest.spyOn(wired.allocationSettler, 'settle');

      const line = await addExchangeLine(tx, box, 2);
      const opened = await exchange.open(tx, {
        salesOrderId: box.salesOrderId,
        lines: [
          {
            salesOrderLineId: line.id,
            variantId: line.variantId,
            quantity: 2,
            composition: [{ skuId: world.skuId, qtyPerUnit: 1 }],
          },
        ],
        recipientSnapshot: { name: 'IT', address1: 'x' },
        entrancePassword: null,
      });

      const exchangeLine = await onlyLineOf(tx, opened.shipmentId);
      expect(await tierOf(tx, exchangeLine.itemId)).toBe('normal');
      expect(await confirmedByLine(tx, world)).toEqual({ [box.lineId]: 1, [exchangeLine.id]: 2 });
      expect(await reservedQtyOf(tx, exchangeLine.id)).toBe(2);
      expect(settle.mock.calls.map(([keys, cause]) => ({ keys, cause }))).toEqual([
        {
          keys: [{ skuId: world.skuId, warehouseId: world.warehouseId }],
          cause: { kind: 'shipment', operation: 'open', shipmentId: opened.shipmentId },
        },
      ]);
      settle.mockRestore();
    });
  });

  it('입고는 트랜잭션 안에서 맞추고, 커밋 뒤 따로 도는 재시도가 없다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 0);
      const waiting = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-01T00:00:00Z' });
      expect(await confirmedByLine(tx, world)).toEqual({});

      // 바깥 tx 없이 — 입고 서비스가 트랜잭션 주인이다(여기서는 rollback 트랜잭션 안의 savepoint)
      await makeInboundService(tx as never).simpleInbound({
        warehouseId: world.warehouseId,
        items: [{ skuId: world.skuId, quantity: 2 }],
        idempotencyKey: randomUUID(),
      });

      expect(await confirmedByLine(tx, world)).toEqual({ [waiting.lineId]: 2 });
      expect(await reservedQtyOf(tx, waiting.lineId)).toBe(2);
    });

    // 입고 직후 재시도(설계 §11)는 없다 — 그 구현·포트·호출이 남아 있지 않다
    const modules = join(__dirname, '..', '..');
    for (const removed of [
      'inventory/inbound/services/inbound-arrival-follow-up.ts',
      'inventory/inbound/kernel/inbound-arrival-reservations.port.ts',
      'fulfillment/stock-removal/arrival-reservation-retry.ts',
    ]) {
      expect(existsSync(join(modules, removed))).toBe(false);
    }
    expect(filesCalling(modules, /\bafterArrival\(|retryForSkus\(/)).toEqual([]);
  });
});

/** 그 정규식을 부르는 .ts 파일(이 스펙 제외) */
function filesCalling(root: string, pattern: RegExp): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith('.ts') && path !== __filename && pattern.test(readFileSync(path, 'utf8')))
        found.push(path);
    }
  };
  walk(root);
  return found;
}
