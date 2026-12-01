import { randomUUID } from 'crypto';
import { NotFoundError } from '@app/shared';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { inRollbackTx, makeDb } from '../../fulfillment/services/__support__';
import { ambientDbService } from '../../fulfillment/services/__support__/simple-outbound-wiring';
import { SalesOrderExportManager } from './sales-order-export.manager';
import { SalesOrderExportReader } from './sales-order-export.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('주문 내보내기 작업 (DB integration, rollback-only)', () => {
  jest.setTimeout(120_000);
  const { sql: client, db } = makeDb(DATABASE_URL ?? '');

  afterAll(async () => {
    await client.end();
  });

  it('고정한 주문을 쪽 단위 줄로 내고, 소유자만 읽고 완료 표시한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const dbService = ambientDbService(tx);
      const manager = new SalesOrderExportManager(dbService);
      const reader = new SalesOrderExportReader(dbService);
      const owner = randomUUID();
      const [order] = await tx
        .insert(wmsTables.salesOrders)
        .values({
          channelOrderId: `EX-${randomUUID()}`,
          salesChannel: 'medusa',
          status: 'confirmed',
          customerName: '주문자',
          shippingAddress: { recipientName: '받는이', phone: '010-0000-0000', roadAddress: '서울' },
          orderDate: new Date(),
        })
        .returning();

      await tx
        .insert(wmsTables.salesOrderLines)
        .values({ salesOrderId: order.id, variantId: randomUUID(), productName: 'EX product', quantity: 2 });

      const job = await manager.create({ scope: 'selected', salesOrderIds: [order.id, randomUUID()] }, owner, tx);

      expect(job).toMatchObject({ orderCount: 1, pageSize: 500 });

      const result = await reader.rows(job.id, owner, 1, tx);

      expect(result).toMatchObject({ page: 1, totalPages: 1 });
      expect(result.rows).toEqual([
        expect.objectContaining({
          salesOrderId: order.id,
          recipientName: '받는이',
          phone: '010-0000-0000',
          detailAddress: '',
          productName: 'EX product',
          trackingNos: '',
        }),
      ]);
      await expect(reader.rows(job.id, randomUUID(), 1, tx)).rejects.toThrow(NotFoundError);
      await expect(manager.markDownloaded(job.id, randomUUID(), tx)).rejects.toThrow(NotFoundError);

      await manager.markDownloaded(job.id, owner, tx);

      const [mine] = await reader.listMine(owner, tx);

      expect(mine).toMatchObject({ id: job.id, scope: 'selected', filter: {}, orderCount: 1, status: 'downloaded' });
      expect(mine.downloadedAt).toEqual(expect.any(String));
    });
  });
});
