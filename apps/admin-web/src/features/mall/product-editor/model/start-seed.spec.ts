import { loadedFixture, versionFixture } from '../lib/version.fixture';
import { toEditorDraft, type EditorDraft } from './editor-draft';
import { changeSaleMode } from './sale-mode';
import { applySeed, isAsMade, readStockSeed } from './start-seed';

const NO_RULES = { basePriceRules: [], membershipPriceRules: [] };
const [SKU] = skusOf('젤');

function skusOf(...names: string[]) {
  return names.map((name, index) => ({ id: `sku-${index + 1}`, name }));
}

function newDraft() {
  const [variant] = versionFixture().variants;

  return toEditorDraft(
    loadedFixture({
      version: versionFixture({
        name: '새 상품',
        optionGroups: [],
        variants: [{ ...variant, optionValues: [] }],
      }),
      rules: NO_RULES,
      matchings: [
        {
          variantId: variant.id,
          exists: false,
          matching: null,
          stockPolicy: {
            preStockSellable: true,
            alwaysSellableZeroStock: false,
          },
          projection: null,
        },
      ],
    })
  );
}

describe('readStockSeed', () => {
  it('하나면 재고 이름을 상품명으로 쓰고 옵션은 만들지 않는다', () => {
    const skus = skusOf('젤 컬러 [핑크]');

    expect(readStockSeed(skus)).toEqual({
      seed: { name: '젤 컬러 [핑크]', skus, values: [] },
      repeated: [],
    });
  });

  it('상품 부분이 모두 같으면 대괄호 안을 옵션 값으로 쓴다', () => {
    const { seed } = readStockSeed(
      skusOf('젤 컬러 [핑크]', '젤 컬러 [블랙 / S] ', '젤 컬러 [화이트]')
    );

    expect(seed?.name).toBe('젤 컬러');
    expect(seed?.values).toEqual(['핑크', '블랙 / S', '화이트']);
  });

  it('자모가 풀린 이름도 같은 상품으로 본다', () => {
    const { seed } = readStockSeed(
      skusOf('젤 컬러 [핑크]', '젤 컬러 [블랙]'.normalize('NFD'))
    );

    expect(seed?.name).toBe('젤 컬러');
    expect(seed?.values).toHaveLength(2);
  });

  it.each([
    ['상품이 다르면', ['젤 컬러 [핑크]', '글루 [핑크]']],
    ['대괄호 뒤에 글자가 있으면', ['젤 컬러 [핑크]', '젤 컬러 [핑크] 구포장']],
    ['대괄호가 비면', ['젤 컬러 [핑크]', '젤 컬러 [ ]']],
    ['대괄호가 없으면', ['젤 컬러 [핑크]', '젤 컬러']],
    ['옵션 값이 겹치면', ['젤 컬러 [핑크]', '젤 컬러  [핑크]']],
  ])('%s 재고 이름 전체를 쓰고 상품명은 비운다', (_, names) => {
    const { seed } = readStockSeed(skusOf(...names));

    expect(seed?.name).toBe('');
    expect(seed?.values).toEqual(names);
  });

  it('이름까지 같은 재고는 받지 않고 어느 것인지 알려 준다', () => {
    expect(
      readStockSeed(skusOf('젤 [핑크]', '젤 [블랙]', '젤 [핑크] '))
    ).toEqual({ seed: null, repeated: ['젤 [핑크]'] });
  });
});

describe('applySeed', () => {
  it('고른 순서대로 옵션을 만들고 재고를 연결한다', () => {
    const skus = skusOf('젤 [핑크]', '젤 [블랙]', '젤 [화이트]');
    const { seed } = readStockSeed(skus);
    const draft = seed && applySeed(newDraft(), seed);

    expect(draft?.info.name).toBe('젤');
    expect(draft?.groups.map((group) => group.displayName)).toEqual(['옵션']);
    expect(
      draft?.rows.map(({ label, sku, saleMode, quantityPerSale }) => ({
        label,
        sku,
        saleMode,
        quantityPerSale,
      }))
    ).toEqual(
      ['핑크', '블랙', '화이트'].map((label, index) => ({
        label,
        sku: skus[index],
        saleMode: 'backorder',
        quantityPerSale: 1,
      }))
    );
  });

  it('하나면 옵션 없이 그 줄에 연결한다', () => {
    const skus = skusOf('젤 [핑크]');
    const { seed } = readStockSeed(skus);
    const draft = seed && applySeed(newDraft(), seed);

    expect(draft?.groups).toEqual([]);
    expect(draft?.rows).toHaveLength(1);
    expect(draft?.rows[0]).toMatchObject({ sku: skus[0], variantId: 'var-1' });
  });

  it('이름만 쓰고 왔으면 이름만 바꾼다', () => {
    const before = newDraft();
    const after = applySeed(before, { name: '글루', skus: [], values: [] });

    expect(after).toEqual({
      ...before,
      info: { ...before.info, name: '글루' },
    });
  });
});

describe('isAsMade', () => {
  const made: EditorDraft = {
    ...newDraft(),
    photos: [],
    description: null,
    info: {
      ...newDraft().info,
      brand: '',
      categoryIds: [],
      primaryCategoryId: null,
    },
  };

  it('만든 그대로면 참이다', () => {
    expect(isAsMade(made, NO_RULES)).toBe(true);
  });

  it.each<[string, Partial<EditorDraft>]>([
    ['이름', { info: { ...made.info, name: '다른 이름' } }],
    ['검색 제목', { info: { ...made.info, seoTitle: '제목' } }],
    ['상품정보', { info: { ...made.info, productInfo: { origin: '한국' } } }],
    ['사진', { photos: ['p1'] }],
    ['설명', { description: '설명' }],
    ['가격', { rows: made.rows.map((row) => ({ ...row, price: 1000 })) }],
    ['재고', { rows: made.rows.map((row) => ({ ...row, sku: SKU })) }],
    [
      '판매 여부',
      { rows: made.rows.map((row) => ({ ...row, active: false })) },
    ],
    [
      '판매 방식',
      { rows: made.rows.map((row) => changeSaleMode(row, 'stock')) },
    ],
    [
      '단종 예정',
      { rows: made.rows.map((row) => ({ ...row, discontinuing: true })) },
    ],
    [
      '재입고 예정일',
      { rows: made.rows.map((row) => ({ ...row, date: '2027-01-10' })) },
    ],
  ])('%s 하나만 바뀌어도 거짓이다', (_name, change) => {
    expect(isAsMade({ ...made, ...change }, NO_RULES)).toBe(false);
  });

  it('표에 보이지 않는 가격 규칙이 있으면 거짓이다', () => {
    expect(
      isAsMade(made, {
        ...NO_RULES,
        basePriceRules: [
          {
            id: 'rule-1',
            layer: 'base_price',
            scopeType: 'all_variants',
            scopeTargetIds: null,
            operationType: 'scale',
            operationValue: 100,
            order: 1,
            createdAt: '',
            updatedAt: '',
          },
        ],
      })
    ).toBe(false);
  });

  it('가격 규칙을 볼 수 없으면 나머지로 정한다', () => {
    expect(isAsMade(made, null)).toBe(true);
  });
});
