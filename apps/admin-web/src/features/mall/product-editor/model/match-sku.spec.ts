import type { EditorRow } from './editor-row';
import {
  findSkuCandidates,
  isSameName,
  matchRows,
  matchTaken,
  normalizeName,
  toSkuName,
} from './match-sku';
import { NO_OPTIONS, addGroup, addValues } from './option-edits';

const PRODUCT = '젤 컬러 10ml';

function sku(name: string, id = name) {
  return { id, name };
}

function optionsOf(
  kinds: string[][],
  patch: (row: EditorRow, index: number) => EditorRow = (row) => row
) {
  const options = kinds.reduce((current, names) => {
    const next = addGroup(current);

    return addValues(next, next.groups.at(-1)?.clientId ?? '', names);
  }, NO_OPTIONS);

  return { groups: options.groups, rows: options.rows.map(patch) };
}

describe('normalizeName', () => {
  it('공백, 괄호, 빗금, 가운뎃점과 대소문자, 자모 조합의 차이를 없앤다', () => {
    expect(normalizeName('젤 [컬러] (A)/b·C'.normalize('NFD'))).toBe(
      '젤컬러abc'
    );
  });

  it.each([
    ['1호', '11호'],
    ['10ml', '100ml'],
    ['S', 'XS'],
  ])('%s 와 %s 는 다르다', (a, b) => {
    expect(normalizeName(a)).not.toBe(normalizeName(b));
  });
});

describe('findSkuCandidates', () => {
  it('상품명 10ml 의 m 은 사이즈 M 과 맞지 않는다', () => {
    expect(
      findSkuCandidates(
        { productName: PRODUCT, optionNames: ['001 누드핑크', 'M'] },
        [sku('젤 컬러 10ml [001 누드핑크]')]
      )
    ).toEqual([]);
  });

  it('대괄호 안이 옵션 이름과 모두 같으면 순서와 나누는 글자가 달라도 맞는다', () => {
    const skus = [
      sku('젤 컬러 10ml [레드 / M]', 'a'),
      sku('젤 컬러 10ML [m, 레드]', 'b'),
      sku('젤 컬러 10ml [레드] [M]', 'c'),
      sku('젤 컬러 10ml [레드 / XM]', 'd'),
      sku('젤 컬러 10ml [레드]', 'e'),
      sku('젤 컬러 10ml [레드 / M] 구포장', 'f'),
    ];

    expect(
      findSkuCandidates(
        { productName: PRODUCT, optionNames: ['레드', 'M'] },
        skus
      )
    ).toEqual(['a', 'b', 'c']);
  });

  it.each([
    ['브러쉬 50개입', '브러쉬 낱개 [핑크]'],
    ['브러쉬 50개입', '브러쉬 [핑크]'],
    ['브러쉬', '브러쉬 50개입 [핑크]'],
    ['젤 10ml', '젤 100ml [핑크]'],
    ['팁 1/2인치', '팁 12인치 [핑크]'],
    ['젤 컬러', '젤컬러 [핑크]'],
    ['젤 컬러', '젤 (컬러) [핑크]'],
  ])('%s 상품은 %s 재고와 맞지 않는다', (productName, name) => {
    expect(
      findSkuCandidates({ productName, optionNames: ['핑크'] }, [sku(name)])
    ).toEqual([]);
  });

  it.each([
    '젤 [레드] M',
    '젤 [레드',
    '젤 레드] [M]',
    '젤 [레드] / [M]',
    '젤 [[레드] [M]]',
  ])(
    '%s 는 괄호가 온전하지 않거나 괄호 밖에 글자가 있어 맞지 않는다',
    (name) => {
      for (const optionNames of [['레드'], ['레드', 'M']]) {
        expect(
          findSkuCandidates({ productName: '젤', optionNames }, [sku(name)])
        ).toEqual([]);
      }
    }
  );

  it('1호는 11호와 맞지 않는다', () => {
    const skus = [sku('붓 [11호]'), sku('붓 [1호]')];

    expect(
      findSkuCandidates({ productName: '붓', optionNames: ['1호'] }, skus)
    ).toEqual(['붓 [1호]']);
  });

  it('상품명에 대괄호가 있어도 찾는다', () => {
    expect(
      findSkuCandidates({ productName: '[신상] 붓', optionNames: ['1호'] }, [
        sku('[신상] 붓 [1호]'),
      ])
    ).toEqual(['[신상] 붓 [1호]']);
  });

  it('옵션이 없는 상품은 이름 전체가 같은 재고만 맞는다', () => {
    const skus = [sku('붓'), sku('붓 [1호]'), sku('붓 세트')];

    expect(
      findSkuCandidates({ productName: '붓', optionNames: [] }, skus)
    ).toEqual(['붓']);
    expect(
      findSkuCandidates({ productName: ' ', optionNames: [] }, skus)
    ).toEqual([]);
  });
});

