import type { PricingRulesResponseDto } from '@/lib/types/dto/products';
import type { LoadedVersion } from '../lib/save-plan';
import { loadedFixture, versionFixture } from '../lib/version.fixture';
import { compareExtras, findOldRows, listChanges } from './editor-diff';
import { toEditorDraft, type EditorDraft } from './editor-draft';
import type { EditorRow } from './editor-row';

const live = loadedFixture();
const before = toEditorDraft(live);

function changesOf(
  after: EditorDraft,
  loaded: Partial<LoadedVersion> = {},
  active: LoadedVersion = live
) {
  return listChanges(active, { ...active, ...loaded }, after);
}

function withRow(index: number, change: Partial<EditorRow>): EditorDraft {
  return {
    ...before,
    rows: before.rows.map((row, at) =>
      at === index ? { ...row, ...change } : row
    ),
  };
}

function withValues(
  change: (
    values: EditorDraft['groups'][number]['values']
  ) => EditorDraft['groups'][number]['values']
): EditorDraft {
  return {
    ...before,
    groups: before.groups.map((group) => ({
      ...group,
      values: change(group.values),
    })),
  };
}

describe('listChanges', () => {
  it('같으면 바뀐 것이 없다', () => {
    expect(changesOf(before)).toEqual([]);
  });

  it('옵션마다 가격, 재고 연결, 판매 방식의 옛 값과 새 값을 준다', () => {
    const after = withRow(0, {
      price: 1500,
      membershipPrice: 1200,
      sku: { id: 'sku-9', name: '새 재고' },
      quantityPerSale: 3,
      saleMode: 'comingSoon',
      date: '2027-01-01',
      discontinuing: true,
      active: false,
    });

    expect(changesOf(after)).toEqual([
      { label: '값1 판매가', before: '1,000원', after: '1,500원' },
      { label: '값1 멤버십가', before: '없음', after: '1,200원' },
      {
        label: '값1 재고 연결',
        before: '재고 (1개 팔리면 2개)',
        after: '새 재고 (1개 팔리면 3개)',
      },
      {
        label: '값1 판매 방식',
        before: '재고만큼만 판매',
        after: '출시 예정 (2027-01-01)',
      },
      { label: '값1 단종 예정 표시', before: '끔', after: '켬' },
      { label: '값1 판매 여부', before: '판매', after: '판매 안 함' },
    ]);
  });

  it('빠지는 수량이나 날짜만 바뀌어도 알려 준다', () => {
    expect(changesOf(withRow(0, { quantityPerSale: 1 }))).toEqual([
      {
        label: '값1 재고 연결',
        before: '재고 (1개 팔리면 2개)',
        after: '재고',
      },
    ]);
    expect(changesOf(withRow(0, { date: '2027-01-01' }))).toEqual([
      {
        label: '값1 판매 방식',
        before: '재고만큼만 판매',
        after: '재고만큼만 판매 (2027-01-01)',
      },
    ]);
  });

  it('이름은 같고 다른 재고면 바뀐 재고로 본다', () => {
    const after = withRow(0, { sku: { id: 'other', name: '재고' } });

    expect(changesOf(after)).toHaveLength(1);
  });

  it('옵션 이름, 순서, 사진을 알려 준다', () => {
    const renamed = withValues(([first, ...rest]) => [
      { ...first, displayName: '핑크', imageFileId: 'photo-1' },
      ...rest,
    ]);
    const reordered = withValues(([first, second]) => [
      { ...first, sortOrder: 2 },
      { ...second, sortOrder: 1 },
    ]);

    expect(changesOf(renamed)).toEqual([
      { label: '옵션 이름', before: '값1', after: '핑크' },
      { label: '핑크 사진', before: null, after: null },
    ]);
    expect(changesOf(reordered)).toEqual([
      { label: '옵션 순서', before: null, after: null },
    ]);
  });

  it('늘고 준 옵션을 알려 준다', () => {
    const [first, second] = before.rows;
    const after: EditorDraft = {
      ...withValues(([value]) => [
        value,
        { ...value, clientId: 'new-1', id: null, displayName: '그린' },
      ]),
      rows: [
        first,
        { ...second, key: 'new-1', variantId: null, label: '그린' },
      ],
    };

    expect(changesOf(after)).toEqual([
      { label: '옵션 삭제', before: '값2', after: null },
      { label: '옵션 추가', before: null, after: '그린' },
    ]);
  });

  it('판매 안 함으로 번호가 바뀐 옵션도 같은 옵션으로 본다', () => {
    const after = withRow(0, { variantId: 'clone-1', active: false });

    expect(changesOf(after)).toEqual([
      { label: '값1 판매 여부', before: '판매', after: '판매 안 함' },
    ]);
  });

  it('상품 정보는 항목마다 한 줄로 알려 준다', () => {
    const after: EditorDraft = {
      ...before,
      info: {
        ...before.info,
        name: '새 이름',
        categoryIds: ['cat-2'],
        supplyPriceText: '700',
        isOverseas: true,
        seoTitle: '제목',
        shippingGroupCode: 'free',
        productInfo: { origin: '한국' },
      },
      photos: ['p2', 'p1', 'p3'],
      description: '새 설명',
    };

    expect(changesOf(after).map((change) => change.label)).toEqual([
      '상품명',
      '카테고리',
      '사진',
      '공급가',
      '해외직구',
      '배송비 그룹',
      '검색 노출',
      '상품정보 표',
      '상세설명',
    ]);
    expect(changesOf(after)[0]).toEqual({
      label: '상품명',
      before: '젤 네일',
      after: '새 이름',
    });
  });

  it('화면에서 고칠 수 없는 구매 제한과 태그도 빠뜨리지 않는다', () => {
    const version = versionFixture({
      maxQuantity: 3,
      tagValues: [{ id: 'tag-1' }],
    });

    expect(changesOf(before, { version }).map(({ label }) => label)).toEqual([
      '구매 제한',
      '태그',
    ]);
  });

  it('표로 못 고치는 가격 규칙은 한 줄로 알려 준다', () => {
    const rules = (operationValue: number): PricingRulesResponseDto => ({
      basePriceRules: [
        {
          id: `rule-${operationValue}`,
          layer: 'base_price',
          scopeType: 'all_variants',
          scopeTargetIds: null,
          operationType: 'scale',
          operationValue,
          order: 1,
          createdAt: '',
          updatedAt: '',
        },
      ],
      membershipPriceRules: [],
    });
    const active = { ...live, rules: rules(10) };

    expect(changesOf(before, { rules: rules(20) }, active)).toEqual([
      { label: '가격 규칙', before: null, after: null },
    ]);
    expect(
      changesOf(
        before,
        {
          rules: {
            basePriceRules: [
              { ...rules(10).basePriceRules[0], id: 'copied', order: 5 },
            ],
            membershipPriceRules: [],
          },
        },
        active
      )
    ).toEqual([]);
  });
});

