import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { inRollbackTx, makeDb, makeDbService } from '../../fulfillment/services/__support__';
import {
  seedBox,
  seedFo,
  seedOrder,
  seedWorld,
} from '../../fulfillment/order-progress/__support__/order-progress.fixtures';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { SellmateWaybillManager } from './sellmate-waybill.manager';
import { SellmateWaybillReader } from './sellmate-waybill.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

const W = wmsTables.sellmateWaybills;
const C = wmsTables.sellmateWaybillCorrections;
const ACTOR = { userId: randomUUID(), name: '담당자' };

describeIfDb('셀메이트 업로드 송장 정정', () => {
  jest.setTimeout(60_000);

  const { sql: client, db } = makeDb(DATABASE_URL ?? '');
  const dbService = makeDbService(db);
  const reader = new SellmateWaybillReader(dbService);
  const manager = new SellmateWaybillManager(dbService, reader);

  afterAll(async () => {
    await client.end();
  });

  const trackingNo = () => `99${Date.now().toString().slice(-8)}${Math.floor(Math.random() * 100)}`;

  async function uploaded(tx: DbTx, salesOrderId: string, number = trackingNo()) {
    const [u] = await tx
      .insert(wmsTables.sellmateWaybillUploads)
      .values({ fileName: 'f.xls', orderCount: 1, waybillCount: 1, errorCount: 0 })
      .returning();
    const [row] = await tx
      .insert(W)
      .values({ salesOrderId, carrier: 'HANJIN', trackingNo: number, uploadId: u.id })
      .returning();
    return row;
  }

  async function orderWithDisplayNo(tx: DbTx, status: 'confirmed' | 'cancelled' = 'confirmed') {
    const order = await seedOrder(tx, { status });
    const displayNo = String(900_000_000 + Math.floor(Math.random() * 99_999_999));
    await tx.update(wmsTables.salesOrders).set({ displayOrderNo: displayNo }).where(eq(wmsTables.salesOrders.id, order.salesOrderId));
    return { ...order, displayNo };
  }

  const rowsOf = (tx: DbTx, number: string) => tx.select().from(W).where(eq(W.trackingNo, number));

  it('무효 → 복구: 행은 남고 무효 표시만 오간다, 이력 두 줄', async () => {
    await inRollbackTx(db, async (tx) => {
      const order = await seedOrder(tx);
      const row = await uploaded(tx, order.salesOrderId);

      await manager.correct({ kind: 'void', waybillId: row.id, reason: '잘못 붙임' }, randomUUID(), ACTOR, tx);
      expect((await rowsOf(tx, row.trackingNo))[0].voidedAt).not.toBeNull();

      await manager.correct({ kind: 'restore', waybillId: row.id, reason: '되돌림' }, randomUUID(), ACTOR, tx);
      const [after] = await rowsOf(tx, row.trackingNo);
      expect(after.voidedAt).toBeNull();
      expect(after.voidedBy).toBeNull();
      expect(await tx.select().from(C).where(eq(C.waybillId, row.id))).toHaveLength(2);
    });
  });

  it('무효인 동안 같은 번호가 다른 주문의 WMS 송장으로 나갔으면 복구하지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await seedWorld(tx);
      const order = await seedOrder(tx);
      const other = await seedOrder(tx);
      const row = await uploaded(tx, order.salesOrderId);
      await manager.correct({ kind: 'void', waybillId: row.id, reason: '잘못 붙임' }, randomUUID(), ACTOR, tx);

      const { foItemId } = await seedFo(tx, w, other);
      const { shipmentId } = await seedBox(tx, w, [foItemId], { status: 'planned' });
      await tx.insert(wmsTables.waybills).values({
        shipmentId,
        source: 'carrier',
        carrier: 'HANJIN',
        status: 'registered',
        trackingNo: row.trackingNo,
        manifestVersion: 1,
        recipientHash: 'x'.repeat(64),
      });

      await expect(
        manager.correct({ kind: 'restore', waybillId: row.id, reason: '되돌림' }, randomUUID(), ACTOR, tx),
      ).rejects.toThrow('SELLMATE_WAYBILL_TRACKING_IN_WMS');
      expect((await rowsOf(tx, row.trackingNo))[0].voidedAt).not.toBeNull();
    });
  });

  it('다른 번호로 교체: 옛 행은 무효, 새 행은 업로드 없이 같은 주문에', async () => {
    await inRollbackTx(db, async (tx) => {
      const order = await seedOrder(tx);
      const row = await uploaded(tx, order.salesOrderId);
      const next = trackingNo();

      const result = await manager.correct(
        { kind: 'replace', waybillId: row.id, trackingNo: next, reason: '오타' },
        randomUUID(),
        ACTOR,
        tx,
      );

      expect((await rowsOf(tx, row.trackingNo))[0].voidedAt).not.toBeNull();
      const [created] = await rowsOf(tx, next);
      expect(created).toMatchObject({ id: result.newWaybillId, salesOrderId: order.salesOrderId, uploadId: null, voidedAt: null });
    });
  });

  it('택배사만 교체: 같은 행을 고치고 새 행을 만들지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const order = await seedOrder(tx);
      const row = await uploaded(tx, order.salesOrderId);

      const result = await manager.correct(
        { kind: 'replace', waybillId: row.id, trackingNo: row.trackingNo, carrier: 'CJ대한통운', reason: '택배사 오기' },
        randomUUID(),
        ACTOR,
        tx,
      );

      expect(result.newWaybillId).toBeNull();
      const rows = await rowsOf(tx, row.trackingNo);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: row.id, carrier: 'CJ', voidedAt: null });
    });
  });

  it('다른 주문으로 옮기기: 한 번호는 한 행 — 행이 받을 주문으로 가고 이력이 양쪽 주문을 남긴다', async () => {
    await inRollbackTx(db, async (tx) => {
      const from = await seedOrder(tx);
      const to = await orderWithDisplayNo(tx);
      const row = await uploaded(tx, from.salesOrderId);

      await manager.correct({ kind: 'reassign', waybillId: row.id, orderNo: to.displayNo, reason: '주문 혼동' }, randomUUID(), ACTOR, tx);

      const rows = await rowsOf(tx, row.trackingNo);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: row.id, salesOrderId: to.salesOrderId, voidedAt: null });
      const listed = await reader.listForOrder(from.salesOrderId, tx);
      expect(listed.waybills).toHaveLength(0);
      expect(listed.corrections[0]).toMatchObject({ kind: 'reassign', fromSalesOrderId: from.salesOrderId, toSalesOrderId: to.salesOrderId });
      expect(listed.orderNoById.get(to.salesOrderId)).toBe(to.displayNo);
    });
  });

  it('취소된 주문으로는 옮기지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const from = await seedOrder(tx);
      const to = await orderWithDisplayNo(tx, 'cancelled');
      const row = await uploaded(tx, from.salesOrderId);

      await expect(
        manager.correct({ kind: 'reassign', waybillId: row.id, orderNo: to.displayNo, reason: 'x' }, randomUUID(), ACTOR, tx),
      ).rejects.toThrow('SELLMATE_WAYBILL_ORDER_CANCELLED');
      expect((await rowsOf(tx, row.trackingNo))[0].salesOrderId).toBe(from.salesOrderId);
    });
  });

  it('같은 키·같은 내용은 처음 결과를 돌려주고 한 번만 적용한다, 같은 키·다른 내용은 409', async () => {
    await inRollbackTx(db, async (tx) => {
      const order = await seedOrder(tx);
      const row = await uploaded(tx, order.salesOrderId);
      const key = randomUUID();

      const first = await manager.correct({ kind: 'void', waybillId: row.id, reason: '잘못 붙임' }, key, ACTOR, tx);
      const again = await manager.correct({ kind: 'void', waybillId: row.id, reason: '잘못 붙임' }, key, ACTOR, tx);
      expect(again).toEqual({ ...first, replayed: true });
      expect(await tx.select().from(C).where(eq(C.waybillId, row.id))).toHaveLength(1);

      await expect(
        manager.correct({ kind: 'void', waybillId: row.id, reason: '다른 사유' }, key, ACTOR, tx),
      ).rejects.toThrow('SELLMATE_WAYBILL_IDEMPOTENCY_MISMATCH');
    });
  });

  it('다른 담당자의 같은 키는 다른 요청이다', async () => {
    await inRollbackTx(db, async (tx) => {
      const order = await seedOrder(tx);
      const row = await uploaded(tx, order.salesOrderId);
      const key = randomUUID();

      await manager.correct({ kind: 'void', waybillId: row.id, reason: 'a' }, key, ACTOR, tx);
      await expect(
        manager.correct({ kind: 'void', waybillId: row.id, reason: 'a' }, key, { userId: randomUUID(), name: null }, tx),
      ).rejects.toThrow('SELLMATE_WAYBILL_ALREADY_VOIDED');
    });
  });

  it('무효가 된 번호는 다시 올려도 현재 송장이 되지 않는다(업로드 판정이 거절)', async () => {
    await inRollbackTx(db, async (tx) => {
      const order = await orderWithDisplayNo(tx);
      const row = await uploaded(tx, order.salesOrderId);
      await manager.correct({ kind: 'void', waybillId: row.id, reason: 'x' }, randomUUID(), ACTOR, tx);

      const preview = await reader.preview([{ line: 1, orderNo: order.displayNo, carrier: '한진택배', trackingNo: row.trackingNo }], tx);
      expect(preview.rows[0]).toMatchObject({ verdict: 'error', error: 'TRACKING_VOIDED' });
    });
  });

  it('옛 Core 의 업로드 적용(ON CONFLICT (tracking_no))이 이 스키마에서도 그대로 돈다 — migrate → deploy 사이', async () => {
    await inRollbackTx(db, async (tx) => {
      const order = await seedOrder(tx);
      const row = await uploaded(tx, order.salesOrderId);
      await manager.correct({ kind: 'void', waybillId: row.id, reason: 'x' }, randomUUID(), ACTOR, tx);

      const [u] = await tx
        .insert(wmsTables.sellmateWaybillUploads)
        .values({ fileName: 'old.xls', orderCount: 1, waybillCount: 1, errorCount: 0 })
        .returning();
      await tx.execute(sql`
        INSERT INTO sellmate_waybills (sales_order_id, carrier, tracking_no, upload_id)
        VALUES (${order.salesOrderId}, 'HANJIN', ${row.trackingNo}, ${u.id})
        ON CONFLICT (tracking_no) DO NOTHING
      `);
      const rows = await rowsOf(tx, row.trackingNo);
      expect(rows).toHaveLength(1);
      expect(rows[0].voidedAt).not.toBeNull();
    });
  });
});
