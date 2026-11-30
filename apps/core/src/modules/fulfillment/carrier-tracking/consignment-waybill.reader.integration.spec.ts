import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import * as postgres from 'postgres';
import { drizzle, PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import {
  inRollbackTx,
  makeDbService,
  seedHolder,
  seedMatching,
  seedSalesOrder,
  seedSku,
  seedWarehouseWithZone,
  wireLogistics,
} from '../services/__support__';
import { ConsignmentWaybillReader } from './consignment-waybill.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

const HOUR = 60 * 60 * 1000;

describeIfDb('위탁 화주 출고 송장 판정 (DB integration)', () => {
  jest.setTimeout(120_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;

  beforeAll(() => {
    client = postgres(DATABASE_URL as string, { max: 4 });
    db = drizzle(client, { schema: wmsSchema });
  });

  afterAll(async () => {
    await client.end();
  });

  const reader = (tx: DbTx) => new ConsignmentWaybillReader(makeDbService(tx as never));

  /** 화주(없으면 자사 출고주문) 한 건의 상자를 만든다 */
  async function seedBox(
    tx: DbTx,
    warehouseId: string,
    holderId: string,
    ownerId: string | null,
    mode: 'in_house' | '3pl' = '3pl',
  ) {
    const { skuId } = await seedSku(tx, holderId);
    const variantId = randomUUID();
    const { salesOrderId } = await seedSalesOrder(tx, { lines: [{ variantId, quantity: 1 }] });
    await seedMatching(tx, { variantId, skuId });
    const wired = wireLogistics(makeDbService(tx as never), 'v2');
    await wired.fulfillments.create(
      ownerId ? { salesOrderId, warehouseId, fulfillmentMode: mode, ownerId } : { salesOrderId, warehouseId },
      tx,
    );
    const [line] = await tx
      .select({ id: wmsTables.shipmentLines.id, shipmentId: wmsTables.shipmentLines.shipmentId })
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
    return { shipmentId: line.shipmentId, lineId: line.id };
  }

  async function journal(tx: DbTx) {
    const [row] = await tx
      .insert(wmsTables.stockJournals)
      .values({ sourceType: 'dispatch', idempotencyKey: `consignment-waybill-${randomUUID()}` })
      .returning();
    return row.id;
  }

  /** 출고 한 번. recalled 면 되돌린 출고처럼 송장을 무효로 둔다 */
  async function dispatch(
    tx: DbTx,
    shipmentId: string,
    over: {
      attemptNo?: number;
      recalled?: boolean;
      waybillStatus?: 'used' | 'voided';
      shipmentStatus?: 'shipped' | 'in_transit' | 'delivered';
      acceptedScanAt?: Date;
    } = {},
  ) {
    const dispatchedAt = new Date(Date.now() - 2 * HOUR);
    const trackingNo = `T${randomUUID().replaceAll('-', '').slice(0, 20)}`;
    const [waybill] = await tx
      .insert(wmsTables.waybills)
      .values({
        shipmentId,
        source: 'carrier',
        carrier: 'HANJIN',
        status: over.waybillStatus ?? (over.recalled ? 'voided' : 'used'),
        trackingNo,
        manifestVersion: 1,
        recipientHash: 'a'.repeat(64),
      })
      .returning();
    const [attempt] = await tx
      .insert(wmsTables.dispatchAttempts)
      .values({
        shipmentId,
        attemptNo: over.attemptNo ?? 1,
        status: over.recalled ? 'recalled' : 'dispatched',
        idempotencyKey: `consignment-waybill-${randomUUID()}`,
        waybillId: waybill.id,
        stockJournalId: await journal(tx),
        dispatchedAt,
        ...(over.recalled
          ? { recalledAt: new Date(dispatchedAt.getTime() + HOUR), reversalJournalId: await journal(tx) }
          : {}),
      })
      .returning();
    if (over.acceptedScanAt) {
      await tx.insert(wmsTables.carrierTrackingChecks).values({
        dispatchAttemptId: attempt.id,
        attemptedAt: over.acceptedScanAt,
        outcome: 'scans',
        answeredAt: over.acceptedScanAt,
        acceptedScanAt: over.acceptedScanAt,
      });
    }
    if (!over.recalled) {
      await tx
        .update(wmsTables.shipments)
        .set({ status: over.shipmentStatus ?? 'shipped', shippedAt: dispatchedAt })
        .where(eq(wmsTables.shipments.id, shipmentId));
    }
    return { attemptId: attempt.id, trackingNo };
  }

  async function consignment(tx: DbTx) {
    const { warehouseId } = await seedWarehouseWithZone(tx);
    const { holderId } = await seedHolder(tx);
    return { warehouseId, holderId };
  }

  it('배송완료 상자도 지금 번호로 싣고, 집하 스캔이 없으면 모름으로 둔다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouseId, holderId } = await consignment(tx);
      const delivered = await seedBox(tx, warehouseId, holderId, holderId);
      const shipped = await seedBox(tx, warehouseId, holderId, holderId);
      const d = await dispatch(tx, delivered.shipmentId, { shipmentStatus: 'delivered', acceptedScanAt: new Date() });
      const s = await dispatch(tx, shipped.shipmentId);

      const out = await reader(tx).forHolder(holderId, tx);

      expect(out.mixed).toEqual([]);
      expect(out.rows).toHaveLength(2);
      expect(out.rows.find((r) => r.trackingNo === d.trackingNo)).toMatchObject({
        shipmentStatus: 'delivered',
        number: { state: 'current' },
        pickup: 'scanned',
      });
      expect(out.rows.find((r) => r.trackingNo === s.trackingNo)).toMatchObject({
        shipmentStatus: 'shipped',
        number: { state: 'current' },
        pickup: 'unknown',
      });
    });
  });

  it('되돌린 출고의 번호는 택배사가 가져갔어도 옛 번호이고, 다시 출고한 새 번호 하나만 지금 번호다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouseId, holderId } = await consignment(tx);
      const box = await seedBox(tx, warehouseId, holderId, holderId);
      const first = await dispatch(tx, box.shipmentId, { recalled: true, acceptedScanAt: new Date() });
      const second = await dispatch(tx, box.shipmentId, { attemptNo: 2 });

      const { rows } = await reader(tx).forHolder(holderId, tx);

      expect(rows.find((r) => r.trackingNo === first.trackingNo)).toMatchObject({
        number: { state: 'old', reason: 'recalled' },
        pickup: 'scanned',
      });
      expect(rows.filter((r) => r.number.state === 'current').map((r) => r.trackingNo)).toEqual([second.trackingNo]);
    });
  });

  it('출고가 살아 있어도 송장이 used 가 아니면 지금 번호라고 하지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouseId, holderId } = await consignment(tx);
      const box = await seedBox(tx, warehouseId, holderId, holderId);
      await dispatch(tx, box.shipmentId, { waybillStatus: 'voided' });

      const { rows } = await reader(tx).forHolder(holderId, tx);

      expect(rows).toHaveLength(1);
      expect(rows[0].number).toEqual({ state: 'old', reason: 'waybill_not_used' });
    });
  });

  it('다른 화주와 자사 상자는 싣지 않고, 아직 출고하지 않은 상자도 싣지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouseId, holderId } = await consignment(tx);
      const { holderId: otherHolderId } = await seedHolder(tx);
      const { holderId: ownHolderId } = await seedHolder(tx);
      const mine = await seedBox(tx, warehouseId, holderId, holderId);
      const other = await seedBox(tx, warehouseId, otherHolderId, otherHolderId);
      const own = await seedBox(tx, warehouseId, ownHolderId, null);
      await seedBox(tx, warehouseId, holderId, holderId);
      const m = await dispatch(tx, mine.shipmentId);
      await dispatch(tx, other.shipmentId);
      await dispatch(tx, own.shipmentId);

      const out = await reader(tx).forHolder(holderId, tx);

      expect(out.rows.map((r) => r.trackingNo)).toEqual([m.trackingNo]);
      expect(out.mixed).toEqual([]);
    });
  });

  it('같은 화주라도 in_house 출고는 싣지 않고, 3pl 상자에 섞이면 모드 섞임으로 드러낸다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouseId, holderId } = await consignment(tx);
      const inHouse = await seedBox(tx, warehouseId, holderId, holderId, 'in_house');
      await dispatch(tx, inHouse.shipmentId);
      const box = await seedBox(tx, warehouseId, holderId, holderId);
      const stray = await seedBox(tx, warehouseId, holderId, holderId, 'in_house');
      await tx
        .update(wmsTables.shipmentLines)
        .set({ shipmentId: box.shipmentId })
        .where(eq(wmsTables.shipmentLines.id, stray.lineId));
      await dispatch(tx, box.shipmentId);

      const out = await reader(tx).forHolder(holderId, tx);

      expect(out.rows).toEqual([]);
      expect(out.mixed).toEqual([{ shipmentId: box.shipmentId, reason: 'mixed_mode' }]);
    });
  });

  it('한 상자에 다른 화주가 섞이면 판정하지 않고 섞인 상자로 드러낸다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouseId, holderId } = await consignment(tx);
      const { holderId: ownHolderId } = await seedHolder(tx);
      const { holderId: otherHolderId } = await seedHolder(tx);
      const box = await seedBox(tx, warehouseId, holderId, holderId);
      const foreign = await seedBox(tx, warehouseId, otherHolderId, otherHolderId);
      const stray = await seedBox(tx, warehouseId, ownHolderId, null);
      // 합포장 자격이 막는 조합을 일부러 만든다 — 스키마는 막지 않는다
      await tx
        .update(wmsTables.shipmentLines)
        .set({ shipmentId: box.shipmentId })
        .where(eq(wmsTables.shipmentLines.id, stray.lineId));
      await tx
        .update(wmsTables.shipmentLines)
        .set({ shipmentId: box.shipmentId })
        .where(eq(wmsTables.shipmentLines.id, foreign.lineId));
      await dispatch(tx, box.shipmentId);

      const out = await reader(tx).forHolder(holderId, tx);

      expect(out.rows).toEqual([]);
      expect(out.mixed).toEqual([{ shipmentId: box.shipmentId, reason: 'mixed_holder' }]);
      // 판정 결과에 다른 화주 식별자가 실리지 않는다
      expect(JSON.stringify(out)).not.toContain(otherHolderId);
      expect(JSON.stringify(out)).not.toContain(ownHolderId);
    });
  });
});
