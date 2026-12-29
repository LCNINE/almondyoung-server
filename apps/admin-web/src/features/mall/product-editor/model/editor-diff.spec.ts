import type { StockPolicyDto } from '@/lib/types/dto/matching';
import type { PricingRulesResponseDto } from '@/lib/types/dto/products';
import type { LoadedVersion } from '../lib/save-plan';
import { loadedFixture, versionFixture } from '../lib/version.fixture';
import {
  compareExtras,
  compareMembershipPurchase,
  compareOption,
  compareStock,
  findOldRows,
  listChanges,
} from './editor-diff';
import { toEditorDraft, type EditorDraft } from './editor-draft';
import type { EditorRow } from './editor-row';
import { NEW_POLICY, readSale } from './sale-mode';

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
        after: '출시 예정',
      },
      { label: '값1 출시일', before: '없음', after: '2027-01-01' },
      { label: '값1 단종 예정 표시', before: '끔', after: '켬' },
      { label: '값1 판매 여부', before: '판매', after: '판매 안 함' },
    ]);
  });

  it('공급가와 시장가는 쉼표를 넣어 써도 견주고, 0원과 빈 칸을 가린다', () => {
    const withMoney = (supplyPriceText: string, marketPriceText: string) => ({
      ...before,
      info: { ...before.info, supplyPriceText, marketPriceText },
    });

    expect(changesOf(withMoney('1,800', '0'))).toEqual([
      { label: '공급가', before: '없음', after: '1,800원' },
      { label: '시장가', before: '없음', after: '0원' },
    ]);
    expect(
      changesOf(
        withMoney('1,800', '0'),
        {},
        loadedFixture({
          version: versionFixture({ supplyPrice: 1800, marketPrice: 0 }),
        })
      )
    ).toEqual([]);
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
      { label: '값1 재입고 예정일', before: '없음', after: '2027-01-01' },
    ]);
  });

  it('이름은 같고 다른 재고면 코드를 붙여 알려 준다', () => {
    const linked = {
      ...before,
      rows: before.rows.map((row) => ({
        ...row,
        sku: { id: 'sku-var-1', name: '재고', code: 'A-1' },
      })),
    };
    const other = { id: 'other', name: '재고', code: 'B-1' };
    const active: LoadedVersion = {
      ...live,
      matchings:
        live.matchings?.map((item) => ({
          ...item,
          matching: item.matching && {
            ...item.matching,
            links: [
              {
                skuId: 'sku-var-1',
                skuName: '재고',
                skuCode: 'A-1',
                quantity: 2,
              },
            ],
          },
        })) ?? null,
    };

    expect(
      changesOf(
        {
          ...linked,
          rows: linked.rows.map((row, index) =>
            index === 0 ? { ...row, sku: other } : row
          ),
        },
        {},
        active
      )
    ).toEqual([
      {
        label: '값1 재고 연결',
        before: '재고 (1개 팔리면 2개) · 코드 A-1',
        after: '재고 (1개 팔리면 2개) · 코드 B-1',
      },
    ]);
  });

  it('이름이 같은 다른 재고면 수량이 달라도 코드를 붙이고, 수량만 바뀌면 붙이지 않는다', () => {
    const [row] = before.rows;
    const old = {
      ...row,
      sku: { id: 'a', name: '재고', code: 'A-1' },
      quantityPerSale: 2,
    };

    expect(
      compareStock(old, {
        ...old,
        sku: { id: 'b', name: '재고', code: 'B-1' },
        quantityPerSale: 3,
      })
    ).toEqual({
      before: '재고 (1개 팔리면 2개) · 코드 A-1',
      after: '재고 (1개 팔리면 3개) · 코드 B-1',
    });
    expect(compareStock(old, { ...old, quantityPerSale: 3 })).toEqual({
      before: '재고 (1개 팔리면 2개)',
      after: '재고 (1개 팔리면 3개)',
    });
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
      { label: '색상 순서', before: '값1, 값2', after: '값2, 값1' },
    ]);
  });

  it('늘고 준 옵션을 알려 준다', () => {
    const [first, second] = before.rows;
    const after: EditorDraft = {
      ...withValues(([value]) => [
        value,
        {
          ...value,
          clientId: 'new-1',
          id: null,
          displayName: '그린',
          imageFileId: 'photo-1',
        },
      ]),
      rows: [
        first,
        {
          ...second,
          key: 'new-1',
          variantId: null,
          label: '그린',
          price: 3000,
          membershipPrice: 2500,
          saleMode: 'comingSoon',
          date: '2027-01-01',
          active: false,
        },
      ],
    };

    expect(changesOf(after)).toEqual([
      { label: '옵션 삭제', before: '값2', after: null },
      {
        label: '그린 옵션 추가',
        before: null,
        after:
          '판매가 3,000원 · 멤버십가 2,500원 · 재고 연결 재고 (1개 팔리면 2개) · 판매 방식 출시 예정 (2027-01-01) · 사진 있음 · 판매 안 함',
      },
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

  it('상세설명 모양만 바꿔도 바뀐 점으로 알려 준다', () => {
    expect(changesOf({ ...before, descriptionLayout: 'photo' })).toEqual([
      { label: '상세설명 모양', before: '지금', after: '사진 중심' },
    ]);
  });

  it('화면에서 고칠 수 없는 구매 제한과 태그도 빠뜨리지 않는다', () => {
    const version = versionFixture({
      maxQuantity: 3,
      tagValues: [{ id: 'tag-1' }],
    });

    expect(changesOf(before, { version })).toEqual([
      { label: '최대 구매 수량', before: '없음', after: '3' },
      { label: '태그', before: null, after: null },
    ]);
  });

  it('화면에 없는 나머지 값도 옛 값과 새 값을 준다', () => {
    const version = versionFixture({
      productType: 'set',
      productCode: 'P-2',
      alternativeName: '다른 이름',
      material: '유리',
      salesClassification: '판매',
      purchaseClassification: '매입',
      shippingMethodId: 'method-1',
      ageRestriction: 19,
      minQuantity: 2,
      salesStartDate: '2027-01-01',
      salesEndDate: '2027-02-01',
    });

    expect(changesOf(before, { version })).toEqual([
      { label: '최소 구매 수량', before: '없음', after: '2' },
      { label: '상품 종류', before: '없음', after: 'set' },
      { label: '상품 코드', before: '없음', after: 'P-2' },
      { label: '다른 상품명', before: '없음', after: '다른 이름' },
      { label: '소재', before: '없음', after: '유리' },
      { label: '판매 분류', before: '없음', after: '판매' },
      { label: '매입 분류', before: '없음', after: '매입' },
      { label: '구매 나이 제한', before: '없음', after: '19' },
      { label: '판매 시작일', before: '없음', after: '2027-01-01' },
      { label: '판매 종료일', before: '없음', after: '2027-02-01' },
      { label: '배송 방법', before: null, after: null },
    ]);
  });

  it('표로 못 고치는 가격 규칙은 옵션마다 바뀐 값까지 알려 준다', () => {
    const rules = (operationValue: number): PricingRulesResponseDto => ({
      basePriceRules: [
        {
          id: 'base',
          layer: 'base_price',
          scopeType: 'all_variants',
          scopeTargetIds: null,
          operationType: 'override',
          operationValue: 1000,
          order: 1,
          createdAt: '',
          updatedAt: '',
        },
        {
          id: `rule-${operationValue}`,
          layer: 'base_price',
          scopeType: 'with_option',
          scopeTargetIds: ['v-1'],
          operationType: 'offset',
          operationValue,
          order: 2,
          createdAt: '',
          updatedAt: '',
        },
      ],
      membershipPriceRules: [
        {
          id: 'member',
          layer: 'membership_price',
          scopeType: 'all_variants',
          scopeTargetIds: null,
          operationType: 'scale',
          operationValue: -100,
          order: 1,
          createdAt: '',
          updatedAt: '',
        },
      ],
    });
    const active = { ...live, rules: rules(10) };

    expect(changesOf(before, { rules: rules(20) }, active)).toEqual([
      { label: '가격 규칙', before: null, after: null },
      { label: '값1 판매가', before: '1,010원', after: '1,020원' },
      { label: '값1 멤버십가', before: '909원', after: '918원' },
    ]);
    expect(
      changesOf(
        before,
        {
          rules: {
            ...rules(10),
            basePriceRules: rules(10).basePriceRules.map((rule) => ({
              ...rule,
              id: `copied-${rule.id}`,
              order: rule.order + 5,
            })),
          },
        },
        active
      )
    ).toEqual([]);
  });
});

describe('compareOption', () => {
  const [row] = before.rows;
  const withPolicy = (policy: Partial<StockPolicyDto>): EditorRow => ({
    ...row,
    ...readSale({ ...NEW_POLICY, ...policy }),
  });

  it('줄에 보이지 않는 값까지 다른 값을 이름마다 두 쪽으로 준다', () => {
    const current = withPolicy({
      availabilityOverride: 'coming_soon',
      comingSoonDate: '2027-01-10',
      restockDate: '2027-03-01',
      restockApproximate: true,
      alwaysSellableZeroStock: true,
    });
    const mine = {
      ...withPolicy({ preStockSellable: false, restockDate: '2027-02-01' }),
      quantityPerSale: 5,
      discontinuing: true,
    };

    expect(compareOption(current, mine)).toEqual([
      {
        label: '재고 연결',
        before: '재고 (1개 팔리면 2개)',
        after: '재고 (1개 팔리면 5개)',
      },
      { label: '판매 방식', before: '출시 예정', after: '재고만큼만 판매' },
      { label: '출시일', before: '2027-01-10', after: '없음' },
      {
        label: '재입고 예정일',
        before: '2027-03-01 (대략적인 일정)',
        after: '2027-02-01',
      },
      { label: '선판매', before: '켬', after: '끔' },
      { label: '항상 판매', before: '켬', after: '끔' },
      { label: '단종 예정 표시', before: '끔', after: '켬' },
    ]);
  });

  it('판매 방식 이름이 이미 말하는 선판매도 다르면 빼지 않고 적는다', () => {
    const stock = withPolicy({ preStockSellable: false });
    const always = withPolicy({
      preStockSellable: false,
      alwaysSellableZeroStock: true,
    });

    expect(
      compareOption(stock, withPolicy({})).map(({ label }) => label)
    ).toEqual(['판매 방식', '선판매']);
    expect(
      compareOption(always, withPolicy({})).map(({ label }) => label)
    ).toEqual(['선판매', '항상 판매']);
  });

  it('이름도 코드도 없는 재고끼리 바뀌어도 구별해 준다', () => {
    const unnamed = (id: string) => ({ ...row, sku: { id, name: '' } });

    expect(compareOption(unnamed('A'), unnamed('B'))).toEqual([
      {
        label: '재고 연결',
        before: '이름 없는 재고 (1개 팔리면 2개) · 코드 모름 · A:2',
        after: '이름 없는 재고 (1개 팔리면 2개) · 코드 모름 · B:2',
      },
    ]);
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
    const extras = { addons: [addon], discount, requiresMembership: false };

    expect(
      compareExtras(extras, {
        ...extras,
        addons: [{ ...addon, sellableQuantity: 1 }],
        discount: { ...discount, id: 'd-2', variantOverrides: [] },
      })
    ).toEqual([]);
    expect(
      compareExtras(extras, { ...extras, addons: [], discount: null }).map(
        ({ label }) => label
      )
    ).toEqual(['추가 상품', '수량 할인']);
  });

  it('드래프트의 멤버십 전용 구매가 지금 쇼핑몰과 다르면 알려 준다', () => {
    const extras = { addons: [], discount: null, requiresMembership: true };

    expect(
      compareMembershipPurchase(extras, {
        ...extras,
        requiresMembership: false,
      })
    ).toEqual([{ label: '멤버십 전용 구매', before: '켬', after: '끔' }]);
  });
});
