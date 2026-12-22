import type { EditorRow } from './editor-row';
import {
  addGroup,
  addValues,
  placeValue,
  removeGroup,
  removeValue,
  renameValue,
  reorderValues,
  restoreGroup,
  restoreValue,
  sortValues,
  sortedValues,
  type Options,
} from './option-edits';
import { fillRows, revertRows } from './row-edits';

function setup(...names: string[][]): Options {
  return names.reduce<Options>(
    (options, values) => {
      const next = addGroup(options);
      const { clientId } = next.groups[next.groups.length - 1];

      return addValues(next, clientId, values);
    },
    { groups: [], rows: [] }
  );
}

function namesOf(options: Options, index = 0): string[] {
  return sortedValues(options.groups[index]).map((value) => value.displayName);
}

function priced(options: Options): Options {
  return {
    ...options,
    rows: options.rows.map((row, index) => ({
      ...row,
      variantId: `variant-${index}`,
      price: (index + 1) * 1000,
      sku: { id: `sku-${index}`, name: row.label },
    })),
  };
}

function summary(rows: EditorRow[]) {
  return rows.map((row) => [row.label, row.price, row.sku?.id ?? null]);
}

describe('옵션 고치기', () => {
  it('새 종류는 값 없이 시작하고 표의 값을 지우지 않는다', () => {
    const before = priced(setup(['핑크']));
    const after = addGroup(before);

    expect(after.groups[1].values).toEqual([]);
    expect(after.rows).toEqual(before.rows);
  });

  it('이미 있는 값은 다시 넣지 않는다', () => {
    const options = setup(['핑크']);
    const { clientId } = options.groups[0];

    expect(namesOf(addValues(options, clientId, ['핑크', '블랙']))).toEqual([
      '핑크',
      '블랙',
    ]);
    expect(addValues(options, clientId, ['핑크'])).toBe(options);
  });

  it('이름을 고치면 그 줄의 이름만 바뀐다', () => {
    const before = priced(setup(['핑크', '블랙']));
    const [group] = before.groups;
    const after = renameValue(
      before,
      group.clientId,
      group.values[0].clientId,
      '레드'
    );

    expect(after.rows.map((row) => row.label)).toEqual(['레드', '블랙']);
    expect(after.rows[1]).toBe(before.rows[1]);
  });

  it('지운 값을 되돌리면 입력값도 돌아오고, 그 사이 고친 것은 남는다', () => {
    const before = priced(setup(['가', '나', '다']));
    const [group] = before.groups;
    const [, second] = group.values;
    const removed = removeValue(before, group.clientId, second.clientId);
    const edited: Options = {
      ...addValues(removed, group.clientId, ['라']),
    };
    edited.rows = edited.rows.map((row) =>
      row.label === '가' ? { ...row, price: 50 } : row
    );
    const restored = restoreValue(
      edited,
      before,
      group.clientId,
      second.clientId
    );

    expect(restored && summary(restored.rows)).toEqual([
      ['가', 50, 'sku-0'],
      ['나', 2000, 'sku-1'],
      ['다', 3000, 'sku-2'],
      ['라', null, null],
    ]);
  });

  it('같은 이름이 새로 생겼거나 종류가 없으면 되돌리지 않는다', () => {
    const before = setup(['가', '나']);
    const [group] = before.groups;
    const [first] = group.values;
    const removed = removeValue(before, group.clientId, first.clientId);

    expect(
      restoreValue(
        addValues(removed, group.clientId, ['가']),
        before,
        group.clientId,
        first.clientId
      )
    ).toBeNull();
    expect(
      restoreValue(
        removeGroup(removed, group.clientId),
        before,
        group.clientId,
        first.clientId
      )
    ).toBeNull();
  });

  it('지운 종류를 되돌리면 조합의 입력값이 돌아온다', () => {
    const before = priced(setup(['핑크'], ['S', 'M']));
    const { clientId } = before.groups[1];
    const removed = removeGroup(before, clientId);
    const restored = restoreGroup(removed, before, clientId);

    expect(removed.rows).toHaveLength(1);
    expect(restored && summary(restored.rows)).toEqual(summary(before.rows));
    expect(restored && restoreGroup(restored, before, clientId)).toBeNull();
  });

  it('종류가 이미 셋이면 되돌리지 않는다', () => {
    const before = setup(['가'], ['나'], ['다']);
    const { clientId } = before.groups[0];
    const removed = removeGroup(before, clientId);

    expect(restoreGroup(addGroup(removed), before, clientId)).toBeNull();
  });

  it('이름순은 숫자를 크기로 비교하고, 되돌려도 새로 넣은 값은 남는다', () => {
    const before = setup(['10호', '2호', '1호']);
    const [group] = before.groups;
    const sorted = sortValues(before, group.clientId);

    expect(namesOf(sorted)).toEqual(['1호', '2호', '10호']);
    expect(sortValues(sorted, group.clientId)).toBe(sorted);

    const undone = reorderValues(
      addValues(sorted, group.clientId, ['3호']),
      group.clientId,
      group.values.map((value) => value.clientId)
    );

    expect(namesOf(undone)).toEqual(['10호', '2호', '1호', '3호']);
  });

  it('값 하나만 옮기고, 그 값이 사라졌으면 그대로 둔다', () => {
    const before = setup(['가', '나', '다']);
    const [group] = before.groups;
    const [first] = group.values;
    const moved = placeValue(before, group.clientId, first.clientId, 2);

    expect(namesOf(moved)).toEqual(['나', '다', '가']);

    const removed = removeValue(moved, group.clientId, first.clientId);

    expect(placeValue(removed, group.clientId, first.clientId, 0)).toBe(
      removed
    );
  });
});

describe('fillRows 와 revertRows', () => {
  it('비운 값은 그대로 두고 고른 줄에만 넣는다', () => {
    const { rows } = priced(setup(['가', '나']));
    const filled = fillRows(
      rows,
      new Set([rows[0].key]),
      { membershipPrice: 500 },
      new Map()
    );

    expect(filled[0]).toEqual({ ...rows[0], membershipPrice: 500 });
    expect(filled[1]).toBe(rows[1]);
  });

  it('되돌리면 그 뒤에 고친 값은 남긴다', () => {
    const { rows: before } = priced(setup(['가', '나']));
    const after = fillRows(
      before,
      new Set(before.map((row) => row.key)),
      { price: 100, saleMode: 'comingSoon' },
      new Map()
    );
    const later = after.map((row, index) => ({
      ...row,
      price: index === 0 ? 777 : row.price,
      date: '2027-01-01',
      discontinuing: true,
    }));

    expect(revertRows(later, before, after)).toEqual([
      { ...before[0], price: 777, discontinuing: true },
      { ...before[1], discontinuing: true },
    ]);
  });
});
