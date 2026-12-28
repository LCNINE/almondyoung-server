import type { ProductOptionGroup } from '../../../../lib/services/products/products-detail.types';
import {
  toProductOptionsFormValues,
  toProductOptionsUpdateDto,
  type ProductOptionGroupFormRow,
} from '../../products-detail/components/options/product-options-model';
import type { EditorRow } from './editor-row';
import { carryRows, moveValue, splitOptionInput } from './option-values';

function group(
  id: string,
  sortOrder: number,
  names: string[]
): ProductOptionGroupFormRow {
  return {
    clientId: id,
    id: null,
    displayName: id,
    sortOrder,
    values: names.map((name, index) => ({
      clientId: name,
      id: null,
      displayName: name,
      sortOrder: index + 1,
      imageFileId: null,
    })),
  };
}

function filled(row: EditorRow, price: number): EditorRow {
  return {
    ...row,
    variantId: `variant-${row.key}`,
    price,
    membershipPrice: price - 100,
    sku: { id: `sku-${row.key}`, name: row.label },
    quantityPerSale: 3,
    saleMode: 'comingSoon',
    date: '2026-12-31',
    discontinuing: true,
    active: false,
  };
}

const inherited = {
  membershipPrice: 900,
  saleMode: 'comingSoon',
  date: '2026-12-31',
  discontinuing: true,
  active: false,
  variantId: null,
  sku: null,
  bundle: null,
  quantityPerSale: 1,
};

describe('splitOptionInput', () => {
  it('쉼표, 줄바꿈, 탭으로 나누고 겹치는 값은 뺀다', () => {
    expect(splitOptionInput('핑크, 블랙\n화이트\t핑크')).toEqual([
      '핑크',
      '블랙',
      '화이트',
    ]);
  });

  it('윈도우 줄바꿈과 빈 칸을 버린다', () => {
    expect(splitOptionInput(' 핑크\r\n\r\n,블랙, ')).toEqual(['핑크', '블랙']);
  });
});

