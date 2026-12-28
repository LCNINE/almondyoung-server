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

export function assertNewOptionNames(diff: OptionDiff, stored: StoredOptionNames): void {
  const removedGroups = new Set(diff.remove);
  const removedValues = new Set(diff.removeValues?.flatMap(({ optionValueIds }) => optionValueIds));
  const newGroupNames = new Map(
    diff.modifyDisplay?.map(({ optionGroupId, displayName }) => [optionGroupId, displayName]),
  );
  const newValueNames = new Map(
    diff.modifyDisplay?.flatMap(({ values = [] }) =>
      values.map(({ optionValueId, displayName }): [string, string | undefined] => [optionValueId, displayName]),
    ),
  );

  const groupNames = new Set(
    stored.groups
      .filter(({ groupId }) => !removedGroups.has(groupId))
      .map(({ groupId, name }) => (newGroupNames.get(groupId) || name).trim()),
  );
  const valueNames = new Set(
    stored.values
      .filter(({ valueId }) => !removedValues.has(valueId))
      .map(({ groupId, valueId, name }) => `${groupId}:${(newValueNames.get(valueId) || name).trim()}`),
  );

  const taken =
    diff.add?.find(({ displayName }) => groupNames.has(displayName.trim())) ??
    diff.addValues
      ?.flatMap(({ optionGroupId, values }) => values.map(({ displayName }) => ({ optionGroupId, displayName })))
      .find(({ optionGroupId, displayName }) => valueNames.has(`${optionGroupId}:${displayName.trim()}`));

  if (taken) {
    throw new OptionNameTakenError(taken.displayName);
  }
}
