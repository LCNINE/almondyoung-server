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
  HeldStockChangeDto,
  SkuMappingDto,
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
  hasPolicyChange,
  mergeHeldPolicy,
  readRowPolicy,
  readSale,
  readSaleDate,
  readSaleMode,
  takePolicyFields,
  toMatchingPolicy,
  type FullPolicy,
  type HeldDecision,
  type PolicyField,
} from '../model/sale-mode';
import {
  isUnlinked,
  NO_LINKS,
  readLinks,
  toStockLinks,
} from '../model/stock-links';

export type SaveStep = 'version' | 'prices' | 'matching';

export type StepAccess = 'allowed' | 'denied' | 'unknown';

export type EditorBasics = Omit<UpdateMasterVersionDto, 'optionDiff'>;

export type EditorForm = {
  basics: EditorBasics;
  groups: ProductOptionGroupFormRow[];
  rows: EditorRow[];
};

export type LoadedMatching = VariantMatchingBatchItemDto & {
  isInherited?: boolean;
};

export type LoadedVersion = {
  version: MasterVersionDetailDto;
  rules: PricingRulesResponseDto | null;
  matchings: LoadedMatching[] | null;
};

export type LoadedEditor = LoadedVersion & {
  live?: LoadedVersion;
  drafts?: MasterVersionDto[];
};

type SkuLink = { skuId: string; quantity: number };

type SavedVariant = { id: string; valueIds: string[]; active: boolean };

type SavedMatching = {
  links: SkuLink[];
  policy: StockPolicyDto;
  isInherited?: boolean;
};

export type SavedState = {
  basics: EditorBasics;
  optionGroups: ProductOptionGroup[];
  variants: SavedVariant[];
  liveIds: ReadonlySet<string>;
  linkedKeys: ReadonlySet<string>;
  rules: PricingRulesResponseDto | null;
  matchings: ReadonlyMap<string, SavedMatching> | null;
  ids: ReadonlyMap<string, string>;
  replacedByKey: ReadonlyMap<string, string>;
  versionInDoubt: boolean;
  submittedGroups: ProductOptionGroupFormRow[] | null;
  rulesInDoubt: boolean;
  matchingsToSend: ReadonlySet<string>;
  decided: ReadonlyMap<string, HeldDecision<HeldField>>;
  unansweredMatchings: ReadonlyMap<string, BulkUpsertMatchingItemDto>;
  linkConflicts: ReadonlyMap<string, SkuMappingDto[]>;
};

export type HeldInput =
  | 'name'
  | 'options'
  | 'links'
  | 'permission'
  | 'unconfirmed';

const SINGLE_KEY = 'single';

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

function toSkuLinks(links: SkuMappingDto[]): SkuLink[] {
  return links.map(({ skuId, quantity }) => ({ skuId, quantity }));
}

function toSavedMatching(item: LoadedMatching): SavedMatching {
  return {
    links: toSkuLinks(item.matching?.links ?? []),
    policy: item.stockPolicy,
    ...(item.isInherited && { isInherited: true }),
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
    rules: loaded.rules,
    matchings,
    ids: new Map(),
    replacedByKey: new Map(),
    versionInDoubt: false,
    submittedGroups: null,
    rulesInDoubt: false,
    matchingsToSend: new Set(),
    decided: new Map(),
    unansweredMatchings: new Map(),
    linkConflicts: new Map(),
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
    const kept = saved.decided.get(row.variantId)?.policy;
    const hasHiddenEdit =
      kept && hasPolicyChange(before.policy, readRowPolicy(row, kept));

    if (
      !hasHiddenEdit &&
      !saved.matchingsToSend.has(row.variantId) &&
      !saved.unansweredMatchings.has(row.variantId) &&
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
        expectNotLive: true,
        expectedLinks: before.isInherited ? [] : before.links,
        ...(isUnlinked(row) &&
          inheritingIds.has(row.variantId) && { keepUnlinked: true }),
      },
    ];
  });
}