describe('carryRows', () => {
  it('옵션이 없으면 single 한 줄이다', () => {
    expect(carryRows([], [])).toEqual([
      {
        key: 'single',
        variantId: null,
        label: '',
        price: null,
        membershipPrice: null,
        sku: null,
        bundle: null,
        quantityPerSale: 1,
        saleMode: 'backorder',
        date: null,
        discontinuing: false,
        active: true,
      },
    ]);
  });

  it('줄은 옵션 순서를 따르고 키는 값 id 를 정렬해 잇는다', () => {
    const rows = carryRows(
      [],
      [group('size', 2, ['S', 'M']), group('color', 1, ['pink', 'black'])]
    );

    expect(rows.map((row) => row.label)).toEqual([
      'pink / S',
      'pink / M',
      'black / S',
      'black / M',
    ]);
    expect(rows[0].key).toBe('S.pink');
  });

  it('값을 더하면 기존 줄은 그대로고 새 줄만 비어 있다', () => {
    const size = group('size', 2, ['S']);
    const previous = carryRows([], [group('color', 1, ['pink']), size]).map(
      (row) => filled(row, 1000)
    );

    const rows = carryRows(previous, [
      group('color', 1, ['pink', 'black']),
      size,
    ]);

    expect(rows[0]).toBe(previous[0]);
    expect(rows[1]).toMatchObject({
      label: 'black / S',
      price: null,
      sku: null,
      variantId: null,
      active: true,
    });
  });

  it('서버가 만든 줄에서 이어받은 옵션과 새로 더한 옵션의 판매 방식이 같다', () => {
    const [made] = carryRows([], []);
    const rows = carryRows(
      [{ ...made, variantId: 'variant-1', saleMode: 'backorder' }],
      [group('color', 1, ['pink', 'black'])]
    );
    const more = carryRows(rows, [group('color', 1, ['pink', 'black', 'red'])]);

    expect(more.map((row) => row.saleMode)).toEqual([
      'backorder',
      'backorder',
      'backorder',
    ]);
  });

  it('사용자가 바꾼 판매 방식은 새 옵션을 더해도 그대로다', () => {
    const color = group('color', 1, ['pink']);
    const previous = carryRows([], [color]).map(
      (row): EditorRow => ({ ...row, saleMode: 'stock' })
    );
    const rows = carryRows(previous, [group('color', 1, ['pink', 'black'])]);

    expect(rows.map((row) => row.saleMode)).toEqual(['stock', 'backorder']);
  });

  it('값 id 가 서버에서 생겨도 입력한 값이 남는다', () => {
    const color = group('color', 1, ['pink']);
    const previous = carryRows([], [color]).map((row) => filled(row, 1000));

    const rows = carryRows(previous, [
      { ...color, values: [{ ...color.values[0], id: 'server-value' }] },
    ]);

    expect(rows[0]).toBe(previous[0]);
  });

  it('옵션 종류를 더하면 가격과 판매 방식만 이어받는다', () => {
    const color = group('color', 1, ['pink']);
    const previous = carryRows([], [color]).map((row) => filled(row, 1000));

    const rows = carryRows(previous, [color, group('size', 2, ['S', 'M'])]);

    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toMatchObject({ ...inherited, price: 1000 });
    }
  });

  it('옵션이 없던 상품에 옵션을 더해도 가격을 이어받는다', () => {
    const previous = carryRows([], []).map((row) => filled(row, 1000));

    const rows = carryRows(previous, [group('color', 1, ['pink', 'black'])]);

    expect(rows.map((row) => row.price)).toEqual([1000, 1000]);
    expect(rows.map((row) => row.sku)).toEqual([null, null]);
  });

  it('옵션 종류를 지우면 보이는 첫 줄의 가격을 이어받는다', () => {
    const color = group('color', 1, ['pink']);
    const previous = carryRows([], [color, group('size', 2, ['S', 'M'])]).map(
      (row, index) => filled(row, 1000 + index * 500)
    );

    const rows = carryRows(previous, [color]);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ...inherited, price: 1000, key: 'pink' });
  });

  it('재고 묶음은 같은 줄에만 남고 옵션 종류가 바뀌면 비운다', () => {
    const color = group('color', 1, ['pink']);
    const size = group('size', 2, ['S']);
    const bundle = [
      { skuId: 'sku-1', name: '젤', quantity: 1 },
      { skuId: 'sku-2', name: '브러시', quantity: 2 },
    ];
    const withBundle = (groups: ProductOptionGroupFormRow[]) =>
      carryRows([], groups).map((row) => ({ ...row, sku: null, bundle }));

    const same = carryRows(withBundle([color]), [
      group('color', 1, ['pink', 'black']),
    ]);
    const added = carryRows(withBundle([color]), [color, size]);
    const removed = carryRows(withBundle([color, size]), [color]);

    expect(same.map((row) => row.bundle)).toEqual([bundle, null]);
    expect(added.map((row) => row.bundle)).toEqual([null]);
    expect(removed.map((row) => row.bundle)).toEqual([null]);
  });

  it('값이 아직 없는 옵션 종류는 줄에 넣지 않는다', () => {
    const color = group('color', 1, ['pink']);
    const previous = carryRows([], [color]).map((row) => filled(row, 1000));

    const rows = carryRows(previous, [color, group('size', 2, [])]);

    expect(rows[0]).toBe(previous[0]);
  });

  it('값 이름을 바꾸면 이름표만 바뀐다', () => {
    const color = group('color', 1, ['pink']);
    const previous = carryRows([], [color]).map((row) => filled(row, 1000));

    const rows = carryRows(previous, [
      { ...color, values: [{ ...color.values[0], displayName: '핑크' }] },
    ]);

    expect(rows[0]).toEqual({ ...previous[0], label: '핑크' });
  });
});

describe('moveValue', () => {
  const optionGroups: ProductOptionGroup[] = [
    {
      id: 'grp',
      displayName: 'color',
      sortOrder: 1,
      values: ['pink', 'black', 'white'].map((name, index) => ({
        id: name,
        optionGroupId: 'grp',
        displayName: name,
        sortOrder: index + 1,
      })),
    },
  ];

  it('순서를 바꿔도 가격과 재고 연결은 값을 따라가고 modifyDisplay 만 나간다', () => {
    const [color] = toProductOptionsFormValues({ optionGroups }).groups;
    const previous = carryRows([], [color]).map((row, index) =>
      filled(row, 1000 + index)
    );

    const moved = moveValue(color, 2, 0);
    const rows = carryRows(previous, [moved]);

    expect(moved.values.map((value) => value.sortOrder)).toEqual([1, 2, 3]);
    expect(rows).toEqual([previous[2], previous[0], previous[1]]);

    const { optionDiff } = toProductOptionsUpdateDto(optionGroups, {
      groups: [moved],
    });

    expect(Object.keys(optionDiff ?? {})).toEqual(['modifyDisplay']);
    expect(optionDiff?.modifyDisplay?.[0].values).toEqual([
      { optionValueId: 'white', displayName: 'white', sortOrder: 1 },
      { optionValueId: 'pink', displayName: 'pink', sortOrder: 2 },
      { optionValueId: 'black', displayName: 'black', sortOrder: 3 },
    ]);
  });
});
