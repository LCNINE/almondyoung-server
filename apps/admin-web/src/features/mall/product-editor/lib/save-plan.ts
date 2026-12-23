import type {
  BulkUpdateProductVariantDto,
  BulkUpdateProductVariantResultDto,
  MasterVersionDetailDto,
  ProductOptionGroup,
  UpdateMasterVersionDto,
} from '@/lib/services/products/products-detail.types';
import type {
  BulkUpsertMatchingItemDto,
  CreateSkuInputDto,
  StockPolicyDto,
  VariantMatchingBatchItemDto,
} from '@/lib/types/dto/matching';
import type {
  MasterVersionDto,
  PricingRulesResponseDto,
  ReplacePricingRulesDto,
} from '@/lib/types/dto/products';
import {
  toProductOptionsUpdateDto,
  type ProductOptionGroupFormRow,
} from '../../products-detail/components/options/product-options-model';
import {
  toBasicInformationFormValues,
  toBasicInformationUpdateDto,
} from '../../products-detail/components/general/basic-information-model';
import { toProductImageFormValues } from '../../products-detail/components/images/product-images-model';
import type { EditorRow } from '../model/editor-row';
import { readTablePrices, toPricingRules } from '../model/price-rules';
import {
  mergePolicy,
  readSaleDate,
  readSaleMode,
  toMatchingPolicy,
} from '../model/sale-mode';
import { isUnlinked, readLinks, type Recoveries } from '../model/stock-links';

export type SaveStep = 'version' | 'prices' | 'matching';

export type StepAccess = 'allowed' | 'denied' | 'unknown';

export type EditorBasics = Omit<UpdateMasterVersionDto, 'optionDiff'>;

export type EditorForm = {
  basics: EditorBasics;
  groups: ProductOptionGroupFormRow[];
  rows: EditorRow[];
};

export type LoadedVersion = {
  version: MasterVersionDetailDto;
  rules: PricingRulesResponseDto | null;
  matchings: VariantMatchingBatchItemDto[] | null;
};

export type LoadedEditor = LoadedVersion & {
  live?: LoadedVersion;
  drafts?: MasterVersionDto[];
};

type SkuLink = { skuId: string; quantity: number };

type SavedVariant = { id: string; valueIds: string[]; active: boolean };

type SkuCreation = 'unread' | 'unlinked';

type SavedMatching = { links: SkuLink[]; policy: StockPolicyDto };

export type SavedState = {
  basics: EditorBasics;
  optionGroups: ProductOptionGroup[];
  variants: SavedVariant[];
  liveIds: ReadonlySet<string>;
  linkedKeys: ReadonlySet<string>;
  published: boolean;
  rules: PricingRulesResponseDto | null;
  matchings: ReadonlyMap<string, SavedMatching> | null;
  ids: ReadonlyMap<string, string>;
  replacedByKey: ReadonlyMap<string, string>;
  versionInDoubt: boolean;
  submittedGroups: ProductOptionGroupFormRow[] | null;
  rulesInDoubt: boolean;
  matchingsToSend: ReadonlySet<string>;
  matchingsInDoubt: ReadonlySet<string>;
  skuCreations: ReadonlyMap<string, SkuCreation>;
};

export type HeldInput = 'name' | 'options' | 'permission' | 'unconfirmed';

const SINGLE_KEY = 'single';

const NO_LINKS = { sku: null, bundle: null, quantityPerSale: 1 };

const UNSAVED_MATCHING: SavedMatching = {
  links: [],
  policy: {
    preStockSellable: true,
    alwaysSellableZeroStock: false,
    availabilityOverride: null,
    comingSoonDate: null,
    restockDate: null,
    restockApproximate: false,
    discontinuing: false,
  },
};

export function toVersionDetail(version: MasterVersionDetailDto) {
  return {
    ...version,
    source: 'version' as const,
    versionId: version.id,
    isOverseas: version.isOverseas ?? null,
    isAddonOnly: version.isAddonOnly ?? null,
    hideMembershipPriceForNonMembers:
      version.hideMembershipPriceForNonMembers ?? null,
    isVisibleToMembersOnly: version.isVisibleToMembersOnly ?? null,
    fulfillmentKind: version.fulfillmentKind ?? null,
    shippingGroupCode: version.shippingGroupCode ?? null,
    productInfo: version.productInfo ?? null,
  };
}

