import type { QuantityDiscountDto } from '@/lib/pricing/quantity-discount';
import type {
  PricingRulesResponseDto,
  ProductAddonView,
} from '@/lib/types/dto/products';
import { parseMoney } from '../../products-detail/components/general/basic-information-model';
import type { ProductOptionGroupFormRow } from '../../products-detail/components/options/product-options-model';
import {
  toLinks,
  toLinksKey,
  type LoadedVersion,
  type OptionConflict,
} from '../lib/save-plan';
import { toEditorDraft, type EditorDraft } from './editor-draft';
import type { EditorRow } from './editor-row';
import { readRowPhotos } from './option-photos';
import { bySortOrder } from './option-values';
import { calculatePrices, readTablePrices } from './price-rules';
import { toMatchingPolicy, type FullPolicy } from './sale-mode';
import { labelOfSaleMode } from './sale-mode-labels';

export type EditorChange = {
  label: string;
  before: string | null;
  after: string | null;
};

export type VersionExtras = {
  addons: ProductAddonView[];
  discount: QuantityDiscountDto | null;
  requiresMembership: boolean;
};

type Info = EditorDraft['info'];

const FLAG_LABELS = {
  isWholesaleOnly: '도매 전용',
  isOverseas: '해외직구',
  isAddonOnly: '추가 상품 전용',
  hideMembershipPriceForNonMembers: '멤버십가 비공개',
  isVisibleToMembersOnly: '멤버십 회원만 보기',
};

const FLAG_KEYS = [
  'isWholesaleOnly',
  'isOverseas',
  'isAddonOnly',
  'hideMembershipPriceForNonMembers',
  'isVisibleToMembersOnly',
] as const;

function isSame(before: unknown, after: unknown): boolean {
  return JSON.stringify(before) === JSON.stringify(after);
}

function markChanged(
  label: string,
  before: unknown,
  after: unknown
): EditorChange[] {
  return isSame(before, after) ? [] : [{ label, before: null, after: null }];
}

function compareText(
  label: string,
  before: string,
  after: string
): ValueChange[] {
  return before === after ? [] : [{ label, before, after }];
}

function toOnOff(isOn: boolean): string {
  return isOn ? '켬' : '끔';
}

export function toWon(price: number | null): string {
  return price ? `${price.toLocaleString('ko-KR')}원` : '없음';
}

function describeMoney(text: string): string {
  const money = parseMoney(text);

  return money === null ? '없음' : `${money.toLocaleString('ko-KR')}원`;
}

function sortEntries(values: Info['productInfo']) {
  return Object.entries(values)
    .filter(([, value]) => value?.trim())
    .sort(([a], [b]) => a.localeCompare(b));
}

type StockOf = Pick<EditorRow, 'sku' | 'bundle' | 'quantityPerSale'>;

function describeStock(
  { sku, bundle, quantityPerSale }: StockOf,
  withCode = false
): string {
  const codeOf = (code?: string) =>
    withCode ? ` · 코드 ${code ?? '모름'}` : '';

  if (bundle) {
    return bundle
      .map(
        ({ name, code, quantity }) =>
          `${name || '이름 없는 재고'} ${quantity}개${codeOf(code)}`
      )
      .join(', ');
  }

  if (!sku) {
    return '연결 안 됨';
  }

  const name = sku.name || '이름 없는 재고';

  return `${name}${quantityPerSale > 1 ? ` (1개 팔리면 ${quantityPerSale}개)` : ''}${codeOf(sku.code)}`;
}

function listSkus({ sku, bundle }: StockOf) {
  return (
    bundle?.map(({ skuId, name }) => ({ id: skuId, name })) ??
    (sku ? [sku] : [])
  );
}

export function compareStock(
  old: EditorRow,
  row: EditorRow
): { before: string; after: string } | null {
  const [oldKey, key] = [old, row].map((side) => toLinksKey(toLinks(side)));

  if (oldKey === key) {
    return null;
  }

  const oldSkus = listSkus(old);
  const needsCode = listSkus(row).some(({ id, name }) =>
    oldSkus.some((sku) => sku.name === name && sku.id !== id)
  );

  const before = describeStock(old, needsCode);
  const after = describeStock(row, needsCode);

  return before === after
    ? { before: `${before} · ${oldKey}`, after: `${after} · ${key}` }
    : { before, after };
}

