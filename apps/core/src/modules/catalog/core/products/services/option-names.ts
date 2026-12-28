import { and, eq } from 'drizzle-orm';
import { ConflictError } from '@app/shared';
import type { DbTransaction, OptionDiff } from '../../../catalog.types';
import {
  productMasterOptionGroups,
  productOptionGroupDisplays,
  productOptionValueDisplays,
  productOptionValues,
} from '../../../schema/catalog.schema';

export type StoredOptionNames = {
  groups: { groupId: string; name: string }[];
  values: { groupId: string; valueId: string; name: string }[];
};

export class OptionNameTakenError extends ConflictError {
  constructor(name: string) {
    super(`이미 있는 옵션 이름이라 넣지 않았습니다: ${name}`);
  }

  getErrorCode(): string {
    return 'OPTION_NAME_TAKEN';
  }
}

export async function readOptionNames(
  tx: DbTransaction,
  masterId: string,
  versionId: string,
  locale: string,
): Promise<StoredOptionNames> {
  const groups = await tx
    .select({ groupId: productOptionGroupDisplays.optionGroupId, name: productOptionGroupDisplays.displayName })
    .from(productOptionGroupDisplays)
    .innerJoin(
      productMasterOptionGroups,
      and(
        eq(productMasterOptionGroups.optionGroupId, productOptionGroupDisplays.optionGroupId),
        eq(productMasterOptionGroups.versionId, productOptionGroupDisplays.versionId),
      ),
    )
    .where(
      and(
        eq(productOptionGroupDisplays.masterId, masterId),
        eq(productOptionGroupDisplays.versionId, versionId),
        eq(productOptionGroupDisplays.locale, locale),
      ),
    );
  const values = await tx
    .select({
      groupId: productOptionValues.optionGroupId,
      valueId: productOptionValueDisplays.optionValueId,
      name: productOptionValueDisplays.displayName,
    })
    .from(productOptionValueDisplays)
    .innerJoin(productOptionValues, eq(productOptionValues.id, productOptionValueDisplays.optionValueId))
    .where(
      and(
        eq(productOptionValueDisplays.masterId, masterId),
        eq(productOptionValueDisplays.versionId, versionId),
        eq(productOptionValueDisplays.locale, locale),
      ),
    );

  return { groups, values };
}

function readNewNames(changes: { id: string; displayName?: string | null }[]): Map<string, string> {
  return new Map(
    changes.flatMap(({ id, displayName }) => (displayName ? [[id.toLowerCase(), displayName] as const] : [])),
  );
}

function toIds(ids: string[] | null | undefined): Set<string> {
  return new Set(ids?.map((id) => id.toLowerCase()));
}

export function assertNewOptionNames(diff: OptionDiff, stored: StoredOptionNames): void {
  const changes = diff.modifyDisplay ?? [];
  const removedGroups = toIds(diff.remove);
  const removedValues = toIds(diff.removeValues?.flatMap(({ optionValueIds }) => optionValueIds ?? []));
  const newGroupNames = readNewNames(changes.map(({ optionGroupId: id, displayName }) => ({ id, displayName })));
  const newValueNames = readNewNames(
    changes.flatMap(({ values }) => (values ?? []).map(({ optionValueId: id, displayName }) => ({ id, displayName }))),
  );
  const used = new Set<string>();

  function use(scope: string, name: string): boolean {
    const key = `${scope.toLowerCase()}:${name.trim()}`;
    const isTaken = used.has(key);
    used.add(key);

    return isTaken;
  }

  function add(scope: string, names: { displayName: string }[] | null | undefined) {
    const taken = names?.find(({ displayName }) => use(scope, displayName));

    if (taken) {
      throw new OptionNameTakenError(taken.displayName);
    }
  }

  for (const { groupId, name } of stored.groups) {
    if (!removedGroups.has(groupId.toLowerCase())) {
      use('groups', newGroupNames.get(groupId.toLowerCase()) ?? name);
    }
  }

  for (const { groupId, valueId, name } of stored.values) {
    if (!removedValues.has(valueId.toLowerCase())) {
      use(groupId, newValueNames.get(valueId.toLowerCase()) ?? name);
    }
  }

  add('groups', diff.add);
  diff.add?.forEach(({ values }, index) => add(`new-${index}`, values));
  diff.addValues?.forEach(({ optionGroupId, values }) => add(optionGroupId, values));
}