export function readPhotos(version: MasterVersionDetailDto): string[] {
  const { representativeFileId, additionalImageFileIds } =
    toProductImageFormValues(toVersionDetail(version));
  const photos = representativeFileId
    ? [representativeFileId, ...additionalImageFileIds]
    : additionalImageFileIds;

  return [...new Set(photos)];
}

export function toEditorBasics(version: MasterVersionDetailDto): EditorBasics {
  const detail = toVersionDetail(version);
  const [thumbnailFileId = null, ...additionalImageFileIds] =
    readPhotos(version);

  return {
    ...toBasicInformationUpdateDto(toBasicInformationFormValues(detail)),
    thumbnailFileId,
    additionalImageFileIds,
    description: version.description,
    descriptionHtml: version.descriptionHtml,
  };
}

function toSavedVariants(version: MasterVersionDetailDto): SavedVariant[] {
  return version.variants.map((variant) => ({
    id: variant.id,
    valueIds: variant.optionValues.map((value) => value.id),
    active: variant.status !== 'inactive',
  }));
}

function toSavedMatching(item: VariantMatchingBatchItemDto): SavedMatching {
  return {
    links: (item.matching?.links ?? []).map(({ skuId, quantity }) => ({
      skuId,
      quantity,
    })),
    policy: item.stockPolicy,
  };
}

export function createSavedState(loaded: LoadedEditor): SavedState {
  const liveVariants = loaded.live?.version.variants ?? [];
  const linkedIds = new Set(
    loaded.live?.matchings
      ?.filter((item) => item.matching?.links?.length)
      .map((item) => item.variantId)
  );
  const variants = toSavedVariants(loaded.version);
  const matchings =
    loaded.matchings &&
    new Map(
      loaded.matchings.map((item) => [item.variantId, toSavedMatching(item)])
    );

  if (matchings && variants.some((variant) => !matchings.has(variant.id))) {
    throw new Error('matchings must cover every variant of the version');
  }

  return {
    basics: toEditorBasics(loaded.version),
    optionGroups: loaded.version.optionGroups,
    variants,
    liveIds: new Set(liveVariants.map((variant) => variant.id)),
    linkedKeys: new Set(
      liveVariants
        .filter((variant) => linkedIds.has(variant.id))
        .map((variant) =>
          toVariantKey(variant.optionValues.map((value) => value.id))
        )
    ),
    published: false,
    rules: loaded.rules,
    matchings,
    ids: new Map(),
    replacedByKey: new Map(),
    versionInDoubt: false,
    submittedGroups: null,
    rulesInDoubt: false,
    matchingsToSend: new Set(),
    matchingsInDoubt: new Set(),
    skuCreations: new Map(),
  };
}

function toVariantKey(valueIds: string[]): string {
  return [...valueIds].sort().join('.');
}

