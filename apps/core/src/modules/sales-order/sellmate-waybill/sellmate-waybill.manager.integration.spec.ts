import { eq } from 'drizzle-orm';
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

// 실제 주문과 겹치지 않는 번호
const MEDUSA_NO = '990000036';
const COUPANG_NO = '990000037';
const MERGED_NO = '990000038';

describeIfDb('SellmateWaybillManager', () => {
  jest.setTimeout(60_000);

  const { sql: client, db } = makeDb(DATABASE_URL ?? '');
  const reader = new SellmateWaybillReader(makeDbService(db));
  const manager = new SellmateWaybillManager(makeDbService(db), reader);
  const actor = { userId: null, name: 'CS 담당자' };

  afterAll(async () => {
    await client.end();
  });

  async function orders(tx: DbTx) {
    const medusa = await seedOrder(tx, { status: 'shipped' });
    await tx
      .update(wmsTables.salesOrders)
      .set({ displayOrderNo: MEDUSA_NO })
      .where(eq(wmsTables.salesOrders.id, medusa.salesOrderId));

    const coupang = await seedOrder(tx, { status: 'shipped' });
    await tx
      .update(wmsTables.salesOrders)
      .set({ displayOrderNo: COUPANG_NO, salesChannel: 'coupang' })
      .where(eq(wmsTables.salesOrders.id, coupang.salesOrderId));

    return medusa.salesOrderId;
  }

  const rows = [
    { line: 2, orderNo: `20261203-${MEDUSA_NO}`, carrier: '한진택배', trackingNo: '990537995363920' },
    { line: 9, orderNo: `20261203-${MEDUSA_NO}`, carrier: '로젠택배', trackingNo: '99045731120061' },
    { line: 12, orderNo: `20261203-${COUPANG_NO}`, carrier: '한진택배', trackingNo: '990537995363999' },
  ];

  it('적용하면 attach 줄만 들어가고 기록 1행이 남는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const salesOrderId = await orders(tx);

      const result = await manager.apply('발송파일.xls', rows, actor, tx);

      expect(result.counts).toEqual({ orders: 1, waybills: 3, attach: 2, unchanged: 0, error: 1 });

      const saved = await tx
        .select()
        .from(wmsTables.sellmateWaybills)
        .where(eq(wmsTables.sellmateWaybills.uploadId, result.uploadId));
      expect(saved.map((w) => [w.salesOrderId, w.carrier, w.trackingNo]).sort()).toEqual(
        [
          [salesOrderId, 'HANJIN', '990537995363920'],
          [salesOrderId, 'LOGEN', '99045731120061'],
        ].sort(),
      );

      const [upload] = await tx
        .select()
        .from(wmsTables.sellmateWaybillUploads)
        .where(eq(wmsTables.sellmateWaybillUploads.id, result.uploadId));
      expect(upload).toMatchObject({
        fileName: '발송파일.xls',
        uploadedByName: 'CS 담당자',
        orderCount: 1,
        waybillCount: 2,
        errorCount: 1,
      });
    });
  });

  it('같은 rows 로 두 번 적용하면 둘째는 attach 0, unchanged 전부', async () => {
    await inRollbackTx(db, async (tx) => {
      await orders(tx);
      await manager.apply('발송파일.xls', rows, actor, tx);

      const second = await manager.apply('발송파일.xls', rows, actor, tx);

      expect(second.counts).toMatchObject({ attach: 0, unchanged: 2, error: 1 });

      const [record] = await tx
        .select()
        .from(wmsTables.sellmateWaybillUploads)
        .where(eq(wmsTables.sellmateWaybillUploads.id, second.uploadId));
      expect(record).toMatchObject({ orderCount: 0, waybillCount: 0, errorCount: 1 });
    });
  });

  it('상품 없이 붙은 송장도 상품이 있는 파일을 다시 올리면 채우고, 또 올려도 늘지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const order = await seedOrder(tx, { status: 'shipped', quantity: 2 });
      await tx
        .update(wmsTables.salesOrders)
        .set({ displayOrderNo: MEDUSA_NO })
        .where(eq(wmsTables.salesOrders.id, order.salesOrderId));
      await tx
        .update(wmsTables.salesOrderLines)
        .set({ channelOrderItemId: `item-${order.lineId}` })
        .where(eq(wmsTables.salesOrderLines.id, order.lineId));
      const row = { line: 2, orderNo: `20261203-${MEDUSA_NO}`, carrier: '한진택배', trackingNo: '990537995360009' };
      const withItems = { ...row, items: [{ productName: 'OP', option: '단일옵션', quantity: 1 }] };

      const first = await manager.apply('발송파일.xls', [row], actor, tx);
      const second = await manager.apply('발송파일.xls', [withItems], actor, tx);
      await manager.apply('발송파일.xls', [withItems], actor, tx);

      expect(first.unknownItemWaybills).toBe(1);
      expect(second).toMatchObject({ counts: { attach: 0, unchanged: 1 }, unknownItemWaybills: 0 });
      const saved = await tx
        .select()
        .from(wmsTables.sellmateWaybillItems)
        .where(eq(wmsTables.sellmateWaybillItems.salesOrderLineId, order.lineId));
      expect(saved.map((item) => item.quantity)).toEqual([1]);
    });
  });

  it('합포장 — 같은 번호를 두 주문에 함께 붙이고, 다시 올려도 늘지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const first = await orders(tx);
      const second = await seedOrder(tx, { status: 'shipped' });
      await tx
        .update(wmsTables.salesOrders)
        .set({ displayOrderNo: MERGED_NO })
        .where(eq(wmsTables.salesOrders.id, second.salesOrderId));
      const merged = [
        { line: 2, orderNo: `20261203-${MEDUSA_NO}`, carrier: '한진택배', trackingNo: '990537995360001' },
        { line: 3, orderNo: `20261203-${MERGED_NO}`, carrier: '한진택배', trackingNo: '990537995360001' },
      ];

      const applied = await manager.apply('합포장.xls', merged, actor, tx);
      const again = await manager.apply('합포장.xls', merged, actor, tx);

      expect(applied.counts).toEqual({ orders: 2, waybills: 2, attach: 2, unchanged: 0, error: 0 });
      expect(again.counts).toMatchObject({ attach: 0, unchanged: 2, error: 0 });
      const saved = await tx
        .select({ salesOrderId: wmsTables.sellmateWaybills.salesOrderId })
        .from(wmsTables.sellmateWaybills)
        .where(eq(wmsTables.sellmateWaybills.trackingNo, '990537995360001'));
      expect(saved.map((w) => w.salesOrderId).sort()).toEqual([first, second.salesOrderId].sort());
    });
  });

  it('다른 채널의 같은 display_order_no 주문은 찾지 못한다', async () => {
    await inRollbackTx(db, async (tx) => {
      await orders(tx);

      const preview = await reader.preview(rows, tx);

      expect(preview.rows.find((r) => r.line === 12)).toMatchObject({ verdict: 'error', error: 'ORDER_NOT_FOUND' });
    });
  });

  async function wmsWaybillOnOtherOrder(tx: DbTx, trackingNo: string, status: 'registered' | 'voided') {
    const w = await seedWorld(tx);
    const other = await seedOrder(tx);
    const { foItemId } = await seedFo(tx, w, other);
    const { shipmentId } = await seedBox(tx, w, [foItemId], { status: 'planned' });
    await tx.insert(wmsTables.waybills).values({
      shipmentId,
      source: 'carrier',
      carrier: 'HANJIN',
      status,
      trackingNo,
      manifestVersion: 1,
      recipientHash: 'x'.repeat(64),
    });
  }

  it('다른 주문에서 살아 있는 WMS 송장 번호는 붙이지 않고 나머지 줄만 붙인다', async () => {
    await inRollbackTx(db, async (tx) => {
      await orders(tx);
      await wmsWaybillOnOtherOrder(tx, '990537995363920', 'registered');

      const preview = await reader.preview(rows, tx);
      expect(preview.rows.find((r) => r.line === 2)).toMatchObject({ verdict: 'error', error: 'TRACKING_IN_WMS' });

      const result = await manager.apply('발송파일.xls', rows, actor, tx);
      expect(result.counts).toMatchObject({ attach: 1, error: 2 });
      const saved = await tx
        .select({ trackingNo: wmsTables.sellmateWaybills.trackingNo })
        .from(wmsTables.sellmateWaybills)
        .where(eq(wmsTables.sellmateWaybills.uploadId, result.uploadId));
      expect(saved.map((w) => w.trackingNo)).toEqual(['99045731120061']);
    });
  });

  it('무효가 된 WMS 송장 번호는 업로드로 붙일 수 있다', async () => {
    await inRollbackTx(db, async (tx) => {
      await orders(tx);
      await wmsWaybillOnOtherOrder(tx, '990537995363920', 'voided');

      const preview = await reader.preview(rows, tx);

      expect(preview.rows.find((r) => r.line === 2)).toMatchObject({ verdict: 'attach', error: null });
    });
  });
});