export function describeSaleMode({
  saleMode,
  date,
}: Pick<EditorRow, 'saleMode' | 'date'>): string {
  const label = labelOfSaleMode(saleMode);

  return date ? `${label} (${date})` : label;
}

function describeRestock({
  restockDate,
  restockApproximate,
}: FullPolicy): string {
  return `${restockDate ?? '없음'}${restockApproximate ? ' (대략적인 일정)' : ''}`;
}

export type ValueChange = { label: string; before: string; after: string };

export function compareOption(old: EditorRow, row: EditorRow): ValueChange[] {
  const stock = compareStock(old, row);
  const [was, now] = [old, row].map(toMatchingPolicy);

  return [
    ...(stock ? [{ label: '재고 연결', ...stock }] : []),
    ...compareText(
      '판매 방식',
      labelOfSaleMode(old.saleMode),
      labelOfSaleMode(row.saleMode)
    ),
    ...compareText(
      '출시일',
      was.comingSoonDate ?? '없음',
      now.comingSoonDate ?? '없음'
    ),
    ...compareText('재입고 예정일', describeRestock(was), describeRestock(now)),
    ...compareText(
      '선판매',
      toOnOff(was.preStockSellable),
      toOnOff(now.preStockSellable)
    ),
    ...compareText(
      '항상 판매',
      toOnOff(was.alwaysSellableZeroStock),
      toOnOff(now.alwaysSellableZeroStock)
    ),
    ...compareText(
      '단종 예정 표시',
      toOnOff(was.discontinuing),
      toOnOff(now.discontinuing)
    ),
  ];
}

export type ChangedOption = {
  key: string;
  label: string;
  values: ValueChange[];
};

export function listOptions(conflicts: OptionConflict[]): ChangedOption[] {
  return conflicts.map(({ row, current, item }) => ({
    key: item.variantId,
    label: row.label || '이 상품',
    values: compareOption(current, row),
  }));
}

function toRowId(row: EditorRow, groups: ProductOptionGroupFormRow[]): string {
  const idByClientId = new Map(
    groups.flatMap((group) =>
      group.values.map((value) => [value.clientId, value.id])
    )
  );

  return row.key
    .split('.')
    .map((clientId) => idByClientId.get(clientId) ?? clientId)
    .sort()
    .join('.');
}

type RowsOf = Pick<EditorDraft, 'rows' | 'groups'>;

function indexRows({ rows, groups }: RowsOf): Map<string, EditorRow> {
  return new Map(rows.map((row) => [toRowId(row, groups), row]));
}

export function findOldRows(
  before: RowsOf,
  after: RowsOf
): ReadonlyMap<string, EditorRow> {
  const oldRows = indexRows(before);

  return new Map(
    [...indexRows(after)].flatMap(([id, row]): [string, EditorRow][] => {
      const old = oldRows.get(id);

      return old ? [[row.key, old]] : [];
    })
  );
}

function compareInfo(before: Info, after: Info): EditorChange[] {
  return [
    ...compareText('브랜드', before.brand || '없음', after.brand || '없음'),
    ...compareText(
      '공급가',
      describeMoney(before.supplyPriceText),
      describeMoney(after.supplyPriceText)
    ),
    ...compareText(
      '시장가',
      describeMoney(before.marketPriceText),
      describeMoney(after.marketPriceText)
    ),
    ...FLAG_KEYS.flatMap((key) =>
      compareText(FLAG_LABELS[key], toOnOff(before[key]), toOnOff(after[key]))
    ),
    ...compareText(
      '재고를 세지 않는 상품',
      toOnOff(before.fulfillmentKind === 'digital'),
      toOnOff(after.fulfillmentKind === 'digital')
    ),
    ...markChanged('공급처', before.supplierId, after.supplierId),
    ...markChanged(
      '배송비 그룹',
      before.shippingGroupCode,
      after.shippingGroupCode
    ),
    ...markChanged(
      '검색 노출',
      [before.seoTitle, before.seoDescription, before.seoKeywordsText],
      [after.seoTitle, after.seoDescription, after.seoKeywordsText]
    ),
    ...markChanged(
      '상품정보 표',
      sortEntries(before.productInfo),
      sortEntries(after.productInfo)
    ),
  ];
}

function readCategories({ categoryIds, primaryCategoryId }: Info) {
  return [
    [...categoryIds].sort(),
    primaryCategoryId ?? categoryIds.at(0) ?? null,
  ];
}

