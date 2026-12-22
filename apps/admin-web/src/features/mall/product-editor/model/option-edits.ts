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
  findConflict,
  moveValue,
} from './option-values';

export const GROUP_LIMIT = 3;

export type Options = Pick<EditorDraft, 'groups' | 'rows' | 'gone'>;

export const NO_OPTIONS: Options = { groups: [], rows: [], gone: new Map() };

export const UNDO_REFUSALS = {
  changed: '그 사이 옵션이 바뀌어서 되돌리지 못했어요.',
  name: '같은 이름이 새로 생겨서 되돌리지 못했어요.',
  limit: '옵션 종류가 이미 3개라서 되돌리지 못했어요.',
  kinds: '그 사이 옵션 종류가 바뀌어서 되돌리지 못했어요.',
  links: '그 사이 재고 연결을 바꿔서 되돌리지 못했어요.',
  values: '옵션마다 다르던 값을 그 사이 하나로 고쳐서 되돌리지 못했어요.',
  order: '그 사이 순서를 또 바꿔서 되돌리지 못했어요.',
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

function sortedIds(options: Options, groupId: string): string[] {
  const group = findGroup(options, groupId);

  return group ? sortedValues(group).map((value) => value.clientId) : [];
}

export function undoSort(
  current: Options,
  before: Options,
  after: Options,
  groupId: string
): Options | Refused {
  const now = sortedIds(current, groupId);
  const then = sortedIds(after, groupId);
  const shared = now.filter((id) => then.includes(id));
  const expected = then.filter((id) => now.includes(id));

  if (shared.length === 0) {
    return refuse('changed');
  }

  if (shared.join() !== expected.join()) {
    return refuse('order');
  }

  return reorderValues(current, groupId, sortedIds(before, groupId));
}

export function moveBack(
  current: Options,
  before: Options,
  after: Options,
  groupId: string,
  valueId: string
): Options | Refused {
  const now = sortedIds(current, groupId);
  const then = sortedIds(after, groupId);
  const shared = now.filter((id) => then.includes(id));
  const expected = then.filter((id) => now.includes(id));
  const at = shared.indexOf(valueId);
  const expectedAt = expected.indexOf(valueId);

  if (at < 0) {
    return refuse('changed');
  }

  const movedAgain =
    shared[at - 1] !== expected[expectedAt - 1] &&
    shared[at + 1] !== expected[expectedAt + 1];

  if (movedAgain) {
    return refuse('order');
  }

  const old = sortedIds(before, groupId);
  const others = now.filter((id) => id !== valueId);
  const neighbor = old
    .slice(0, old.indexOf(valueId))
    .reverse()
    .find((id) => others.includes(id));

  return placeValue(
    current,
    groupId,
    valueId,
    neighbor ? others.indexOf(neighbor) + 1 : 0
  );
}

function usedKinds(groups: ProductOptionGroupFormRow[]): string {
  return groups
    .filter((group) => group.values.length > 0)
    .map((group) => group.clientId)
    .sort()
    .join();
}

function bringBack(
  current: Options,
  before: Options,
  groups: ProductOptionGroupFormRow[]
): Options | Refused {
  if (usedKinds(groups) !== usedKinds(before.groups)) {
    return refuse('kinds');
  }

  const next = withGroups(current, groups);
  const conflict = findConflict(current, next.rows);

  return conflict ? refuse(conflict) : next;
}

export function restoreValue(
  current: Options,
  before: Options,
  groupId: string,
  valueId: string
): Options | Refused {
  const group = findGroup(current, groupId);
  const oldGroup = findGroup(before, groupId);
  const oldValues = oldGroup ? sortedValues(oldGroup) : [];
  const index = oldValues.findIndex((value) => value.clientId === valueId);

  if (!group || index < 0) {
    return refuse('changed');
  }

  const old = oldValues[index];

  if (isNameTaken(group.values, valueId, old.displayName)) {
    return refuse('name');
  }

  const values = sortedValues(group);
  values.splice(index, 0, old);
  const restored = {
    ...group,
    values: values.map((value, order) => ({ ...value, sortOrder: order + 1 })),
  };

  return bringBack(
    current,
    before,
    current.groups.map((item) => (item.clientId === groupId ? restored : item))
  );
}

export function restoreGroup(
  current: Options,
  before: Options,
  groupId: string
): Options | Refused {
  const oldGroups = [...before.groups].sort(bySortOrder);
  const index = oldGroups.findIndex((group) => group.clientId === groupId);

  if (index < 0 || findGroup(current, groupId)) {
    return refuse('changed');
  }

  if (current.groups.length >= GROUP_LIMIT) {
    return refuse('limit');
  }

  if (isNameTaken(current.groups, groupId, oldGroups[index].displayName)) {
    return refuse('name');
  }

  const groups = [...current.groups].sort(bySortOrder);
  groups.splice(index, 0, oldGroups[index]);

  return bringBack(
    current,
    before,
    groups.map((group, order) => ({ ...group, sortOrder: order + 1 }))
  );
}
