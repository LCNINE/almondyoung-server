import { sql } from 'drizzle-orm';
import { inRollbackTx, makeDb } from './__support__';
import { markOrderLinesAsExchange } from './__support__/sellmate-handed-over-fixtures';
import {
  seedBox,
  seedFo,
  seedOrder,
  seedWaybill,
  seedWorld,
} from '../order-progress/__support__/order-progress.fixtures';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import {
  lockSellmateWaybillApplyShared,
  loadNotOursShipmentIds,
  loadOrdersWithActiveWmsWaybill,
  loadSellmateUploadedShipmentIds,
  SELLMATE_WAYBILL_APPLY_LOCK,
} from './sellmate-handed-over-shipments';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('셀메이트 송장이 올라간 주문의 상자', () => {
  jest.setTimeout(60_000);

  const { sql: client, db } = makeDb(DATABASE_URL ?? '');
  const other = makeDb(DATABASE_URL ?? '');

  afterAll(async () => {
    await client.end();
    await other.sql.end();
  });

  async function boxOf(
    tx: DbTx,
    w: Awaited<ReturnType<typeof seedWorld>>,
    orders: Array<{ salesOrderId: string; lineId: string }>,
  ) {
    const items: string[] = [];
    for (const order of orders) items.push((await seedFo(tx, w, order)).foItemId);
    return (await seedBox(tx, w, items, { status: 'planned' })).shipmentId;
  }

  async function upload(tx: DbTx, salesOrderId: string, trackingNo: string) {
    const [u] = await tx
      .insert(wmsTables.sellmateWaybillUploads)
      .values({ fileName: 'f.xls', orderCount: 1, waybillCount: 1, errorCount: 0 })
      .returning();
    await tx.insert(wmsTables.sellmateWaybills).values({ salesOrderId, carrier: 'HANJIN', trackingNo, uploadId: u.id });
  }

  // 대기(pending)는 택배사 발급 송장의 상태다 — 수기 송장은 registered·used·voided 만 된다(ck_waybills_manual_status)
  async function carrierWaybill(tx: DbTx, shipmentId: string, status: 'pending') {
    await tx.insert(wmsTables.waybills).values({
      shipmentId,
      source: 'carrier',
      carrier: 'HANJIN',
      status,
      manifestVersion: 1,
      recipientHash: 'x'.repeat(64),
    });
  }

  it('올라간 주문의 줄이 든 상자만 고른다 — 섞인 상자는 하나라도 걸리면 상자 전체', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await seedWorld(tx);
      // 판매주문 하나에 출고주문은 하나다(uq_fulfillment_orders_sales_order) — 상자마다 다른 주문을 쓴다
      const shipped = await seedOrder(tx, { status: 'shipped' });
      const shippedInMixed = await seedOrder(tx, { status: 'shipped' });
      const oursInMixed = await seedOrder(tx, { status: 'confirmed' });
      const ours = await seedOrder(tx, { status: 'confirmed' });
      await upload(tx, shipped.salesOrderId, '990000000001');
      await upload(tx, shippedInMixed.salesOrderId, '990000000003');

      const only = await boxOf(tx, w, [shipped]);
      const mixed = await boxOf(tx, w, [oursInMixed, shippedInMixed]);
      const clean = await boxOf(tx, w, [ours]);

      expect(await loadSellmateUploadedShipmentIds(tx, [only, mixed, clean])).toEqual(new Set([only, mixed]));
      expect(await loadNotOursShipmentIds(tx, [only, mixed, clean])).toEqual(new Set([only, mixed]));
    });
  });

  it('core 가 더한 줄만 든 상자는 앱이 보내므로 고르지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await seedWorld(tx);
      const order = await seedOrder(tx, { status: 'shipped' });
      await upload(tx, order.salesOrderId, '990000000002');
      await markOrderLinesAsExchange(tx, order.salesOrderId);
      const box = await boxOf(tx, w, [order]);

      expect(await loadSellmateUploadedShipmentIds(tx, [box])).toEqual(new Set());
    });
  });

  it('적용 쪽 대칭 판정 — 살아 있는 WMS 송장이 붙은 주문만 돌려준다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await seedWorld(tx);
      const pending = await seedOrder(tx, { status: 'confirmed' });
      const voided = await seedOrder(tx, { status: 'confirmed' });
      const none = await seedOrder(tx, { status: 'confirmed' });
      await carrierWaybill(tx, await boxOf(tx, w, [pending]), 'pending');
      await seedWaybill(tx, await boxOf(tx, w, [voided]), 'voided');
      await boxOf(tx, w, [none]);

      expect(
        await loadOrdersWithActiveWmsWaybill(tx, [pending.salesOrderId, voided.salesOrderId, none.salesOrderId]),
      ).toEqual(new Set([pending.salesOrderId]));
    });
  });

  it('발급의 공유 잠금은 적용의 배타 잠금을 막고 다른 발급은 막지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      await lockSellmateWaybillApplyShared(tx);

      await other.db.transaction(async (peer) => {
        const exclusive = await peer.execute(
          sql`SELECT pg_try_advisory_xact_lock(hashtext(${SELLMATE_WAYBILL_APPLY_LOCK})) AS got`,
        );
        const shared = await peer.execute(
          sql`SELECT pg_try_advisory_xact_lock_shared(hashtext(${SELLMATE_WAYBILL_APPLY_LOCK})) AS got`,
        );
        // execute() 원시 결과 타이핑 — 이 저장소의 문서화된 캐스트
        expect((exclusive as unknown as Array<{ got: boolean }>)[0].got).toBe(false);
        expect((shared as unknown as Array<{ got: boolean }>)[0].got).toBe(true);
      });
    });
  });
});
