import { BadRequestError } from '@app/shared';

export type CategoryRow = { id: string; name: string };

export type CategoryInput = { id?: string; name: string };

export type CategorySyncPlan = {
  creates: { name: string; sortOrder: number }[];
  updates: { id: string; name: string; sortOrder: number }[];
  deletes: string[];
};

export function planCategorySync(existing: CategoryRow[], items: CategoryInput[]): CategorySyncPlan {
  const existingIds = new Set(existing.map((row) => row.id));
  const seenNames = new Set<string>();
  const plan: CategorySyncPlan = { creates: [], updates: [], deletes: [] };

  items.forEach((item, index) => {
    const name = item.name.trim();

    if (!name) {
      throw new BadRequestError('업종 이름을 입력하세요.');
    }

    if (seenNames.has(name)) {
      throw new BadRequestError(`같은 이름의 업종이 있습니다: ${name}`);
    }

    seenNames.add(name);

    if (!item.id) {
      plan.creates.push({ name, sortOrder: index });

      return;
    }

    if (!existingIds.has(item.id)) {
      throw new BadRequestError('업종을 찾을 수 없습니다.');
    }

    plan.updates.push({ id: item.id, name, sortOrder: index });
  });

  const keptIds = new Set(plan.updates.map((update) => update.id));
  plan.deletes = existing.filter((row) => !keptIds.has(row.id)).map((row) => row.id);

  return plan;
}
