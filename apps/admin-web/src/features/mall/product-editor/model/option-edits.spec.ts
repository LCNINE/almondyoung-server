import type { EditorRow } from './editor-row';
import {
  NO_OPTIONS,
  UNDO_REFUSALS,
  addGroup,
  addValues,
  placeValue,
  removeGroup,
  removeValue,
  renameValue,
  renameGroup,
  sortValues,
  sortedValues,
  type Options,
  type Refused,
  undoStructure,
} from './option-edits';
import { toEditorDraft, toEditorForm } from './editor-draft';
import { fillRows, pastePrices, revertRows } from './row-edits';
import { loadedFixture } from '../lib/version.fixture';
import {
  assignIds,
  createSavedState,
  planMatchings,
  type LoadedEditor,
} from '../lib/save-plan';

function setup(...names: string[][]): Options {
  return names.reduce<Options>((options, values) => {
    const next = addGroup(options);
    const { clientId } = next.groups[next.groups.length - 1];

    return addValues(next, clientId, values);
  }, NO_OPTIONS);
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

function restored(result: Options | Refused): Options {
  if ('reason' in result) {
    throw new Error(result.reason);
  }

  return result;
}

function editRow(
  options: Options,
  label: string,
  patch: Partial<EditorRow>
): Options {
  return {
    ...options,
    rows: options.rows.map((row) =>
      row.label === label ? { ...row, ...patch } : row
    ),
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
    const [first, second] = group.values;
    const removed = removeValue(before, group.clientId, second.clientId);
    const edited = renameValue(
      editRow(removed, '가', { price: 50 }),
      group.clientId,
      first.clientId,
      '라'
    );
    const undone = restored(undoStructure(edited, before, removed));

    expect(summary(undone.rows)).toEqual([
      ['라', 50, 'sku-0'],
      ['나', 2000, 'sku-1'],
      ['다', 3000, 'sku-2'],
    ]);
  });

  it('같은 이름이 새로 생겼으면 되돌리지 않는다', () => {
    const before = setup(['가', '나']);
    const [group] = before.groups;
    const [first, second] = group.values;
    const removed = removeValue(before, group.clientId, first.clientId);
    const renamed = renameValue(removed, group.clientId, second.clientId, '가');

    expect(undoStructure(renamed, before, removed)).toEqual({
      reason: UNDO_REFUSALS.name,
    });
  });

  it('지운 종류를 되돌리면 조합의 입력값이 돌아온다', () => {
    const before = priced(setup(['핑크'], ['S', 'M']));
    const removed = removeGroup(before, before.groups[1].clientId);
    const undone = restored(undoStructure(removed, before, removed));

    expect(removed.rows).toHaveLength(1);
    expect(summary(undone.rows)).toEqual(summary(before.rows));
    expect(undoStructure(undone, before, removed)).toEqual({
      reason: UNDO_REFUSALS.changed,
    });
  });

  it('그 사이 옵션의 구조가 바뀌었으면 어떤 되돌리기도 하지 않는다', () => {
    const before = setup(['다', '가', '나']);
    const { clientId, values } = before.groups[0];
    const id = values[0].clientId;

    for (const after of [
      sortValues(before, clientId),
      placeValue(before, clientId, id, 1),
      removeValue(before, clientId, id),
      removeGroup(before, clientId),
    ]) {
      expect(namesOf(restored(undoStructure(after, before, after)))).toEqual([
        '다',
        '가',
        '나',
      ]);

      for (const later of [
        addGroup(after),
        ...after.groups.flatMap((group) => [
          addValues(after, clientId, ['라']),
          removeValue(after, clientId, values[1].clientId),
          placeValue(after, clientId, values[2].clientId, 0),
          placeValue(
            addValues(after, clientId, ['라']),
            clientId,
            group.values[0].clientId,
            1
          ),
        ]),
      ]) {
        expect(undoStructure(later, before, after)).toEqual({
          reason: UNDO_REFUSALS.changed,
        });
      }
    }
  });

  it('이름순은 숫자를 크기로 비교하고 되돌릴 수 있다', () => {
    const before = setup(['10호', '2호', '1호']);
    const { clientId } = before.groups[0];
    const sorted = sortValues(before, clientId);

    expect(namesOf(sorted)).toEqual(['1호', '2호', '10호']);
    expect(sortValues(sorted, clientId)).toBe(sorted);
    expect(namesOf(restored(undoStructure(sorted, before, sorted)))).toEqual([
      '10호',
      '2호',
      '1호',
    ]);
  });

  it('값을 둘 지웠으면 나중 것부터 되돌리고, 합쳐진 줄에서 고친 가격이 남는다', () => {
    const before = priced(setup(['핑크'], ['S', 'M']));
    const { clientId, values } = before.groups[1];
    const first = removeValue(before, clientId, values[0].clientId);
    const second = removeValue(first, clientId, values[1].clientId);
    const edited = editRow(second, '핑크', { price: 700 });

    expect(undoStructure(edited, before, first)).toEqual({
      reason: UNDO_REFUSALS.changed,
    });

    const one = restored(undoStructure(edited, first, second));

    expect(summary(one.rows)).toEqual([['핑크 / M', 700, 'sku-1']]);
    expect(summary(restored(undoStructure(one, before, first)).rows)).toEqual([
      ['핑크 / S', 1000, 'sku-0'],
      ['핑크 / M', 700, 'sku-1'],
    ]);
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

describe('끝내지 않은 옵션 종류', () => {
  const single = loadedFixture();
  const bundle: LoadedEditor = {
    ...single,
    matchings:
      single.matchings?.map((item) => ({
        ...item,
        matching: item.matching && {
          ...item.matching,
          links: [
            { skuId: 'sku-a', skuName: '브러쉬', quantity: 1 },
            { skuId: 'sku-b', skuName: '글루', quantity: 3 },
          ],
        },
      })) ?? null,
  };

  it.each([
    ['재고 하나', single],
    ['묶음', bundle],
  ])(
    '이름 없는 종류에 값을 넣었다가 지워도 %s 연결을 끊지 않는다',
    (_, loaded) => {
      const draft = toEditorDraft(loaded);
      const saved = createSavedState(loaded);
      const plan = (options: Options) =>
        planMatchings(
          assignIds(toEditorForm({ ...draft, ...options }), saved),
          saved,
          'm-1'
        );
      const added = addGroup(draft);
      const { clientId } = added.groups[1];
      const filled = addValues(added, clientId, ['S', 'M']);

      expect(plan(filled)).toEqual([]);

      const removed = removeGroup(filled, clientId);

      expect(plan(removed)).toEqual([]);
      expect(removed.rows.map((row) => [row.sku, row.bundle])).toEqual(
        draft.rows.map((row) => [row.sku, row.bundle])
      );
    }
  );

  it('나뉜 줄에서 고친 가격은 종류를 지워도 남는다', () => {
    const before = priced(setup(['핑크']));
    const added = addGroup(before);
    const { clientId } = added.groups[1];
    const filled = addValues(added, clientId, ['S']);
    const removed = removeGroup(
      editRow(filled, '핑크 / S', { price: 1500 }),
      clientId
    );

    expect(summary(removed.rows)).toEqual([['핑크', 1500, 'sku-0']]);
  });
});

describe('되돌리기와 그 뒤에 고친 것', () => {
  function collapse(prices: [number, number]) {
    const before = priced(setup(['핑크'], ['S', 'M']));
    before.rows = before.rows.map((row, index) => ({
      ...row,
      price: prices[index],
    }));
    const { clientId } = before.groups[1];

    return { before, removed: removeGroup(before, clientId) };
  }

  it('종류를 되돌려도 합쳐진 줄에서 고친 것은 남는다', () => {
    const { before, removed } = collapse([1000, 1000]);
    const edited = editRow(removed, '핑크', { price: 1500 });
    const undone = restored(undoStructure(edited, before, removed));

    expect(summary(undone.rows)).toEqual([
      ['핑크 / S', 1500, 'sku-0'],
      ['핑크 / M', 1500, 'sku-1'],
    ]);
  });

  it('줄마다 다르던 값을 하나로 고쳤으면 되돌리지 않는다', () => {
    const { before, removed } = collapse([1000, 2000]);

    expect(
      undoStructure(editRow(removed, '핑크', { price: 1500 }), before, removed)
    ).toEqual({ reason: UNDO_REFUSALS.values });
    expect(
      summary(restored(undoStructure(removed, before, removed)).rows)
    ).toEqual(summary(before.rows));
  });

  it('합쳐진 줄에 재고를 연결했으면 되돌리지 않는다', () => {
    const { before, removed } = collapse([1000, 1000]);

    expect(
      undoStructure(
        editRow(removed, '핑크', { sku: { id: 'new', name: '새 재고' } }),
        before,
        removed
      )
    ).toEqual({ reason: UNDO_REFUSALS.links });
  });

  it('이미 있는 이름으로는 바꾸지 않는다', () => {
    const options = setup(['가', '나'], ['다']);
    const [first, second] = options.groups;
    const named = renameGroup(options, first.clientId, '색상');

    expect(
      renameValue(named, first.clientId, first.values[1].clientId, ' 가 ')
    ).toBe(named);
    expect(renameGroup(named, second.clientId, '색상')).toBe(named);
    expect(
      renameValue(named, second.clientId, second.values[0].clientId, '가')
    ).not.toBe(named);
  });
});

describe('fillRows 와 revertRows', () => {
  it('품절로 바꾼 뒤 고친 재입고 예정일은 되돌려도 남는다', () => {
    const { rows: before } = setup(['가']);
    const after = fillRows(
      before,
      new Set([before[0].key]),
      { saleMode: 'soldOut' },
      new Map()
    );
    const later = after.map((row) => ({ ...row, date: '2027-05-05' }));

    expect(revertRows(later, before, after)).toEqual([
      { ...before[0], date: '2027-05-05' },
    ]);
  });

  it('바뀌는 값이 없는 줄은 그대로 둔다', () => {
    const { rows } = priced(setup(['가', '나']));

    expect(
      fillRows(rows, new Set([rows[0].key]), { price: 1000 }, new Map())[0]
    ).toBe(rows[0]);
    expect(pastePrices(rows, new Map([[rows[0].key, {}]]))[0]).toBe(rows[0]);
  });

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
