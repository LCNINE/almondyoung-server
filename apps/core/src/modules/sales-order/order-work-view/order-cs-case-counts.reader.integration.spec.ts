import { randomUUID } from 'crypto';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { inRollbackTx, makeDb } from '../../fulfillment/services/__support__';
import { ambientDbService } from '../../fulfillment/services/__support__/simple-outbound-wiring';
import { OrderCsCaseCountsReader } from './order-cs-case-counts.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('OrderCsCaseCountsReader (DB integration, rollback-only)', () => {
  const { sql: client, db } = makeDb(DATABASE_URL ?? '');

  afterAll(async () => {
    await client.end();
  });

  it('링크 양방향을 한 번에 읽고 같은 사례는 주문마다 한 번만 센다', async () => {
    await inRollbackTx(db, async (tx) => {
      const reader = new OrderCsCaseCountsReader(ambientDbService(tx));
      const firstOrder = randomUUID();
      const secondOrder = randomUUID();
      const unlinkedOrder = randomUUID();
      const firstCase = randomUUID();
      const secondCase = randomUUID();

      await tx.insert(wmsTables.businessLinks).values([
        {
          sourceType: 'cs_case',
          sourceId: firstCase,
          targetType: 'sales_order',
          targetId: firstOrder,
          relationName: 'opened_for_sales_order',
        },
        {
          sourceType: 'sales_order',
          sourceId: firstOrder,
          targetType: 'cs_case',
          targetId: firstCase,
          relationName: 'related_to',
        },
        {
          sourceType: 'sales_order',
          sourceId: firstOrder,
          targetType: 'cs_case',
          targetId: secondCase,
          relationName: 'related_to',
        },
        {
          sourceType: 'cs_case',
          sourceId: firstCase,
          targetType: 'sales_order',
          targetId: secondOrder,
          relationName: 'opened_for_sales_order',
        },
      ]);

      await expect(reader.forOrders([firstOrder, secondOrder, unlinkedOrder])).resolves.toEqual({
        [firstOrder]: 2,
        [secondOrder]: 1,
      });
    });
  });
});
