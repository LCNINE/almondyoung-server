import type { QuantityDiscountDto } from '@/lib/pricing/quantity-discount';
import type {
  PricingRulesResponseDto,
  ProductAddonView,
} from '@/lib/types/dto/products';
import type { ProductOptionGroupFormRow } from '../../products-detail/components/options/product-options-model';
import { toLinks, toLinksKey, type LoadedVersion } from '../lib/save-plan';
import { toEditorDraft, type EditorDraft } from './editor-draft';
import type { EditorRow } from './editor-row';
import { bySortOrder } from './option-values';
import { readTablePrices } from './price-rules';
import { labelOfSaleMode } from './sale-mode-labels';

export type EditorChange = {
  label: string;
  before: string | null;
  after: string | null;
};

export type VersionExtras = {
  addons: ProductAddonView[];
  discount: QuantityDiscountDto | null;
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
): EditorChange[] {
  return before === after ? [] : [{ label, before, after }];
}

function toOnOff(isOn: boolean): string {
  return isOn ? '켬' : '끔';
}

export function toWon(price: number | null): string {
  return price ? `${price.toLocaleString('ko-KR')}원` : '없음';
}

function sortEntries(values: Info['productInfo']) {
  return Object.entries(values)
    .filter(([, value]) => value?.trim())
    .sort(([a], [b]) => a.localeCompare(b));
}

export function describeStock({
  sku,
  bundle,
  quantityPerSale,
}: Pick<EditorRow, 'sku' | 'bundle' | 'quantityPerSale'>): string {
  if (bundle) {
    return bundle
      .map(({ name, quantity }) => `${name || '이름 없는 재고'} ${quantity}개`)
      .join(', ');
  }

  if (!sku) {
    return '연결 안 됨';
  }

  const name = sku.name || '이름 없는 재고';

  return quantityPerSale > 1
    ? `${name} (1개 팔리면 ${quantityPerSale}개)`
    : name;
}

export function describeSaleMode({
  saleMode,
  date,
}: Pick<EditorRow, 'saleMode' | 'date'>): string {
  const label = labelOfSaleMode(saleMode);

  return date ? `${label} (${date})` : label;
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
      toWon(Number(before.supplyPriceText)),
      toWon(Number(after.supplyPriceText))
    ),
    ...compareText(
      '시장가',
      toWon(Number(before.marketPriceText)),
      toWon(Number(after.marketPriceText))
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

function readLimits({ version }: LoadedVersion) {
  return [
    version.maxQuantity ?? null,
    version.purchaseConstraint?.requiresMembership ?? false,
    version.purchaseConstraint?.lifetimeQuantityLimit ?? null,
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

function isReordered(before: Named[], after: Named[]): boolean {
  return !isSame(readOrder(before, after), readOrder(after, before));
}

function compareGroups(
  before: ProductOptionGroupFormRow[],
  after: ProductOptionGroupFormRow[]
): EditorChange[] {
  const oldById = new Map(before.map((group) => [group.id, group]));
  const ids = new Set(after.map((group) => group.id));
  let isMoved = isReordered(before, after);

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
    isMoved ||= isReordered(old.values, group.values);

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
    ];
  });

  return [
    ...removed,
    ...changes,
    ...(isMoved ? [{ label: '옵션 순서', before: null, after: null }] : []),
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
  const isSameStock = toLinksKey(toLinks(old)) === toLinksKey(toLinks(row));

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
      ? [
          ...(isSameStock
            ? []
            : [
                {
                  label: labelOf('재고 연결'),
                  before: describeStock(old),
                  after: describeStock(row),
                },
              ]),
          ...compareText(
            labelOf('판매 방식'),
            describeSaleMode(old),
            describeSaleMode(row)
          ),
          ...compareText(
            labelOf('단종 예정 표시'),
            toOnOff(old.discontinuing),
            toOnOff(row.discontinuing)
          ),
        ]
      : []),
    ...compareText(
      labelOf('판매 여부'),
      old.active ? '판매' : '판매 안 함',
      row.active ? '판매' : '판매 안 함'
    ),
  ];
}

function compareRows(
  before: EditorDraft,
  after: EditorDraft,
  shown: { prices: boolean; stock: boolean }
): EditorChange[] {
  const oldRows = findOldRows(before, after);
  const kept = new Set(oldRows.values());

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

      return old
        ? compareRow(old, row, shown)
        : [
            {
              label: '옵션 추가',
              before: null,
              after: row.label || '옵션 없음',
            },
          ];
    }),
  ];
}

export function listChanges(
  active: LoadedVersion,
  loaded: LoadedVersion,
  after: EditorDraft
): EditorChange[] {
  const before = toEditorDraft(active);
  const shown = {
    prices: [active.rules, loaded.rules].every(
      (rules) => rules && hasTablePrices(rules)
    ),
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
    ...markChanged('구매 제한', readLimits(active), readLimits(loaded)),
    ...markChanged('태그', readTags(active), readTags(loaded)),
    ...compareGroups(before.groups, after.groups),
    ...compareRules(active, loaded),
    ...compareRows(before, after, shown),
  ];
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
