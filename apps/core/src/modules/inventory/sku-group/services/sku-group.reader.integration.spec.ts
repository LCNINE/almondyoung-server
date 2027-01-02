import { randomUUID } from 'crypto';
import { DbService } from '@app/db';
import { wmsSchema, wmsTables, DbTx } from '../../schema/inventory.schema';
import { SkuGroupReader } from './sku-group.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

class Rollback extends Error {}

describeIfDb('sku group members (DB integration, rollback-only)', () => {
  let dbService: DbService<typeof wmsSchema>;
  let reader: SkuGroupReader;

  beforeAll(() => {
    dbService = new DbService({ connectionString: DATABASE_URL ?? '' }, wmsSchema);
    reader = new SkuGroupReader(dbService);
  });

  afterAll(async () => {
    await dbService?.onApplicationShutdown();
  });

  async function inRollbackTx(fn: (tx: DbTx) => Promise<void>) {
    await expect(
      dbService.run(async (tx) => {
        await fn(tx);
        throw new Rollback();
      }),
    ).rejects.toThrow(Rollback);
  }

  it('lists only undeleted members', async () => {
    await inRollbackTx(async (tx) => {
      const [holder] = await tx
        .insert(wmsTables.holders)
        .values({ name: `members-holder-${randomUUID()}` })
        .returning();
      const [group] = await tx.insert(wmsTables.skuGroups).values({ name: 'members', code: randomUUID() }).returning();
      const [kept] = await tx
        .insert(wmsTables.skus)
        .values([
          { name: 'kept', code: randomUUID(), holderId: holder.id, groupId: group.id },
          {
            name: 'gone',
            code: randomUUID(),
            holderId: holder.id,
            groupId: group.id,
            isDeleted: true,
            deletedAt: new Date(),
          },
        ])
        .returning();

      const result = await reader.getMembers(group.id, tx);

      expect(result.totalMembers).toBe(1);
      expect(result.members.map((m) => m.id)).toEqual([kept.id]);
    });
  });

  it('counts only undeleted members', async () => {
    await inRollbackTx(async (tx) => {
      const [holder] = await tx
        .insert(wmsTables.holders)
        .values({ name: `count-holder-${randomUUID()}` })
        .returning();
      const [group] = await tx.insert(wmsTables.skuGroups).values({ name: 'count', code: randomUUID() }).returning();
      await tx.insert(wmsTables.skus).values([
        { name: 'kept', code: randomUUID(), holderId: holder.id, groupId: group.id },
        {
          name: 'gone',
          code: randomUUID(),
          holderId: holder.id,
          groupId: group.id,
          isDeleted: true,
          deletedAt: new Date(),
        },
      ]);

      const detail = await reader.getById(group.id, tx);
      const listed = (await reader.list(tx)).find((g) => g.id === group.id);

      expect(detail.memberCount).toBe(1);
      expect(listed?.memberCount).toBe(1);
    });
  });
});