const VERSION_FIELDS = [
  ['maxQuantity', '최대 구매 수량'],
  ['minQuantity', '최소 구매 수량'],
  ['productType', '상품 종류'],
  ['productCode', '상품 코드'],
  ['alternativeName', '다른 상품명'],
  ['material', '소재'],
  ['salesClassification', '판매 분류'],
  ['purchaseClassification', '매입 분류'],
  ['ageRestriction', '구매 나이 제한'],
  ['salesStartDate', '판매 시작일'],
  ['salesEndDate', '판매 종료일'],
] as const;

function toText(value: string | number | null | undefined): string {
  return `${value ?? ''}` || '없음';
}

function compareVersionFields(
  { version: before }: LoadedVersion,
  { version: after }: LoadedVersion
): EditorChange[] {
  return [
    ...VERSION_FIELDS.flatMap(([key, label]) =>
      compareText(label, toText(before[key]), toText(after[key]))
    ),
    ...markChanged(
      '배송 방법',
      before.shippingMethodId ?? null,
      after.shippingMethodId ?? null
    ),
    ...compareText(
      '한 사람이 살 수 있는 수량',
      toText(before.purchaseConstraint?.lifetimeQuantityLimit),
      toText(after.purchaseConstraint?.lifetimeQuantityLimit)
    ),
  ];
}

function readTags({ version }: LoadedVersion) {
  return (version.tagValues ?? []).map((tag) => tag.id).sort();
}

type Named = { id: string | null; displayName: string; sortOrder: number };

function readOrder(items: Named[], others: Named[]) {
  const ids = new Set(others.map((item) => item.id));

  return [...items]
    .sort(bySortOrder)
    .flatMap(({ id }) => (id && ids.has(id) ? [id] : []));
}

function listNames(items: Named[]): string {
  return [...items]
    .sort(bySortOrder)
    .map(({ displayName }) => displayName)
    .join(', ');
}

function compareOrder(
  label: string,
  before: Named[],
  after: Named[]
): EditorChange[] {
  return isSame(readOrder(before, after), readOrder(after, before))
    ? []
    : [{ label, before: listNames(before), after: listNames(after) }];
}

function compareGroups(
  before: ProductOptionGroupFormRow[],
  after: ProductOptionGroupFormRow[]
): EditorChange[] {
  const oldById = new Map(before.map((group) => [group.id, group]));
  const ids = new Set(after.map((group) => group.id));

  const removed = before
    .filter((group) => !ids.has(group.id))
    .map((group) => ({
      label: '옵션 종류 삭제',
      before: group.displayName,
      after: null,
    }));

  const changes = after.flatMap((group): EditorChange[] => {
    const old = group.id ? oldById.get(group.id) : undefined;

    if (!old) {
      return [
        { label: '옵션 종류 추가', before: null, after: group.displayName },
      ];
    }

    const oldValues = new Map(old.values.map((value) => [value.id, value]));

    return [
      ...compareText('옵션 종류 이름', old.displayName, group.displayName),
      ...group.values.flatMap((value) => {
        const oldValue = value.id ? oldValues.get(value.id) : undefined;

        return oldValue
          ? [
              ...compareText(
                '옵션 이름',
                oldValue.displayName,
                value.displayName
              ),
              ...markChanged(
                `${value.displayName} 사진`,
                oldValue.imageFileId,
                value.imageFileId
              ),
            ]
          : [];
      }),
      ...compareOrder(`${group.displayName} 순서`, old.values, group.values),
    ];
  });

  return [
    ...removed,
    ...changes,
    ...compareOrder('옵션 종류 순서', before, after),
  ];
}

function normalizeRules(
  { basePriceRules, membershipPriceRules }: PricingRulesResponseDto,
  { version }: LoadedVersion
) {
  const combinationById = new Map(
    version.variants.map((variant) => [
      variant.id,
      variant.optionValues
        .map((value) => value.id)
        .sort()
        .join('.'),
    ])
  );

  return [basePriceRules, membershipPriceRules].map((rules) =>
    [...rules]
      .sort((a, b) => a.order - b.order)
      .map((rule) => [
        rule.scopeType,
        (rule.scopeTargetIds ?? [])
          .map((id) => combinationById.get(id) ?? id)
          .sort(),
        rule.operationType,
        rule.operationValue,
      ])
  );
}