export function assignIds(form: EditorForm, saved: SavedState): EditorForm {
  const savedValueIds = new Map(
    saved.optionGroups.map((group) => [
      group.id,
      new Set(group.values.map((value) => value.id)),
    ])
  );
  const valueIdByClientId = new Map<string, string>();

  const groups = form.groups.map((group) => {
    const id =
      [group.id, saved.ids.get(group.clientId)].find(
        (candidate) => candidate && savedValueIds.has(candidate)
      ) ?? null;
    const known = id ? savedValueIds.get(id) : undefined;

    const values = group.values.map((value) => {
      const valueId =
        [value.id, saved.ids.get(value.clientId)].find(
          (candidate) => candidate && known?.has(candidate)
        ) ?? null;

      if (valueId) {
        valueIdByClientId.set(value.clientId, valueId);
      }

      return valueId === value.id ? value : { ...value, id: valueId };
    });
    const same =
      id === group.id &&
      values.every((value, index) => value === group.values[index]);

    return same ? group : { ...group, id, values };
  });

  const variantsById = new Map(
    saved.variants.map((variant) => [variant.id, variant])
  );
  const variantIdByKey = new Map(
    saved.variants.map((variant) => [
      toVariantKey(variant.valueIds),
      variant.id,
    ])
  );

  function findVariantId(row: EditorRow): string | null {
    const clientIds = row.key === SINGLE_KEY ? [] : row.key.split('.');
    const valueIds = clientIds.flatMap(
      (clientId) => valueIdByClientId.get(clientId) ?? []
    );

    if (valueIds.length !== clientIds.length) {
      return null;
    }

    const key = toVariantKey(valueIds);
    const current = row.variantId ? variantsById.get(row.variantId) : undefined;

    if (current && toVariantKey(current.valueIds) === key) {
      return current.id;
    }

    return variantIdByKey.get(key) ?? null;
  }

  const rows = form.rows.map((row) => {
    const variantId = findVariantId(row);

    return variantId === row.variantId ? row : { ...row, variantId };
  });
  const sameGroups = groups.every(
    (group, index) => group === form.groups[index]
  );
  const sameRows = rows.every((row, index) => row === form.rows[index]);

  if (sameGroups && sameRows) {
    return form;
  }

  return {
    ...form,
    groups: sameGroups ? form.groups : groups,
    rows: sameRows ? form.rows : rows,
  };
}

type Named = { id: string; displayName: string };

function matchNewIds(
  items: { clientId: string; id: string | null; displayName: string }[],
  serverItems: Named[]
): [string, string][] {
  const usedIds = new Set(items.map((item) => item.id));
  const unused = serverItems.filter((item) => !usedIds.has(item.id));

  return items.flatMap((item): [string, string][] => {
    if (item.id) {
      return [[item.clientId, item.id]];
    }

    const index = unused.findIndex(
      (candidate) => candidate.displayName === item.displayName.trim()
    );

    if (index < 0) {
      return [];
    }

    const [match] = unused.splice(index, 1);

    return [[item.clientId, match.id]];
  });
}

function carryPolicies(
  saved: SavedState,
  newIds: ReadonlyMap<string, string>
): SavedState {
  if (!saved.matchings) {
    return saved;
  }

  const matchings = new Map(saved.matchings);
  const matchingsToSend = new Set(saved.matchingsToSend);

  for (const [oldId, newId] of newIds) {
    const before = saved.matchings.get(oldId);

    if (before && oldId !== newId) {
      matchings.set(newId, { links: [], policy: before.policy });
      matchingsToSend.add(newId);
    }
  }

  return { ...saved, matchings, matchingsToSend };
}

export function trackVariants(
  saved: SavedState,
  before: EditorForm,
  after: EditorForm
): SavedState {
  const replacedByKey = new Map(saved.replacedByKey);
  const newIds = new Map<string, string>();

  for (const [index, { key, variantId }] of after.rows.entries()) {
    const oldId = before.rows[index].variantId;

    if (oldId && oldId !== variantId) {
      replacedByKey.set(key, oldId);
    }

    const replacedId = replacedByKey.get(key);

    if (!variantId || !replacedId) {
      continue;
    }

    if (!saved.matchings?.has(variantId)) {
      newIds.set(replacedId, variantId);
    }

    replacedByKey.delete(key);
  }

  return { ...carryPolicies(saved, newIds), replacedByKey };
}

export function forgetReplaced(
  saved: SavedState,
  keptKeys: ReadonlySet<string>
): SavedState {
  return {
    ...saved,
    replacedByKey: new Map(
      [...saved.replacedByKey].filter(([key]) => keptKeys.has(key))
    ),
  };
}

function findReplacedIds(
  before: SavedVariant[],
  after: SavedVariant[]
): Map<string, string> {
  const ids = new Set(after.map((variant) => variant.id));
  const idByKey = new Map(
    after.map((variant) => [toVariantKey(variant.valueIds), variant.id])
  );

  return new Map(
    before
      .filter((variant) => !ids.has(variant.id))
      .flatMap((variant): [string, string][] => {
        const id = idByKey.get(toVariantKey(variant.valueIds));

        return id ? [[variant.id, id]] : [];
      })
  );
}

