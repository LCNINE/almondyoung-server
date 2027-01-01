import { randomUUID } from 'node:crypto';
import { DbService } from '@app/db';
import { sql } from 'drizzle-orm';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as postgres from 'postgres';
import { mergedSchema, type MergedSchema } from '../../../platform/database/merged-schema';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { csCases } from '../schema/customer-service.schema';
import { CsCaseSearchReader } from './cs-case-search.reader';
import { CsCaseSearchService } from './cs-case-search.service';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

class RollbackOnly extends Error {}

describeIfDb('CS 사례 전체 검색 (격리 PostgreSQL)', () => {
  jest.setTimeout(30_000);
  const client = postgres(DATABASE_URL as string, { max: 2 });
  const db: PostgresJsDatabase<MergedSchema> = drizzle(client, { schema: mergedSchema });

  afterAll(async () => {
    await client.end();
  });

  async function withRows(
    run: (
      service: CsCaseSearchService,
      ids: string[],
      orderIds: string[],
      creatorId: string,
      otherCreatorId: string,
    ) => Promise<void>,
  ) {
    try {
      await db.transaction(async (tx) => {
        const creatorId = randomUUID();
        const otherCreatorId = randomUUID();
        const orderIds = [randomUUID(), randomUUID()];
        const cases = await tx
          .insert(csCases)
          .values([
            {
              subject: '합성 문의 1',
              createdBy: creatorId,
              createdAt: sql`'2019-02-10 00:00:00.000002+09'::timestamptz`,
            },
            {
              subject: '합성 문의 2',
              createdBy: creatorId,
              status: 'pending',
              contactReason: 'shipping',
              createdAt: sql`'2019-02-10 00:00:00.000002+09'::timestamptz`,
            },
            {
              subject: '합성 문의 3',
              createdBy: creatorId,
              status: 'closed',
              contactReason: 'shipping',
              createdAt: sql`'2019-02-10 00:00:00.000001+09'::timestamptz`,
            },
            {
              subject: '합성 문의 4',
              createdBy: creatorId,
              createdAt: sql`'2019-02-11 00:00:00+09'::timestamptz`,
            },
            {
              subject: '합성 문의 5',
              createdBy: creatorId,
              createdAt: sql`'2019-02-10 00:00:00+09'::timestamptz`,
            },
          ])
          .returning({ id: csCases.id });
        await tx.insert(csCases).values({
          subject: '합성 문의 다른 기록자',
          createdBy: otherCreatorId,
          status: 'closed',
          createdAt: sql`'2019-02-10 12:00:00+09'::timestamptz`,
        });
        await tx.insert(wmsTables.salesOrders).values(
          orderIds.map((id, index) => ({
            id,
            channelOrderId: `CS-SEARCH-${randomUUID()}`,
            displayOrderNo: String(1000 + index),
            salesChannel: 'medusa' as const,
            status: 'pending' as const,
            shippingAddress: {},
            orderDate: new Date('2019-02-10T00:00:00.000Z'),
          })),
        );
        await tx.insert(wmsTables.businessLinks).values([
          {
            sourceType: 'cs_case',
            sourceId: cases[0].id,
            targetType: 'sales_order',
            targetId: orderIds[0],
            relationName: 'related',
          },
          {
            sourceType: 'sales_order',
            sourceId: orderIds[1],
            targetType: 'cs_case',
            targetId: cases[0].id,
            relationName: 'related',
          },
        ]);

        const dbService = {
          db: tx,
          run: (fn: (value: typeof tx) => Promise<unknown>) => fn(tx),
          currentDatabaseKey: () => 'cs-search-test',
        } as unknown as DbService<MergedSchema>;
        const reader = new CsCaseSearchReader(dbService);
        const service = new CsCaseSearchService(reader, dbService, { tenantId: () => 'cs-search-test' } as never);

        await run(
          service,
          cases.map((row) => row.id),
          orderIds,
          creatorId,
          otherCreatorId,
        );
        throw new RollbackOnly();
      });
    } catch (error) {
      if (!(error instanceof RollbackOnly)) throw error;
    }
  }

  it('keeps microseconds and UUID ties across one-row pages, and applies KST bounds and filters', async () => {
    await withRows(async (service, ids, _orderIds, creatorId, otherCreatorId) => {
      const filter = { from: '2019-02-10', to: '2019-02-10', createdBy: creatorId, limit: 1 };
      const seen: string[] = [];
      let cursor: string | undefined;

      do {
        const result = await service.search({ ...filter, cursor }, true);
        expect(result.total).toBe(4);
        expect(result.createdByOptions).toContain(creatorId);
        seen.push(result.data[0].id);
        cursor = result.nextCursor ?? undefined;
      } while (cursor);

      expect(seen).toEqual([...ids.slice(0, 2)].sort((a, b) => b.localeCompare(a)).concat(ids[2], ids[4]));
      expect(seen).not.toContain(ids[3]);

      const unclassified = await service.search({ ...filter, contactReason: 'unclassified', status: 'open' }, false);
      expect(unclassified.total).toBe(2);
      const shipping = await service.search({ ...filter, contactReason: 'shipping', status: 'pending' }, false);
      expect(shipping.total).toBe(1);
      expect(shipping.data[0].id).toBe(ids[1]);
      expect(shipping.createdByOptions).toEqual(expect.arrayContaining([creatorId, otherCreatorId]));
      expect((await service.search({ ...filter, createdBy: randomUUID() }, false)).total).toBe(0);
    });
  });

  it('returns zero or multiple order links in either direction without mixing cases', async () => {
    await withRows(async (service, ids, orderIds, creatorId) => {
      const result = await service.search({ from: '2019-02-10', to: '2019-02-10', createdBy: creatorId }, true);
      const byId = new Map(result.data.map((row) => [row.id, row]));

      expect(
        byId
          .get(ids[0])
          ?.linkedOrders.map((order) => order.id)
          .sort(),
      ).toEqual([...orderIds].sort());
      expect(byId.get(ids[1])?.linkedOrders).toEqual([]);
    });
  });
});