export function hasTablePrices(rules: PricingRulesResponseDto): boolean {
  return readTablePrices(rules, []).editable;
}

function compareRules(
  active: LoadedVersion,
  loaded: LoadedVersion
): EditorChange[] {
  if (!active.rules || !loaded.rules) {
    return [];
  }

  if (hasTablePrices(active.rules) && hasTablePrices(loaded.rules)) {
    return [];
  }

  return markChanged(
    '가격 규칙',
    normalizeRules(active.rules, active),
    normalizeRules(loaded.rules, loaded)
  );
}

function compareRow(
  old: EditorRow,
  row: EditorRow,
  shown: { prices: boolean; stock: boolean }
): EditorChange[] {
  const labelOf = (field: string) => `${row.label} ${field}`.trim();

  return [
    ...(shown.prices
      ? [
          ...compareText(labelOf('판매가'), toWon(old.price), toWon(row.price)),
          ...compareText(
            labelOf('멤버십가'),
            toWon(old.membershipPrice),
            toWon(row.membershipPrice)
          ),
        ]
      : []),
    ...(shown.stock
      ? compareOption(old, row).map((change) => ({
          ...change,
          label: labelOf(change.label),
        }))
      : []),
    ...compareText(
      labelOf('판매 여부'),
      old.active ? '판매' : '판매 안 함',
      row.active ? '판매' : '판매 안 함'
    ),
  ];
}

type Shown = { prices: boolean; stock: boolean };

function describeRow(row: EditorRow, shown: Shown, hasPhoto: boolean): string {
  return [
    ...(shown.prices
      ? [`판매가 ${toWon(row.price)}`, `멤버십가 ${toWon(row.membershipPrice)}`]
      : []),
    ...(shown.stock
      ? [
          `재고 연결 ${describeStock(row)}`,
          `판매 방식 ${describeSaleMode(row)}`,
          ...(row.discontinuing ? ['단종 예정'] : []),
        ]
      : []),
    hasPhoto ? '사진 있음' : '사진 없음',
    row.active ? '판매' : '판매 안 함',
  ].join(' · ');
}

function compareRows(
  before: RowsOf,
  after: RowsOf,
  shown: Shown
): EditorChange[] {
  const oldRows = findOldRows(before, after);
  const kept = new Set(oldRows.values());
  const photos = readRowPhotos(after.rows, after.groups, null);

  return [
    ...before.rows
      .filter((row) => !kept.has(row))
      .map((row) => ({
        label: '옵션 삭제',
        before: row.label || '옵션 없음',
        after: null,
      })),
    ...after.rows.flatMap((row): EditorChange[] => {
      const old = oldRows.get(row.key);
      const hasPhoto = Boolean(photos.get(row.key)?.photoId);

      return old
        ? compareRow(old, row, shown)
        : [
            {
              label: `${row.label} 옵션 추가`.trim(),
              before: null,
              after: describeRow(row, shown, hasPhoto),
            },
          ];
    }),
  ];
}

export function withRulePrices(
  { rows, groups }: RowsOf,
  rules: LoadedVersion['rules']
): RowsOf {
  if (!rules) {
    return { rows, groups };
  }

  const isTable = hasTablePrices(rules);

  return {
    groups,
    rows: rows.map((row) => {
      if (isTable) {
        return { ...row, membershipPrice: row.membershipPrice ?? row.price };
      }

      return {
        ...row,
        ...calculatePrices(
          rules,
          row.variantId ?? '',
          toRowId(row, groups).split('.')
        ),
      };
    }),
  };
}

export function listChanges(
  active: LoadedVersion,
  loaded: LoadedVersion,
  after: EditorDraft,
  rules = loaded.rules
): EditorChange[] {
  const before = toEditorDraft(active);
  const isTable = [active.rules, loaded.rules].every(
    (rules) => rules && hasTablePrices(rules)
  );
  const shown = {
    prices: active.rules !== null && loaded.rules !== null,
    stock: active.matchings !== null && loaded.matchings !== null,
  };

  return [
    ...compareText('상품명', before.info.name.trim(), after.info.name.trim()),
    ...markChanged(
      '카테고리',
      readCategories(before.info),
      readCategories(after.info)
    ),
    ...markChanged('사진', before.photos, after.photos),
    ...compareInfo(before.info, after.info),
    ...markChanged(
      '상세설명',
      [before.description, before.descriptionHtml],
      [after.description, after.descriptionHtml]
    ),
    ...compareVersionFields(active, loaded),
    ...markChanged('태그', readTags(active), readTags(loaded)),
    ...compareGroups(before.groups, after.groups),
    ...compareRules(active, loaded),
    ...compareRows(
      isTable ? before : withRulePrices(before, active.rules),
      isTable ? after : withRulePrices(after, rules),
      shown
    ),
  ];
}

