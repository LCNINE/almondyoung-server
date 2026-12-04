import { eq } from 'drizzle-orm';
import { inRollbackTx, makeDb, makeDbService } from '../../fulfillment/services/__support__';
import { seedOrder } from '../../fulfillment/order-progress/__support__/order-progress.fixtures';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { SellmateWaybillManager } from './sellmate-waybill.manager';
import { SellmateWaybillReader } from './sellmate-waybill.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

// 실제 주문과 겹치지 않는 번호
const MEDUSA_NO = '990000036';
const COUPANG_NO = '990000037';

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

  it('다른 채널의 같은 display_order_no 주문은 찾지 못한다', async () => {
    await inRollbackTx(db, async (tx) => {
      await orders(tx);

      const preview = await reader.preview(rows, tx);

      expect(preview.rows.find((r) => r.line === 12)).toMatchObject({ verdict: 'error', error: 'ORDER_NOT_FOUND' });
    });
  });
});
