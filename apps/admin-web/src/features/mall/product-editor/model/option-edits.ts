import {
  createNewOptionGroup,
  createNewOptionValue,
  type ProductOptionGroupFormRow,
  type ProductOptionValueFormRow,
} from '../../products-detail/components/options/product-options-model';
import type { EditorDraft } from './editor-draft';
import {
  bySortOrder,
  carryRowState,
  pickGone,
  findConflict,
  moveValue,
} from './option-values';

export const GROUP_LIMIT = 3;

export type Options = Pick<EditorDraft, 'groups' | 'rows' | 'gone'>;

export const NO_OPTIONS: Options = { groups: [], rows: [], gone: new Map() };

export const UNDO_REFUSALS = {
  changed: '그 사이 옵션이 바뀌어서 되돌리지 못했어요.',
  name: '같은 이름이 새로 생겨서 되돌리지 못했어요.',
  links: '그 사이 재고 연결을 바꿔서 되돌리지 못했어요.',
  values: '옵션마다 다르던 값을 그 사이 하나로 고쳐서 되돌리지 못했어요.',
} as const;

export type Refused = {
  reason: (typeof UNDO_REFUSALS)[keyof typeof UNDO_REFUSALS];
};

function refuse(why: keyof typeof UNDO_REFUSALS): Refused {
  return { reason: UNDO_REFUSALS[why] };
}

export function sortedValues(
  group: ProductOptionGroupFormRow
): ProductOptionValueFormRow[] {
  return [...group.values].sort(bySortOrder);
}

function withGroups(
  { rows, gone }: Options,
  groups: ProductOptionGroupFormRow[]
): Options {
  return { groups, ...carryRowState({ rows, gone }, groups) };
}

export function isNameTaken(
  items: { clientId: string; displayName: string }[],
  clientId: string,
  displayName: string
): boolean {
  const name = displayName.trim();

  return (
    name !== '' &&
    items.some(
      (item) => item.clientId !== clientId && item.displayName.trim() === name
    )
  );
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

  if (!group || isNameTaken(options.groups, groupId, displayName)) {
    return options;
  }

  return replaceGroup(options, { ...group, displayName });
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

  if (!group || isNameTaken(group.values, valueId, displayName)) {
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

function reorderValues(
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

function structureOf(groups: ProductOptionGroupFormRow[]): string {
  return [...groups]
    .sort(bySortOrder)
    .map((group) =>
      [group, ...sortedValues(group)].map((item) => item.clientId).join()
    )
    .join('|');
}

function hasTakenName(
  items: { clientId: string; displayName: string }[],
  current: { clientId: string }[]
): boolean {
  const currentIds = new Set(current.map((item) => item.clientId));

  return items.some(
    (item) =>
      !currentIds.has(item.clientId) &&
      isNameTaken(items, item.clientId, item.displayName)
  );
}

export function undoStructure(
  current: Options,
  before: Options,
  after: Options
): Options | Refused {
  if (structureOf(current.groups) !== structureOf(after.groups)) {
    return refuse('changed');
  }

  const groups = before.groups.map((old) => {
    const group = findGroup(current, old.clientId);
    const values = old.values.map((oldValue) => {
      const value = group?.values.find(
        (item) => item.clientId === oldValue.clientId
      );

      return { ...(value ?? oldValue), sortOrder: oldValue.sortOrder };
    });

    return { ...(group ?? old), sortOrder: old.sortOrder, values };
  });

  const isTaken =
    hasTakenName(groups, current.groups) ||
    groups.some(({ clientId, values }) => {
      const group = findGroup(current, clientId);

      return group !== undefined && hasTakenName(values, group.values);
    });

  if (isTaken) {
    return refuse('name');
  }

  const afterKeys = new Set(after.rows.map((row) => row.key));
  const removedKeys = before.rows
    .map((row) => row.key)
    .filter((key) => !afterKeys.has(key));
  const removed = {
    rows: current.rows,
    gone: pickGone(after.gone, new Set(removedKeys)),
  };
  const conflict = findConflict(removed);

  if (conflict) {
    return refuse(conflict);
  }

  const { rows, gone } = carryRowState(removed, groups);

  return { groups, rows, gone: new Map([...current.gone, ...gone]) };
}
