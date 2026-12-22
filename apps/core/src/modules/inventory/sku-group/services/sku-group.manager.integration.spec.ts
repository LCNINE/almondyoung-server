import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { DbService } from '@app/db';
import { wmsSchema, wmsTables, DbTx } from '../../schema/inventory.schema';
import { SkuGroupReader } from './sku-group.reader';
import { SkuGroupManager } from './sku-group.manager';
import { SkuGroupMemberMovedError, SkuGroupNotEmptyError } from '../sku-group.errors';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

class Rollback extends Error {}

describeIfDb('sku group remove (DB integration, rollback-only)', () => {
  let dbService: DbService<typeof wmsSchema>;
  let manager: SkuGroupManager;

  beforeAll(() => {
    dbService = new DbService({ connectionString: DATABASE_URL ?? '' }, wmsSchema);
    manager = new SkuGroupManager(dbService, new SkuGroupReader(dbService));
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

  async function seedGroup(tx: DbTx, members: { isDeleted: boolean }[]) {
    const [holder] = await tx
      .insert(wmsTables.holders)
      .values({ name: `group-remove-holder-${randomUUID()}` })
      .returning();
    const [group] = await tx.insert(wmsTables.skuGroups).values({ name: 'remove', code: randomUUID() }).returning();

    for (const member of members) {
      await tx.insert(wmsTables.skus).values({
        name: 'member',
        code: randomUUID(),
        holderId: holder.id,
        groupId: group.id,
        isDeleted: member.isDeleted,
        deletedAt: member.isDeleted ? new Date() : null,
      });
    }

    return group;
  }

  async function groupExists(tx: DbTx, groupId: string) {
    const rows = await tx.select().from(wmsTables.skuGroups).where(eq(wmsTables.skuGroups.id, groupId));

    return rows.length > 0;
  }

  it('refuses to remove a group that still has an active member when requireEmpty is set', async () => {
    await inRollbackTx(async (tx) => {
      const group = await seedGroup(tx, [{ isDeleted: false }, { isDeleted: true }]);

      await expect(manager.remove(group.id, { requireEmpty: true }, tx)).rejects.toThrow(SkuGroupNotEmptyError);
      expect(await groupExists(tx, group.id)).toBe(true);
    });
  });

  it('removes a group whose members are all deleted when requireEmpty is set', async () => {
    await inRollbackTx(async (tx) => {
      const group = await seedGroup(tx, [{ isDeleted: true }]);

      await manager.remove(group.id, { requireEmpty: true }, tx);

      expect(await groupExists(tx, group.id)).toBe(false);
    });
  });

  it('removes a group with active members when requireEmpty is not set', async () => {
    await inRollbackTx(async (tx) => {
      const group = await seedGroup(tx, [{ isDeleted: false }]);

      await manager.remove(group.id, {}, tx);

      expect(await groupExists(tx, group.id)).toBe(false);
    });
  });

  async function firstMemberId(tx: DbTx, groupId: string) {
    const [member] = await tx
      .select({ id: wmsTables.skus.id })
      .from(wmsTables.skus)
      .where(eq(wmsTables.skus.groupId, groupId))
      .limit(1);

    return member.id;
  }

  async function currentGroupId(tx: DbTx, skuId: string) {
    const [sku] = await tx
      .select({ groupId: wmsTables.skus.groupId })
      .from(wmsTables.skus)
      .where(eq(wmsTables.skus.id, skuId));

    return sku.groupId;
  }

  it('removes a member from its current group when the expected group matches', async () => {
    await inRollbackTx(async (tx) => {
      const group = await seedGroup(tx, [{ isDeleted: false }]);
      const skuId = await firstMemberId(tx, group.id);

      await manager.removeSku(skuId, { groupId: group.id }, tx);

      expect(await currentGroupId(tx, skuId)).toBeNull();
    });
  });

  it('refuses to remove a member that has moved to another group', async () => {
    await inRollbackTx(async (tx) => {
      const oldGroup = await seedGroup(tx, []);
      const newGroup = await seedGroup(tx, [{ isDeleted: false }]);
      const skuId = await firstMemberId(tx, newGroup.id);

      await expect(manager.removeSku(skuId, { groupId: oldGroup.id }, tx)).rejects.toThrow(SkuGroupMemberMovedError);
      expect(await currentGroupId(tx, skuId)).toBe(newGroup.id);
    });
  });

  it('removes a member from whatever group it is in when no group is given', async () => {
    await inRollbackTx(async (tx) => {
      const group = await seedGroup(tx, [{ isDeleted: false }]);
      const skuId = await firstMemberId(tx, group.id);

      await manager.removeSku(skuId, {}, tx);

      expect(await currentGroupId(tx, skuId)).toBeNull();
    });
  });
});