describe('findOldRows', () => {
  it('줄마다 판매 중인 값을 찾고 새 옵션에는 주지 않는다', () => {
    const after: EditorDraft = {
      ...before,
      rows: [
        { ...before.rows[0], variantId: 'clone-1', price: 1 },
        { ...before.rows[1], key: 'new-1' },
      ],
    };

    expect(findOldRows(before, after)).toEqual(
      new Map([[before.rows[0].key, before.rows[0]]])
    );
  });
});

describe('compareExtras', () => {
  const addon = {
    masterId: 'm-2',
    variantId: 'a-1',
    label: null,
    sortOrder: 1,
    productName: '',
    optionText: '',
    price: 100,
    sellableQuantity: 3,
    thumbnail: null,
    isAddonOnly: false,
  };
  const discount = {
    id: 'd-1',
    enabled: true,
    startsOn: null,
    endsOn: null,
    tiers: [{ minQuantity: 2, regularRateBp: 100, membershipRateBp: 0 }],
  };

  it('추가 상품과 수량 할인이 바뀌었는지 본다', () => {
    const extras = { addons: [addon], discount };

    expect(
      compareExtras(extras, {
        addons: [{ ...addon, sellableQuantity: 1 }],
        discount: { ...discount, id: 'd-2', variantOverrides: [] },
      })
    ).toEqual([]);
    expect(
      compareExtras(extras, { addons: [], discount: null }).map(
        ({ label }) => label
      )
    ).toEqual(['추가 상품', '수량 할인']);
  });
});