export function planMatchings(
  form: EditorForm,
  saved: SavedState,
  masterId: string
): BulkUpsertMatchingItemDto[] {
  const asked = new Set(
    listLinkConflicts({ form, saved }).map(({ row }) => row.variantId)
  );

  return planAllMatchings(form, saved, masterId)
    .filter(
      ({ variantId }) => !saved.liveIds.has(variantId) && !asked.has(variantId)
    )
    .map((item) => saved.unansweredMatchings.get(item.variantId) ?? item);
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

export type HeldField = 'links' | PolicyField;

export type RefusedEdits = {
  fields: HeldField[];
  row: EditorRow;
  current: EditorRow;
  policy: { mine: FullPolicy; current: FullPolicy };
};

export type HeldChoice = 'mine' | 'current';

export type HeldChoices = ReadonlyMap<string, HeldChoice>;

export type KeptPolicies = ReadonlyMap<string, StockPolicyDto>;

export function toHeldKey(variantId: string, field: HeldField): string {
  return `${variantId}:${field}`;
}

export type HeldStock = { form: EditorForm; saved: SavedState };

export type HeldPlan = {
  variantId: string;
  change: HeldStockChangeDto | null;
  refused: RefusedEdits | null;
};

export type HeldStockPlan = {
  changes: HeldStockChangeDto[];
  refused: RefusedEdits[];
};

export function compareHeld(
  { form, saved }: HeldStock,
  items: VariantMatchingBatchItemDto[]
): HeldPlan[] {
  const rows = new Map(form.rows.map((row) => [row.variantId, row]));

  return items.flatMap((item): HeldPlan[] => {
    const { variantId } = item;
    const row = rows.get(variantId);

    if (!row) {
      return [];
    }

    const base = saved.matchings?.get(variantId) ?? UNSAVED_MATCHING;
    const decision = saved.decided.get(variantId);
    const now = toSavedMatching(item);
    const [baseKey, mineKey, nowKey] = [
      base.links,
      toLinks(row),
      now.links,
    ].map(toLinksKey);
    const isUntouched = nowKey === baseKey;
    const isLinkDecided = decision?.fields.has('links') ?? false;
    const isLinkRefused =
      !isUntouched &&
      (isLinkDecided || mineKey !== baseKey) &&
      mineKey !== nowKey;
    const sale = mergeHeldPolicy(row, base.policy, now.policy, decision);
    const current: EditorRow = {
      ...row,
      ...readSale(sale.merged),
      ...(!isUntouched && (readLinks(item) ?? NO_LINKS)),
    };
    const sendsLink = isUntouched && mineKey !== nowKey;
    const sendsPolicy = Object.keys(sale.patch).length > 0;
    const isDecisionOnly = decision && !sendsLink && !sendsPolicy;
    const { discontinuing } = sale.current;
    const policy = isDecisionOnly ? { discontinuing } : sale.patch;
    const seen = isDecisionOnly ? { ...sale.seen, discontinuing } : sale.seen;
    const fields: HeldField[] = [
      ...(isLinkRefused ? (['links'] as const) : []),
      ...sale.refused,
    ];

    return [
      {
        variantId,
        change:
          sendsLink || sendsPolicy || isDecisionOnly
            ? {
                variantId,
                ...(sendsLink && { links: toLinks(row) }),
                ...((sendsPolicy || isDecisionOnly) && { policy }),
                expected: {
                  ...((sendsLink || isLinkDecided) && { links: now.links }),
                  ...(Object.keys(seen).length > 0 && { policy: seen }),
                },
              }
            : null,
        refused:
          fields.length > 0
            ? {
                fields,
                row: {
                  ...(isLinkRefused ? row : current),
                  ...readSale(sale.mine),
                },
                current,
                policy: { mine: sale.mine, current: sale.current },
              }
            : null,
      },
    ];
  });
}

export function decideHeld(
  { form, saved }: HeldStock,
  refused: RefusedEdits[],
  items: VariantMatchingBatchItemDto[],
  choices: HeldChoices
): HeldStock {
  const decided = new Map(saved.decided);
  const rows = new Map<string, EditorRow>();

  for (const { fields, row, current, policy } of refused) {
    const { variantId } = row;

    if (
      !variantId ||
      !fields.every((field) => choices.has(toHeldKey(variantId, field)))
    ) {
      continue;
    }

    const isMine = (field: HeldField) =>
      choices.get(toHeldKey(variantId, field)) === 'mine';
    const dropped = fields.flatMap((field) =>
      field === 'links' || isMine(field) ? [] : field
    );
    const chosen = takePolicyFields(policy.mine, policy.current, dropped);
    const { sku, bundle, quantityPerSale } = isMine('links') ? row : current;

    decided.set(variantId, {
      policy: chosen,
      fields: new Set([
        ...(saved.decided.get(variantId)?.fields ?? []),
        ...fields,
      ]),
    });
    rows.set(variantId, {
      ...current,
      ...readSale(chosen),
      sku,
      bundle,
      quantityPerSale,
    });
  }

  return {
    form: {
      ...form,
      rows: form.rows.map((row) => {
        const next = row.variantId && rows.get(row.variantId);

        return next
          ? {
              ...row,
              sku: next.sku,
              bundle: next.bundle,
              quantityPerSale: next.quantityPerSale,
              saleMode: next.saleMode,
              date: next.date,
              discontinuing: next.discontinuing,
            }
          : row;
      }),
    },
    saved: {
      ...acceptReadMatchings(
        saved,
        items.filter((item) => rows.has(item.variantId))
      ),
      decided,
    },
  };
}

export type HiddenEdit = {
  row: EditorRow;
  mine: FullPolicy;
  current: StockPolicyDto;
};

export function listHiddenRestocks({ form, saved }: HeldStock): HiddenEdit[] {
  return form.rows.flatMap((row) => {
    const decision = row.variantId && saved.decided.get(row.variantId);
    const base = row.variantId && saved.matchings?.get(row.variantId);

    if (!decision || !base || row.saleMode !== 'comingSoon') {
      return [];
    }

    const mine = readRowPolicy(row, decision.policy);

    return hasPolicyChange(base.policy, mine, 'restock')
      ? [{ row, mine, current: base.policy }]
      : [];
  });
}

export type NewSkuRequest = { rowKey: string; sku: CreateSkuInputDto };

export function submitMatchings(
  saved: SavedState,
  items: BulkUpsertMatchingItemDto[]
): SavedState {
  return {
    ...saved,
    unansweredMatchings: new Map([
      ...saved.unansweredMatchings,
      ...items.map((item) => [item.variantId, item] as const),
    ]),
  };
}

export function refuseMatchings(
  saved: SavedState,
  items: BulkUpsertMatchingItemDto[],
  retriedIds: ReadonlySet<string>
): SavedState {
  const unansweredMatchings = new Map(saved.unansweredMatchings);
  const matchingsToSend = new Set(saved.matchingsToSend);

  for (const { variantId } of items) {
    unansweredMatchings.delete(variantId);

    if (retriedIds.has(variantId)) {
      matchingsToSend.add(variantId);
    }
  }

  return { ...saved, unansweredMatchings, matchingsToSend };
}

export type StoredLinks = { variantId: string; links: SkuMappingDto[] };

export function noteLinkConflicts(
  saved: SavedState,
  conflicts: StoredLinks[]
): SavedState {
  return {
    ...saved,
    linkConflicts: new Map([
      ...saved.linkConflicts,
      ...conflicts.map(({ variantId, links }) => [variantId, links] as const),
    ]),
  };
}

export function listLinkConflicts({ form, saved }: HeldStock): RefusedEdits[] {
  return form.rows.flatMap((row): RefusedEdits[] => {
    const stored = row.variantId && saved.linkConflicts.get(row.variantId);

    if (!stored || toLinksKey(toLinks(row)) === toLinksKey(stored)) {
      return [];
    }

    const base = saved.matchings?.get(row.variantId ?? '') ?? UNSAVED_MATCHING;
    const policy = readRowPolicy(row, base.policy);

    return [
      {
        fields: ['links'],
        row,
        current: { ...row, ...toStockLinks(stored) },
        policy: { mine: policy, current: policy },
      },
    ];
  });
}

export function decideLinks(
  { form, saved }: HeldStock,
  variantId: string,
  choice: HeldChoice
): HeldStock {
  const stored = saved.linkConflicts.get(variantId);

  if (!stored) {
    return { form, saved };
  }

  const linkConflicts = new Map(saved.linkConflicts);
  const { policy } = saved.matchings?.get(variantId) ?? UNSAVED_MATCHING;

  linkConflicts.delete(variantId);

  return {
    form: {
      ...form,
      rows: form.rows.map((row) =>
        choice === 'current' && row.variantId === variantId
          ? { ...row, ...toStockLinks(stored) }
          : row
      ),
    },
    saved: {
      ...saved,
      linkConflicts,
      matchings: new Map(saved.matchings).set(variantId, {
        links: toSkuLinks(stored),
        policy,
      }),
    },
  };
}

export function acceptMatchings(
  saved: SavedState,
  items: VariantMatchingBatchItemDto[]
): SavedState {
  const matchings = new Map(saved.matchings);
  const matchingsToSend = new Set(saved.matchingsToSend);
  const unansweredMatchings = new Map(saved.unansweredMatchings);
  const linkConflicts = new Map(saved.linkConflicts);

  for (const item of items) {
    const matching = toSavedMatching(item);
    matchings.set(item.variantId, matching);

    matchingsToSend.delete(item.variantId);
    unansweredMatchings.delete(item.variantId);
    linkConflicts.delete(item.variantId);
  }

  return {
    ...saved,
    matchings,
    matchingsToSend,
    unansweredMatchings,
    linkConflicts,
  };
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

  if (listLinkConflicts({ form, saved }).length > 0) {
    held.push('links');
  }

  const hasDoubtfulMatching = saved.variants.some((variant) =>
    saved.unansweredMatchings.has(variant.id)
  );

  if (saved.versionInDoubt || saved.rulesInDoubt || hasDoubtfulMatching) {
    held.push('unconfirmed');
  }

  return held;
}