export function submitVersion(
  saved: SavedState,
  groups: ProductOptionGroupFormRow[] | null
): SavedState {
  return { ...saved, versionInDoubt: true, submittedGroups: groups };
}

export function acceptVersion(
  saved: SavedState,
  version: MasterVersionDetailDto
): SavedState {
  const variants = toSavedVariants(version);
  const next: SavedState = {
    ...carryPolicies(saved, findReplacedIds(saved.variants, variants)),
    optionGroups: version.optionGroups,
    variants,
    versionInDoubt: false,
    submittedGroups: null,
  };
  const { groups } = assignIds(
    { basics: {}, groups: saved.submittedGroups ?? [], rows: [] },
    next
  );
  const knownIds = new Set(
    saved.optionGroups.flatMap((group) => [
      group.id,
      ...group.values.map((value) => value.id),
    ])
  );
  const isNew = ({ id }: Named) => !knownIds.has(id);
  const groupIds = matchNewIds(groups, version.optionGroups.filter(isNew));
  const groupIdByClientId = new Map(groupIds);
  const valueIds = groups.flatMap((group) => {
    const id = groupIdByClientId.get(group.clientId);
    const serverGroup = version.optionGroups.find((item) => item.id === id);

    return matchNewIds(group.values, (serverGroup?.values ?? []).filter(isNew));
  });

  return { ...next, ids: new Map([...saved.ids, ...groupIds, ...valueIds]) };
}

export function restoreSaved(
  saved: SavedState,
  version: MasterVersionDetailDto,
  rules: PricingRulesResponseDto | null
): SavedState {
  return {
    ...acceptVersion(saved, version),
    basics: toEditorBasics(version),
    rules,
    rulesInDoubt: false,
  };
}

function changedFields<T extends object>(
  current: T,
  previous: Partial<T>
): Partial<T> {
  const changed: Partial<T> = { ...current };

  for (const key in current) {
    const same =
      current[key] === undefined ||
      JSON.stringify(current[key]) === JSON.stringify(previous[key]);

    if (same) {
      delete changed[key];
    }
  }

  return changed;
}

function planBasics(form: EditorForm, saved: SavedState): EditorBasics {
  const changed = changedFields(form.basics, saved.basics);

  if (changed.name !== undefined && !changed.name.trim()) {
    delete changed.name;
  }

  if (
    form.basics.categoryIds &&
    (changed.categoryIds || changed.primaryCategoryId !== undefined)
  ) {
    changed.categoryIds = form.basics.categoryIds;
    changed.primaryCategoryId = form.basics.primaryCategoryId;
  }

  if (changed.thumbnailFileId !== undefined || changed.additionalImageFileIds) {
    changed.thumbnailFileId = form.basics.thumbnailFileId;
    changed.additionalImageFileIds = form.basics.additionalImageFileIds;
  }

  return changed;
}

function hasIncompleteOptions(groups: ProductOptionGroupFormRow[]): boolean {
  return groups.some(
    (group) =>
      !group.displayName.trim() ||
      group.values.length === 0 ||
      group.values.some((value) => !value.displayName.trim())
  );
}

export function planVersion(
  form: EditorForm,
  saved: SavedState
): UpdateMasterVersionDto | null {
  const dto: UpdateMasterVersionDto = planBasics(form, saved);

  if (!hasIncompleteOptions(form.groups)) {
    const { optionDiff } = toProductOptionsUpdateDto(saved.optionGroups, {
      groups: form.groups,
    });

    if (optionDiff && Object.keys(optionDiff).length > 0) {
      dto.optionDiff = optionDiff;
    }
  }

  return Object.keys(dto).length > 0 ? dto : null;
}

export function planStatuses(
  form: EditorForm,
  saved: SavedState
): BulkUpdateProductVariantDto['updates'] {
  const activeById = new Map(
    saved.variants.map((variant) => [variant.id, variant.active])
  );

  return form.rows.flatMap((row): BulkUpdateProductVariantDto['updates'] => {
    if (!row.variantId || activeById.get(row.variantId) === row.active) {
      return [];
    }

    return [{ id: row.variantId, status: row.active ? 'active' : 'inactive' }];
  });
}

