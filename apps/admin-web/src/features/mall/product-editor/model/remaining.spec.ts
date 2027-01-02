import { loadedFixture, versionFixture } from '../lib/version.fixture';
import { toEditorDraft } from './editor-draft';
import { getRemaining, type RemainingKey } from './remaining';

function missingOf(
  loaded = loadedFixture(),
  change: Partial<ReturnType<typeof toEditorDraft>> = {}
): Partial<Record<RemainingKey, number>> {
  const items = getRemaining({ ...toEditorDraft(loaded), ...change }, loaded);

  return Object.fromEntries(
    items
      .filter((item) => item.missing > 0)
      .map((item) => [item.key, item.missing])
  );
}

describe('getRemaining', () => {
  it('다 채웠으면 남은 일이 없다', () => {
    expect(missingOf()).toEqual({});
  });

  it('빈 판매가와 연결 안 된 재고를 센다', () => {
    const loaded = loadedFixture();
    const rows = toEditorDraft(loaded).rows.map((row) => ({
      ...row,
      price: null,
      sku: null,
    }));

    expect(missingOf(loaded, { rows })).toEqual({ price: 2, stock: 2 });
  });

  it('판매 안 함으로 둔 옵션은 세지 않는다', () => {
    const loaded = loadedFixture();
    const rows = toEditorDraft(loaded).rows.map((row, index) =>
      index === 0 ? { ...row, active: false, price: null, sku: null } : row
    );

    expect(missingOf(loaded, { rows })).toEqual({});
  });

  it('재고를 세지 않는 상품은 재고 연결을 묻지 않는다', () => {
    const version = versionFixture({ fulfillmentKind: 'digital' });
    const loaded = loadedFixture({ version });
    const rows = toEditorDraft(loaded).rows.map((row) => ({
      ...row,
      sku: null,
    }));

    expect(missingOf(loaded, { rows })).toEqual({});
  });

  it('읽지 못한 판매가와 재고 연결은 채웠다고 하지 않고 모른다고 한다', () => {
    const loaded = loadedFixture({ rules: null, matchings: null });
    const items = getRemaining(toEditorDraft(loaded), loaded);

    expect(
      items.filter((item) => item.unknown).map((item) => item.key)
    ).toEqual(['price', 'stock']);
    expect(missingOf(loaded)).toEqual({});
  });

  it('표에서 못 고치는 가격 규칙은 규칙으로 센다', () => {
    const loaded = loadedFixture();
    const [first] = loaded.rules?.basePriceRules ?? [];

    first.operationType = 'offset';

    expect(missingOf(loaded)).toEqual({});

    loaded.rules?.basePriceRules.pop();

    expect(missingOf(loaded)).toEqual({ price: 1 });
  });

  it('가격 규칙이 있어도 지금 파는 옵션의 판매가만 센다', () => {
    const loaded = loadedFixture();
    const { rows } = toEditorDraft(loaded);
    const [first] = loaded.rules?.basePriceRules ?? [];
    first.operationType = 'offset';
    loaded.rules?.basePriceRules.pop();

    expect(
      missingOf(loaded, {
        rows: rows.map((row, index) => ({ ...row, active: index === 0 })),
      })
    ).toEqual({});
    expect(
      missingOf(loaded, {
        rows: rows.map((row) => ({ ...row, active: false })),
      })
    ).toEqual({ price: 1 });
    expect(
      missingOf(loaded, {
        rows: [...rows, { ...rows[1], key: 'new', variantId: null }],
      })
    ).toEqual({ price: 2 });
  });

  it('옵션 이름에 건 가격 규칙은 새로 넣은 옵션에도 셈한다', () => {
    const loaded = loadedFixture();
    const { rows } = toEditorDraft(loaded);
    loaded.rules?.basePriceRules.forEach((rule, index) => {
      rule.scopeType = 'with_option';
      rule.scopeTargetIds = [`v-${index + 1}`];
    });

    expect(
      missingOf(loaded, {
        rows: rows.map((row) => ({ ...row, variantId: null })),
      })
    ).toEqual({});
  });

  it('이름, 카테고리, 사진, 상세설명이 비면 알려 준다', () => {
    const version = versionFixture({
      name: '',
      categories: [],
      images: [],
      description: null,
    });

    expect(missingOf(loadedFixture({ version }))).toEqual({
      name: 1,
      category: 1,
      photos: 1,
      description: 1,
    });
  });
});
