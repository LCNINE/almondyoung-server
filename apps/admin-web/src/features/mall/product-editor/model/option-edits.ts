import {
  createNewOptionGroup,
  createNewOptionValue,
  type ProductOptionGroupFormRow,
  type ProductOptionValueFormRow,
} from '../../products-detail/components/options/product-options-model';
import type { EditorDraft } from './editor-draft';
import { bySortOrder, carryRows, moveValue } from './option-values';

export const GROUP_LIMIT = 3;

export type Options = Pick<EditorDraft, 'groups' | 'rows'>;

export function sortedValues(
  group: ProductOptionGroupFormRow
): ProductOptionValueFormRow[] {
  return [...group.values].sort(bySortOrder);
}

function withGroups(
  { rows }: Options,
  groups: ProductOptionGroupFormRow[]
): Options {
  return { groups, rows: carryRows(rows, groups) };
}

function findGroup({ groups }: Options, groupId: string) {
  return groups.find((group) => group.clientId === groupId);
}

function replaceGroup(
  options: Options,
  next: ProductOptionGroupFormRow
): Options {
  return withGroups(
    options,
    options.groups.map((group) =>
      group.clientId === next.clientId ? next : group
    )
  );
}

export function addGroup(options: Options): Options {
  if (options.groups.length >= GROUP_LIMIT) {
    return options;
  }

  return withGroups(options, [
    ...options.groups,
    { ...createNewOptionGroup(options.groups), values: [] },
  ]);
}

export function renameGroup(
  options: Options,
  groupId: string,
  displayName: string
): Options {
  const group = findGroup(options, groupId);

  return group ? replaceGroup(options, { ...group, displayName }) : options;
}

export function removeGroup(options: Options, groupId: string): Options {
  return withGroups(
    options,
    options.groups.filter((group) => group.clientId !== groupId)
  );
}

export function findNewNames(
  group: ProductOptionGroupFormRow,
  names: string[]
): string[] {
  const used = new Set(group.values.map((value) => value.displayName.trim()));

  return names.filter((name) => !used.has(name));
}

export function addValues(
  options: Options,
  groupId: string,
  names: string[]
): Options {
  const group = findGroup(options, groupId);
  const added = group ? findNewNames(group, names) : [];

  if (!group || added.length === 0) {
    return options;
  }

  const values = added.reduce(
    (current, displayName) => [
      ...current,
      { ...createNewOptionValue(current), displayName },
    ],
    group.values
  );

  return replaceGroup(options, { ...group, values });
}

export function renameValue(
  options: Options,
  groupId: string,
  valueId: string,
  displayName: string
): Options {
  const group = findGroup(options, groupId);

  if (!group) {
    return options;
  }

  return replaceGroup(options, {
    ...group,
    values: group.values.map((value) =>
      value.clientId === valueId ? { ...value, displayName } : value
    ),
  });
}

export function removeValue(
  options: Options,
  groupId: string,
  valueId: string
): Options {
  const group = findGroup(options, groupId);

  if (!group) {
    return options;
  }

  return replaceGroup(options, {
    ...group,
    values: group.values.filter((value) => value.clientId !== valueId),
  });
}

export function placeValue(
  options: Options,
  groupId: string,
  valueId: string,
  index: number
): Options {
  const group = findGroup(options, groupId);
  const from = group
    ? sortedValues(group).findIndex((value) => value.clientId === valueId)
    : -1;

  if (!group || from < 0 || from === index) {
    return options;
  }

  return replaceGroup(options, moveValue(group, from, index));
}

export function reorderValues(
  options: Options,
  groupId: string,
  valueIds: string[]
): Options {
  const group = findGroup(options, groupId);

  if (!group) {
    return options;
  }

  const places = new Map(valueIds.map((id, index) => [id, index]));
  const placeOf = (value: ProductOptionValueFormRow) =>
    places.get(value.clientId) ?? valueIds.length;
  const values = sortedValues(group)
    .sort((a, b) => placeOf(a) - placeOf(b))
    .map((value, index) => ({ ...value, sortOrder: index + 1 }));

  return replaceGroup(options, { ...group, values });
}

function sortByName(
  values: ProductOptionValueFormRow[]
): ProductOptionValueFormRow[] {
  return [...values].sort((a, b) =>
    a.displayName.localeCompare(b.displayName, 'ko', { numeric: true })
  );
}

export function isSortedByName(values: ProductOptionValueFormRow[]): boolean {
  return sortByName(values).every((value, index) => value === values[index]);
}

export function sortValues(options: Options, groupId: string): Options {
  const group = findGroup(options, groupId);

  if (!group || isSortedByName(sortedValues(group))) {
    return options;
  }

  return reorderValues(
    options,
    groupId,
    sortByName(sortedValues(group)).map((value) => value.clientId)
  );
}

function bringBackRows(
  current: Options,
  before: Options,
  groups: ProductOptionGroupFormRow[]
): Options {
  const next = withGroups(current, groups);
  const currentKeys = new Set(current.rows.map((row) => row.key));
  const beforeByKey = new Map(before.rows.map((row) => [row.key, row]));

  return {
    ...next,
    rows: next.rows.map((row) => {
      const old = beforeByKey.get(row.key);

      return old && !currentKeys.has(row.key)
        ? { ...old, label: row.label }
        : row;
    }),
  };
}

export function restoreValue(
  current: Options,
  before: Options,
  groupId: string,
  valueId: string
): Options | null {
  const group = findGroup(current, groupId);
  const oldGroup = findGroup(before, groupId);
  const oldValues = oldGroup ? sortedValues(oldGroup) : [];
  const index = oldValues.findIndex((value) => value.clientId === valueId);

  if (!group || index < 0) {
    return null;
  }

  const old = oldValues[index];
  const taken = group.values.some(
    (value) => value.displayName.trim() === old.displayName.trim()
  );

  if (taken) {
    return null;
  }

  const values = sortedValues(group);
  values.splice(index, 0, old);
  const restored = {
    ...group,
    values: values.map((value, order) => ({ ...value, sortOrder: order + 1 })),
  };

  return bringBackRows(
    current,
    before,
    current.groups.map((item) => (item.clientId === groupId ? restored : item))
  );
}

export function restoreGroup(
  current: Options,
  before: Options,
  groupId: string
): Options | null {
  const oldGroups = [...before.groups].sort(bySortOrder);
  const index = oldGroups.findIndex((group) => group.clientId === groupId);

  if (
    index < 0 ||
    current.groups.length >= GROUP_LIMIT ||
    findGroup(current, groupId)
  ) {
    return null;
  }

  const groups = [...current.groups].sort(bySortOrder);
  groups.splice(index, 0, oldGroups[index]);

  return bringBackRows(
    current,
    before,
    groups.map((group, order) => ({ ...group, sortOrder: order + 1 }))
  );
}