export function acceptStatuses(
  saved: SavedState,
  updates: BulkUpdateProductVariantDto['updates'],
  { results }: BulkUpdateProductVariantResultDto
): SavedState {
  const newIds = new Map(
    results.map((result) => [result.originalId, result.variantId])
  );
  const statuses = new Map(updates.map((update) => [update.id, update.status]));

  function renameTargets(rules: PricingRulesResponseDto['basePriceRules']) {
    return rules.map((rule) => ({
      ...rule,
      scopeTargetIds:
        rule.scopeTargetIds?.map((id) => newIds.get(id) ?? id) ?? null,
    }));
  }

  return {
    ...carryPolicies(saved, newIds),
    versionInDoubt: false,
    submittedGroups: null,
    variants: saved.variants.map((variant) => {
      const status = statuses.get(variant.id);

      return {
        ...variant,
        id: newIds.get(variant.id) ?? variant.id,
        active: status ? status === 'active' : variant.active,
      };
    }),
    rules: saved.rules && {
      basePriceRules: renameTargets(saved.rules.basePriceRules),
      membershipPriceRules: renameTargets(saved.rules.membershipPriceRules),
    },
  };
}

function toPositive(value: number | null): number | null {
  return value !== null && value > 0 ? value : null;
}

export function planPrices(
  form: EditorForm,
  saved: SavedState
): ReplacePricingRulesDto | null {
  if (!saved.rules) {
    return null;
  }

  const table = readTablePrices(
    saved.rules,
    saved.variants.map((variant) => variant.id)
  );

  if (!table.editable) {
    return null;
  }

  const rowsByVariantId = new Map(form.rows.map((row) => [row.variantId, row]));
  let changed = saved.rulesInDoubt;

  const prices = saved.variants.map(({ id }) => {
    const before = table.prices.get(id);
    const source = rowsByVariantId.get(id) ?? before;
    const price = toPositive(source?.price ?? null);
    const membershipPrice = toPositive(source?.membershipPrice ?? null);

    if (
      price !== toPositive(before?.price ?? null) ||
      membershipPrice !== toPositive(before?.membershipPrice ?? null)
    ) {
      changed = true;
    }

    return { variantId: id, price, membershipPrice };
  });

  return changed ? toPricingRules(prices) : null;
}

export function toLinks(row: EditorRow): SkuLink[] {
  if (row.bundle) {
    return row.bundle.map(({ skuId, quantity }) => ({ skuId, quantity }));
  }

  return row.sku ? [{ skuId: row.sku.id, quantity: row.quantityPerSale }] : [];
}

export function toLinksKey(links: SkuLink[]): string {
  return links
    .map((link) => `${link.skuId}:${link.quantity}`)
    .sort()
    .join();
}

function matchesSaved(row: EditorRow, saved: SavedMatching): boolean {
  return (
    toLinksKey(toLinks(row)) === toLinksKey(saved.links) &&
    row.saleMode === readSaleMode(saved.policy) &&
    row.date === readSaleDate(saved.policy) &&
    row.discontinuing === (saved.policy.discontinuing ?? false)
  );
}

function planAllMatchings(
  form: EditorForm,
  saved: SavedState,
  masterId: string
): BulkUpsertMatchingItemDto[] {
  const { matchings } = saved;

  if (!matchings) {
    return [];
  }

  const inheritingIds = new Set(
    saved.variants
      .filter((variant) => saved.linkedKeys.has(toVariantKey(variant.valueIds)))
      .map((variant) => variant.id)
  );

  return form.rows.flatMap((row): BulkUpsertMatchingItemDto[] => {
    if (!row.variantId) {
      return [];
    }

    const before = matchings.get(row.variantId) ?? UNSAVED_MATCHING;

    if (
      !saved.matchingsToSend.has(row.variantId) &&
      !saved.matchingsInDoubt.has(row.variantId) &&
      matchesSaved(row, before)
    ) {
      return [];
    }

    return [
      {
        variantId: row.variantId,
        masterId,
        links: toLinks(row),
        policy: toMatchingPolicy(row, before.policy),
        ...(!saved.published && { expectNotLive: true }),
        ...(!saved.published &&
          isUnlinked(row) &&
          inheritingIds.has(row.variantId) && { keepUnlinked: true }),
        ...(saved.skuCreations.has(row.variantId) &&
          before.links.length === 0 && { expectUnlinked: true }),
      },
    ];
  });
}

