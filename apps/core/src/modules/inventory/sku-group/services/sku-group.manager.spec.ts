import { Test } from '@nestjs/testing';
import { DbService } from '@app/db';
import { NotFoundError } from '@app/shared';
import { rowMatchesCondition } from '../../../catalog/operations/bulk-session/services/__support__/drizzle-row-matcher';
import { SkuGroupMemberMovedError } from '../sku-group.errors';
import { SkuGroupManager } from './sku-group.manager';
import { SkuGroupReader } from './sku-group.reader';

interface SkuRow {
  id: string;
  groupId: string | null;
}

async function harness(rows: SkuRow[]) {
  const skuRows = rows.map((row) => ({ ...row }));

  const trx = {
    select: () => ({
      from: () => ({
        where: (condition: unknown) => ({
          limit: (n: number) =>
            Promise.resolve(skuRows.filter((row) => rowMatchesCondition(row, condition)).slice(0, n)),
        }),
      }),
    }),
    update: () => ({
      set: (values: Partial<SkuRow>) => ({
        where: (condition: unknown) => {
          const matched = skuRows.filter((row) => rowMatchesCondition(row, condition));

          for (const row of matched) {
            Object.assign(row, { groupId: values.groupId });
          }

          return Object.assign(Promise.resolve([]), {
            returning: () => Promise.resolve(matched.map((row) => ({ id: row.id }))),
          });
        },
      }),
    }),
  };

  const module = await Test.createTestingModule({
    providers: [
      SkuGroupManager,
      { provide: DbService, useValue: { run: (fn: (t: typeof trx) => unknown) => fn(trx) } },
      { provide: SkuGroupReader, useValue: {} },
    ],
  }).compile();
  const manager = module.get(SkuGroupManager);

  return { manager, skuRows };
}

describe('SkuGroupManager.removeSku', () => {
  it('지금 그룹이 맞으면 그룹에서 뺀다', async () => {
    const { manager, skuRows } = await harness([{ id: 'Y', groupId: 'A' }]);

    await manager.removeSku('Y', { groupId: 'A' });

    expect(skuRows[0].groupId).toBeNull();
  });

  it('다른 그룹으로 옮겨졌으면 빼지 않고 SKU_GROUP_MEMBER_MOVED 로 거절한다', async () => {
    const { manager, skuRows } = await harness([{ id: 'Y', groupId: 'B' }]);

    const failure = manager.removeSku('Y', { groupId: 'A' });

    await expect(failure).rejects.toThrow(SkuGroupMemberMovedError);
    await expect(failure).rejects.toThrow('이미 다른 상품으로 옮겨졌어요');
    expect(new SkuGroupMemberMovedError().getErrorCode()).toBe('SKU_GROUP_MEMBER_MOVED');
    expect(skuRows[0].groupId).toBe('B');
  });

  it('그룹을 생략하면 지금 그룹이 무엇이든 뺀다', async () => {
    const { manager, skuRows } = await harness([{ id: 'Y', groupId: 'B' }]);

    await manager.removeSku('Y');

    expect(skuRows[0].groupId).toBeNull();
  });

  it('없는 옵션이면 그룹을 넘겨도 404 로 알린다', async () => {
    const { manager } = await harness([]);

    await expect(manager.removeSku('Y', { groupId: 'A' })).rejects.toThrow(NotFoundError);
  });
});