export function findOverwritten(
  opened: LoadedVersion,
  { version }: LoadedVersion,
  changes: EditorChange[]
): string[] {
  const now = { ...opened, version };
  const moved = new Set(
    listChanges(opened, now, toEditorDraft(now)).map(({ label }) => label)
  );

  return changes.flatMap(({ label }) => (moved.has(label) ? [label] : []));
}

export type Overlap = { overwritten: string[]; lost: string[] };

export const NO_OVERLAP: Overlap = { overwritten: [], lost: [] };

export const OVERLAP_TITLE =
  '이 드래프트를 열어 둔 동안 다른 곳에서 같은 내용을 바꿨어요.';

export function describeOverlap({ overwritten, lost }: Overlap): string[] {
  return [
    ...(overwritten.length > 0
      ? [`이 화면의 값으로 저장해요: ${overwritten.join(', ')}`]
      : []),
    ...(lost.length > 0
      ? [
          `옵션이 지워지거나 바뀌어서 고친 내용을 저장하지 못했어요: ${lost.join(', ')}`,
        ]
      : []),
  ];
}

export function findOverlap(
  opened: LoadedVersion,
  fresh: LoadedVersion,
  mine: EditorDraft,
  merged: EditorDraft
): Overlap {
  const labelByKey = new Map(merged.rows.map((row) => [row.key, row.label]));
  const readLabels = (
    from: LoadedVersion,
    to: LoadedVersion,
    after: EditorDraft
  ) =>
    listChanges(
      { ...from, matchings: null },
      { ...to, matchings: null },
      {
        ...after,
        rows: after.rows.map((row) => ({
          ...row,
          label: labelByKey.get(row.key) ?? row.label,
        })),
      }
    ).map(({ label }) => label);
  const theirs = new Set(readLabels(opened, fresh, toEditorDraft(fresh)));
  const edited = new Set(readLabels(opened, opened, mine));
  const openedByKey = new Map(
    toEditorDraft(opened).rows.map((row) => [row.key, row])
  );

  return {
    overwritten: [...new Set(readLabels(fresh, fresh, merged))].filter(
      (label) => theirs.has(label) && edited.has(label)
    ),
    lost: mine.rows.flatMap((row) =>
      labelByKey.has(row.key) || isSame(row, openedByKey.get(row.key))
        ? []
        : [row.label || '옵션 없음']
    ),
  };
}

function readDiscount(discount: QuantityDiscountDto | null) {
  const overrides = discount?.variantOverrides ?? [];

  if (!discount || (discount.tiers.length === 0 && overrides.length === 0)) {
    return null;
  }

  return [
    discount.enabled,
    discount.startsOn,
    discount.endsOn,
    toTiers(discount.tiers),
    [...overrides]
      .sort((a, b) => a.combination.localeCompare(b.combination))
      .map(({ combination, tiers }) => [combination, toTiers(tiers)]),
  ];
}

function toTiers(tiers: QuantityDiscountDto['tiers']) {
  return tiers.map((tier) => [
    tier.minQuantity,
    tier.regularRateBp,
    tier.membershipRateBp,
  ]);
}

function readAddons(addons: ProductAddonView[]) {
  return [...addons]
    .sort(bySortOrder)
    .map((addon) => [addon.variantId, addon.label ?? '']);
}

export function compareExtras(
  before: VersionExtras,
  after: VersionExtras
): EditorChange[] {
  return [
    ...markChanged(
      '추가 상품',
      readAddons(before.addons),
      readAddons(after.addons)
    ),
    ...markChanged(
      '수량 할인',
      readDiscount(before.discount),
      readDiscount(after.discount)
    ),
  ];
}

export function compareMembershipPurchase(
  before: VersionExtras,
  after: VersionExtras
): EditorChange[] {
  return compareText(
    '멤버십 전용 구매',
    toOnOff(before.requiresMembership),
    toOnOff(after.requiresMembership)
  );
}