describe('matchRows', () => {
  it('후보가 하나뿐인 줄만 연결하고, 둘이면 뺀다', () => {
    const { groups, rows } = optionsOf([['레드', '블루', '그린']]);
    const match = matchRows({ productName: PRODUCT, groups, rows }, [
      sku('젤 컬러 10ml [레드]'),
      sku('젤 컬러 10ml [블루]', 'b1'),
      sku('젤 컬러 10ML [블루]', 'b2'),
    ]);

    expect([...match.single]).toEqual([
      [rows[0].key, sku('젤 컬러 10ml [레드]')],
    ]);
    expect(match.unclear).toEqual([rows[1]]);
    expect(match.none).toEqual([rows[2]]);
  });

  it('재고 하나가 두 줄과 맞으면 둘 다 뺀다', () => {
    const { groups, rows } = optionsOf([['A B', 'AB']]);
    const match = matchRows({ productName: PRODUCT, groups, rows }, [
      sku('젤 컬러 10ml [AB]'),
    ]);

    expect(match.single.size).toBe(0);
    expect(match.unclear).toEqual(rows);
  });

  it('이미 연결한 줄은 건드리지 않고, 다른 줄이 쓰는 재고도 고르지 않는다', () => {
    const used = sku('젤 컬러 10ml [블루]');
    const { groups, rows } = optionsOf([['레드', '블루']], (row, index) =>
      index === 0 ? { ...row, sku: used } : row
    );
    const match = matchRows({ productName: PRODUCT, groups, rows }, [
      sku('젤 컬러 10ml [레드]'),
      used,
    ]);

    expect(match.single.size).toBe(0);
    expect(match.unclear).toEqual([rows[1]]);
  });

  it('판매 안 함인 줄은 세지 않는다', () => {
    const { groups, rows } = optionsOf([['레드']], (row) => ({
      ...row,
      active: false,
    }));

    expect(matchRows({ productName: PRODUCT, groups, rows }, [])).toEqual({
      single: new Map(),
      unclear: [],
      none: [],
    });
  });
});

it('고른 줄만 세되, 다른 줄과 겹치는지는 표 전체로 본다', () => {
  const { groups, rows } = optionsOf([['A B', 'AB', '레드']]);
  const match = matchRows(
    {
      productName: PRODUCT,
      groups,
      rows,
      scope: new Set([rows[1].key]),
    },
    [sku('젤 컬러 10ml [AB]')]
  );

  expect(match.single.size).toBe(0);
  expect(match.unclear).toEqual([rows[1]]);
  expect(match.none).toEqual([]);
});

it('이름이 겹친 두 줄이 서로의 재고와도 맞으면 둘 다 정하지 않는다', () => {
  const { groups, rows } = optionsOf([['A B', 'AB']]);
  const match = matchTaken(
    { productName: PRODUCT, groups, rows },
    new Map([
      [rows[0].key, [sku('젤 컬러 10ml [A B]')]],
      [rows[1].key, [sku('젤 컬러 10ml [AB]')]],
    ])
  );

  expect(match.single.size).toBe(0);
  expect(match.unclear).toEqual(rows);
});

it('이름을 고쳐 옵션과 맞지 않아도 겹친 재고는 그 줄의 후보다', () => {
  const { groups, rows } = optionsOf([['레드', '블루']]);
  const other = sku('고친 이름');

  expect([
    ...matchTaken(
      { productName: PRODUCT, groups, rows },
      new Map([[rows[0].key, [other]]])
    ).single,
  ]).toEqual([[rows[0].key, other]]);
});

it('새 재고 이름은 상품명 뒤 대괄호에 옵션을 넣고, 다시 찾을 수 있다', () => {
  const { groups, rows } = optionsOf([['레드'], ['M']]);
  const name = toSkuName(` ${PRODUCT} `, rows[0], groups);

  expect(name).toBe('젤 컬러 10ml [레드 / M]');
  expect(
    matchRows({ productName: PRODUCT, groups, rows }, [sku(name)]).single.size
  ).toBe(1);
  expect(isSameName(name, ` ${name}`.normalize('NFD'))).toBe(true);
  expect(isSameName(name, '젤 컬러 10ml  [레드 / M]')).toBe(false);
  expect(isSameName(name, '젤 컬러 10ml [레드 M]')).toBe(false);
});