export function planMatchings(
  form: EditorForm,
  saved: SavedState,
  masterId: string
): BulkUpsertMatchingItemDto[] {
  return planAllMatchings(form, saved, masterId).filter(
    (item) => !saved.liveIds.has(item.variantId)
  );
}

export function planHeldMatchings(
  form: EditorForm,
  saved: SavedState,
  masterId: string
): BulkUpsertMatchingItemDto[] {
  return planAllMatchings(form, saved, masterId).filter((item) =>
    saved.liveIds.has(item.variantId)
  );
}

export type RefusedLinks = { row: EditorRow; current: EditorRow };

type HeldSource = { form: EditorForm; saved: SavedState };

type LastAttempt = HeldSource & {
  refused: ReadonlyMap<string, RefusedLinks>;
};

function chooseLinks(
  mine: SkuLink[],
  base: SkuLink[],
  current: SkuLink[],
  readBeforeSend: SkuLink[] | null
): 'mine' | 'current' | 'refused' {
  const mineKey = toLinksKey(mine);
  const currentKey = toLinksKey(current);

  if (mineKey === toLinksKey(base) || mineKey === currentKey) {
    return 'current';
  }

  if (readBeforeSend && currentKey !== toLinksKey(readBeforeSend)) {
    return 'refused';
  }

  const isSameSku = (links: SkuLink[]) =>
    links.length === 1 && links[0].skuId === base[0]?.skuId;
  const isQuantityOnly = base.length === 1 && isSameSku(mine);

  return isQuantityOnly && !isSameSku(current) ? 'refused' : 'mine';
}

function mergeSentPolicy(
  row: EditorRow,
  sent: StockPolicyDto,
  current: StockPolicyDto
) {
  const currentRow: EditorRow = {
    ...row,
    saleMode: readSaleMode(current),
    date: readSaleDate(current),
    discontinuing: current.discontinuing ?? false,
  };

  return mergePolicy(currentRow, sent, {
    ...sent,
    ...toMatchingPolicy(row, sent),
  });
}

export function withLinks(
  row: EditorRow,
  item: VariantMatchingBatchItemDto
): EditorRow {
  return { ...row, ...(readLinks(item) ?? NO_LINKS) };
}

export function mergeHeldRows(
  origin: HeldSource,
  last: LastAttempt | null,
  items: VariantMatchingBatchItemDto[]
): { form: EditorForm; refused: Map<string, RefusedLinks> } {
  const itemById = new Map(items.map((item) => [item.variantId, item]));
  const lastRows = new Map(last?.form.rows.map((row) => [row.variantId, row]));
  const refused = new Map<string, RefusedLinks>();

  const rows = origin.form.rows.flatMap((row): EditorRow[] => {
    const item = row.variantId ? itemById.get(row.variantId) : undefined;

    if (!item) {
      return [];
    }

    const id = item.variantId;
    const base = origin.saved.matchings?.get(id) ?? UNSAVED_MATCHING;
    const isInDoubt = last?.saved.matchingsInDoubt.has(id) ?? false;
    const sentFrom = last?.saved.matchings?.get(id) ?? UNSAVED_MATCHING;
    const lastRow = lastRows.get(id);
    const policy =
      isInDoubt && lastRow
        ? mergeSentPolicy(lastRow, sentFrom.policy, item.stockPolicy)
        : mergePolicy(row, base.policy, item.stockPolicy);
    const current = withLinks({ ...row, ...policy }, item);
    const choice = chooseLinks(
      toLinks(row),
      base.links,
      toLinks(current),
      isInDoubt && !last?.refused.has(id) ? sentFrom.links : null
    );

    if (choice === 'refused') {
      refused.set(id, { row, current });
    }

    return [choice === 'mine' ? { ...row, ...policy } : current];
  });

  return { form: { ...origin.form, rows }, refused };
}

export type NewSkuRequest = { rowKey: string; sku: CreateSkuInputDto };

export function planNewSkus(
  form: EditorForm,
  saved: SavedState,
  masterId: string,
  requests: NewSkuRequest[]
): BulkUpsertMatchingItemDto[] | null {
  const rowByKey = new Map(form.rows.map((row) => [row.key, row]));

  const items = requests.flatMap(
    ({ rowKey, sku }): BulkUpsertMatchingItemDto[] => {
      const row = rowByKey.get(rowKey);

      if (!row?.variantId || !isUnlinked(row)) {
        return [];
      }

      const before = saved.matchings?.get(row.variantId) ?? UNSAVED_MATCHING;

      return [
        {
          variantId: row.variantId,
          masterId,
          links: [{ newSku: sku, quantity: row.quantityPerSale }],
          policy: toMatchingPolicy(row, before.policy),
          expectNotLive: true,
          expectUnlinked: true,
        },
      ];
    }
  );

  return items.length === requests.length ? items : null;
}

export function submitSkuCreation(
  saved: SavedState,
  variantIds: string[]
): SavedState {
  return {
    ...saved,
    skuCreations: new Map([
      ...saved.skuCreations,
      ...variantIds.map((id): [string, SkuCreation] => [id, 'unread']),
    ]),
  };
}

export function findUnreadSkus({
  skuCreations,
  variants,
}: SavedState): string[] {
  return variants
    .map((variant) => variant.id)
    .filter((id) => skuCreations.get(id) === 'unread');
}

export function submitMatchings(
  saved: SavedState,
  variantIds: string[]
): SavedState {
  return {
    ...saved,
    matchingsInDoubt: new Set([...saved.matchingsInDoubt, ...variantIds]),
  };
}

export function acceptMatchings(
  saved: SavedState,
  items: VariantMatchingBatchItemDto[]
): SavedState {
  const matchings = new Map(saved.matchings);
  const matchingsToSend = new Set(saved.matchingsToSend);
  const matchingsInDoubt = new Set(saved.matchingsInDoubt);
  const skuCreations = new Map(saved.skuCreations);

  for (const item of items) {
    const matching = toSavedMatching(item);
    matchings.set(item.variantId, matching);

    if (matching.links.length > 0) {
      skuCreations.delete(item.variantId);
    } else if (skuCreations.has(item.variantId)) {
      skuCreations.set(item.variantId, 'unlinked');
    }

    matchingsToSend.delete(item.variantId);
    matchingsInDoubt.delete(item.variantId);
  }

  return {
    ...saved,
    matchings,
    matchingsToSend,
    matchingsInDoubt,
    skuCreations,
  };
}

export function readRecoveries(
  saved: SavedState,
  items: VariantMatchingBatchItemDto[]
): Recoveries {
  return new Map(
    items.map((item) => {
      const { policy } =
        saved.matchings?.get(item.variantId) ?? UNSAVED_MATCHING;

      return [
        item.variantId,
        { links: readLinks(item), before: policy, policy: item.stockPolicy },
      ];
    })
  );
}

export function acceptReadMatchings(
  saved: SavedState,
  items: VariantMatchingBatchItemDto[]
): SavedState {
  return {
    ...acceptMatchings(saved, items),
    matchingsToSend: saved.matchingsToSend,
  };
}

export function findHeld(form: EditorForm, saved: SavedState): HeldInput[] {
  const held: HeldInput[] = [];
  const name = form.basics.name?.trim();

  if (name === '' && saved.basics.name?.trim() !== '') {
    held.push('name');
  }

  if (
    hasIncompleteOptions(form.groups) ||
    form.rows.some((row) => row.variantId === null)
  ) {
    held.push('options');
  }

  const hasDoubtfulMatching = saved.variants.some((variant) =>
    saved.matchingsInDoubt.has(variant.id)
  );

  if (
    saved.versionInDoubt ||
    saved.rulesInDoubt ||
    hasDoubtfulMatching ||
    findUnreadSkus(saved).length > 0
  ) {
    held.push('unconfirmed');
  }

  return held;
}
