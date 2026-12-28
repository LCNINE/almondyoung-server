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
  NEW_POLICY,
  readSale,
  toFullPolicy,
  toMatchingPolicy,
  type FullPolicy,
} from '../model/sale-mode';
import { inheritMatching } from '../model/inherit-matching';
import { NO_LINKS, listLinks, readLinks } from '../model/stock-links';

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

type SavedMatching = { links: SkuLink[]; policy: FullPolicy };

export type SavedState = {
  basics: EditorBasics;
  optionGroups: ProductOptionGroup[];
  variants: SavedVariant[];
  liveIdByKey: ReadonlyMap<string, string>;
  rules: PricingRulesResponseDto | null;
  matchings: ReadonlyMap<string, SavedMatching> | null;
  ids: ReadonlyMap<string, string>;
  versionInDoubt: boolean;
  rulesInDoubt: boolean;
  matchingsToSend: ReadonlySet<string>;
  unansweredMatchings: ReadonlyMap<string, BulkUpsertMatchingItemDto>;
  conflicts: ReadonlyMap<string, VariantMatchingBatchItemDto>;
};

export type HeldInput =
  | 'name'
  | 'options'
  | 'links'
  | 'prices'
  | 'permission'
  | 'denied'
  | 'unconfirmed';

const SINGLE_KEY = 'single';

const UNSAVED_MATCHING: SavedMatching = { links: [], policy: NEW_POLICY };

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

function toSavedMatching(item: VariantMatchingBatchItemDto): SavedMatching {
  return {
    links: toSkuLinks(listLinks(item)),
    policy: toFullPolicy(item.stockPolicy),
  };
}

export function readStored(
  item: VariantMatchingBatchItemDto
): Partial<EditorRow> {
  return { ...NO_LINKS, ...readLinks(item), ...readSale(item.stockPolicy) };
}

export function createSavedState(loaded: LoadedEditor): SavedState {
  const liveVariants = loaded.live?.version.variants ?? [];
  const variants = toSavedVariants(loaded.version);
  const matchings =
    loaded.matchings &&
    new Map(
      [...(loaded.live?.matchings ?? []), ...loaded.matchings].map((item) => [
        item.variantId,
        toSavedMatching(item),
      ])
    );

  if (matchings && variants.some((variant) => !matchings.has(variant.id))) {
    throw new Error('matchings must cover every variant of the version');
  }

  return {
    basics: toEditorBasics(loaded.version),
    optionGroups: loaded.version.optionGroups,
    variants,
    liveIdByKey: new Map(
      liveVariants.map((variant) => [
        toVariantKey(variant.optionValues.map((value) => value.id)),
        variant.id,
      ])
    ),
    rules: loaded.rules,
    matchings,
    ids: new Map(),
    versionInDoubt: false,
    rulesInDoubt: false,
    matchingsToSend: new Set(),
    unansweredMatchings: new Map(),
    conflicts: new Map(),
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

export function submitVersion(saved: SavedState): SavedState {
  return { ...saved, versionInDoubt: true };
}

export function acceptVersion(
  saved: SavedState,
  version: MasterVersionDetailDto,
  sent: ProductOptionGroupFormRow[] | null = null
): SavedState {
  const variants = toSavedVariants(version);
  const next: SavedState = {
    ...saved,
    optionGroups: version.optionGroups,
    variants,
    versionInDoubt: false,
  };
  const groups = sent ?? [];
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

function toOptionsKey(
  groups: {
    id: string | null;
    displayName: string;
    values: { id: string | null; displayName: string }[];
  }[]
): string {
  return groups
    .map(({ id, displayName, values }) =>
      JSON.stringify([
        id,
        displayName.trim(),
        values
          .map((value) => JSON.stringify([value.id, value.displayName.trim()]))
          .sort(),
      ])
    )
    .sort()
    .join();
}

export function hasOnlyOptions(
  saved: SavedState,
  sent: ProductOptionGroupFormRow[] | null,
  version: MasterVersionDetailDto
): boolean {
  if (!sent) {
    return (
      toContentKey(saved.optionGroups) === toContentKey(version.optionGroups)
    );
  }

  const accepted = acceptVersion(saved, version, sent);
  const { groups } = assignIds(
    { basics: {}, groups: sent, rows: [] },
    accepted
  );

  return toOptionsKey(groups) === toOptionsKey(version.optionGroups);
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

function readPriceOf(
  { rules }: SavedState,
  ids: string[]
): (variantId: string) => Pick<EditorRow, 'price' | 'membershipPrice'> {
  const table = rules && readTablePrices(rules, ids);
  const prices = table?.editable ? table.prices : null;

  return (variantId) =>
    prices?.get(variantId) ?? { price: null, membershipPrice: null };
}

function idsOf({ variants }: SavedState): string[] {
  return variants.map(({ id }) => id);
}

const CLEARED = 0;

function followPrice(
  mine: number | null,
  was: number | null,
  now: number | null,
  isTable: boolean
): number | null {
  if (mine === was) {
    return now;
  }

  return isTable ? mine || null : (mine ?? CLEARED);
}

function readInherited(
  { groups }: EditorForm,
  { variants }: SavedState,
  priceOf: ReturnType<typeof readPriceOf>,
  row: EditorRow
): { price: boolean; membershipPrice: boolean } {
  const idByClientId = new Map(
    groups.flatMap(({ values }) =>
      values.map(({ clientId, id }) => [clientId, id])
    )
  );
  const ids =
    row.key === SINGLE_KEY
      ? []
      : row.key
          .split('.')
          .map((clientId) => idByClientId.get(clientId) ?? clientId);
  const prices = variants
    .filter(
      ({ valueIds }) =>
        valueIds.every((id) => ids.includes(id)) ||
        ids.every((id) => valueIds.includes(id))
    )
    .map(({ id }) => priceOf(id));

  return {
    price: prices.some(({ price }) => price !== null),
    membershipPrice: prices.some(
      ({ membershipPrice }) => membershipPrice !== null
    ),
  };
}

export function followPrices(
  form: EditorForm,
  before: SavedState,
  after: SavedState
): EditorForm {
  if (before.rules === after.rules || !before.rules || !after.rules) {
    return form;
  }

  const isTable = readTablePrices(after.rules, []).editable;

  if (before.rulesInDoubt && isTable) {
    return form;
  }

  const known = assignIds(form, before);
  const { rows } = assignIds(form, after);
  const wasOf = readPriceOf(before, idsOf(before));
  const nowOf = readPriceOf(after, idsOf(after));

  return {
    ...form,
    rows: form.rows.map((row, index) => {
      const { variantId } = rows[index];
      const knownId = known.rows[index].variantId;

      if (!knownId) {
        const had = readInherited(known, before, wasOf, row);

        return isTable
          ? row
          : {
              ...row,
              price: row.price ?? (had.price ? CLEARED : null),
              membershipPrice:
                row.membershipPrice ?? (had.membershipPrice ? CLEARED : null),
            };
      }

      if (!variantId) {
        return row;
      }

      const [was, now] = [wasOf(knownId), nowOf(variantId)];

      return {
        ...row,
        price: followPrice(row.price, was.price, now.price, isTable),
        membershipPrice: followPrice(
          row.membershipPrice,
          was.membershipPrice,
          now.membershipPrice,
          isTable
        ),
      };
    }),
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
    ...saved,
    versionInDoubt: false,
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

function readOption(row: EditorRow): SavedMatching {
  return { links: toLinks(row), policy: toMatchingPolicy(row) };
}

function isSameOption(a: SavedMatching, b: SavedMatching): boolean {
  return (
    toLinksKey(a.links) === toLinksKey(b.links) &&
    JSON.stringify(a.policy) === JSON.stringify(b.policy)
  );
}

function readBase(
  saved: SavedState,
  variantId: string,
  liveId: string | undefined
): SavedMatching {
  return (
    saved.matchings?.get(variantId) ??
    saved.matchings?.get(liveId ?? '') ??
    UNSAVED_MATCHING
  );
}

type Option = {
  row: EditorRow;
  variantId: string;
  liveId: string | undefined;
  base: SavedMatching;
  mine: SavedMatching;
  isEdited: boolean;
};

function listOptions({ form, saved }: HeldStock): Option[] {
  if (!saved.matchings) {
    return [];
  }

  const keyById = new Map(
    saved.variants.map(({ id, valueIds }) => [id, toVariantKey(valueIds)])
  );

  return form.rows.flatMap((row): Option[] => {
    const { variantId } = row;

    if (!variantId) {
      return [];
    }

    const liveId = saved.liveIdByKey.get(keyById.get(variantId) ?? '');
    const base = readBase(saved, variantId, liveId);
    const mine = readOption(row);

    return [
      {
        row,
        variantId,
        liveId,
        base,
        mine,
        isEdited: !isSameOption(mine, base),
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
    listConflicts({ form, saved }).map(({ row }) => row.variantId)
  );

  return listOptions({ form, saved }).flatMap(
    ({ variantId, liveId, base, mine, isEdited }) => {
      const unanswered = saved.unansweredMatchings.get(variantId);

      if (liveId || asked.has(variantId)) {
        return [];
      }

      if (unanswered) {
        return [unanswered];
      }

      return isEdited || saved.matchingsToSend.has(variantId)
        ? [
            {
              variantId,
              masterId,
              ...mine,
              expectNotLive: true,
              expectedLinks: base.links,
              expectedPolicy: base.policy,
            },
          ]
        : [];
    }
  );
}

export type HeldStock = { form: EditorForm; saved: SavedState };

export type HeldOption = { variantId: string; liveId: string };

export const HELD_LIMIT = 500;

export const HELD_LIMIT_REASON = `판매 중인 옵션은 재고 연결과 판매 방식을 한 번에 ${HELD_LIMIT}개까지 바꿀 수 있어요. ${HELD_LIMIT}개까지만 바꿔서 반영한 뒤 나머지를 바꿔 주세요.`;

export function listHeld(held: HeldStock): HeldOption[] {
  return listOptions(held).flatMap(({ variantId, liveId, isEdited }) =>
    liveId && isEdited ? [{ variantId, liveId }] : []
  );
}

export type OptionConflict = {
  row: EditorRow;
  current: EditorRow;
  item: VariantMatchingBatchItemDto;
  twin?: VariantMatchingBatchItemDto;
};

function toConflict(
  row: EditorRow,
  item: VariantMatchingBatchItemDto
): OptionConflict {
  return { row, current: { ...row, ...readStored(item) }, item };
}

export type HeldChoice = 'mine' | 'current';

export type HeldChoices = ReadonlyMap<string, HeldChoice>;

export type HeldStockPlan = {
  changes: HeldStockChangeDto[];
  refused: OptionConflict[];
};

export function planHeld(
  held: HeldStock,
  items: ReadonlyMap<string, VariantMatchingBatchItemDto>
): HeldStockPlan & { same: VariantMatchingBatchItemDto[] } {
  const plan: ReturnType<typeof planHeld> = {
    changes: [],
    refused: [],
    same: [],
  };

  for (const { row, variantId, liveId, base, mine, isEdited } of listOptions(
    held
  )) {
    if (!isEdited || !liveId) {
      continue;
    }

    const own = items.get(variantId);
    const twin = items.get(liveId);

    if (!own || !twin) {
      throw new Error('the option on sale was not read');
    }

    const item = inheritMatching(own, twin);
    const now = toSavedMatching(item);

    if (isSameOption(now, mine)) {
      plan.same.push(item);
    } else if (isSameOption(now, base)) {
      plan.changes.push({
        variantId,
        ...(toLinksKey(mine.links) !== toLinksKey(now.links) && {
          links: mine.links,
        }),
        policy: mine.policy,
        expected: now,
      });
    } else {
      plan.refused.push({ ...toConflict(row, item), twin });
    }
  }

  return plan;
}

export function settleOption(
  { form, saved }: HeldStock,
  item: VariantMatchingBatchItemDto,
  choice: HeldChoice
): HeldStock {
  const { variantId } = item;
  const matchingsToSend = new Set(saved.matchingsToSend);
  const conflicts = new Map(saved.conflicts);
  matchingsToSend.delete(variantId);
  conflicts.delete(variantId);

  return {
    form:
      choice === 'mine'
        ? form
        : {
            ...form,
            rows: form.rows.map((row) =>
              row.variantId === variantId
                ? { ...row, ...readStored(item) }
                : row
            ),
          },
    saved: {
      ...saved,
      matchings: new Map(saved.matchings).set(variantId, toSavedMatching(item)),
      matchingsToSend,
      conflicts,
    },
  };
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

export function listConflicts({ form, saved }: HeldStock): OptionConflict[] {
  return form.rows.flatMap((row): OptionConflict[] => {
    const item = saved.conflicts.get(row.variantId ?? '');

    return item && !isSameOption(readOption(row), toSavedMatching(item))
      ? [toConflict(row, item)]
      : [];
  });
}

export function acceptMatchings(
  saved: SavedState,
  items: VariantMatchingBatchItemDto[]
): SavedState {
  const matchings = new Map(saved.matchings);
  const matchingsToSend = new Set(saved.matchingsToSend);
  const unansweredMatchings = new Map(saved.unansweredMatchings);
  const conflicts = new Map(saved.conflicts);

  for (const item of items) {
    matchings.set(item.variantId, toSavedMatching(item));
    matchingsToSend.delete(item.variantId);
    unansweredMatchings.delete(item.variantId);
    conflicts.delete(item.variantId);
  }

  return {
    ...saved,
    matchings,
    matchingsToSend,
    unansweredMatchings,
    conflicts,
  };
}

export function noteStored(
  { form, saved }: HeldStock,
  items: VariantMatchingBatchItemDto[]
): SavedState {
  const mineById = new Map(
    form.rows.map((row) => [row.variantId, readOption(row)])
  );
  const isMine = (item: VariantMatchingBatchItemDto) => {
    const mine = mineById.get(item.variantId);

    return mine !== undefined && isSameOption(mine, toSavedMatching(item));
  };
  const next = acceptMatchings(saved, items.filter(isMine));

  return {
    ...next,
    conflicts: new Map([
      ...next.conflicts,
      ...items
        .filter((item) => !isMine(item))
        .map((item) => [item.variantId, item] as const),
    ]),
  };
}

const UNCOMPARED = [
  'createdAt',
  'updatedAt',
  'draftOwnerId',
  'purchaseConstraint',
  'price',
  'priceSet',
  'priceSummary',
];

function toContentKey(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(toContentKey).sort().join()}]`;
  }

  if (typeof value !== 'object' || value === null) {
    return JSON.stringify(value ?? null);
  }

  const fields = Object.entries(value)
    .filter(([key, field]) => field != null && !UNCOMPARED.includes(key))
    .map(([key, field]) => `${key}:${toContentKey(field)}`);

  return `{${fields.sort().join()}}`;
}

function readContent({ version, rules, matchings }: LoadedVersion) {
  return {
    version: {
      ...version,
      categories: version.categories.map(({ id, isPrimary }) => [
        id,
        isPrimary,
      ]),
      tagValues: version.tagValues?.map(({ id }) => id),
      images: [...version.images]
        .sort(
          (a, b) =>
            Number(b.isPrimary) - Number(a.isPrimary) ||
            a.sortOrder - b.sortOrder
        )
        .map(({ fileId, isPrimary }, index) => ({ index, fileId, isPrimary })),
    },
    rules: rules && [
      ...rules.basePriceRules.map((rule) => ({ ...rule, id: null })),
      ...rules.membershipPriceRules.map((rule) => ({ ...rule, id: null })),
    ],
    matchings: matchings?.map((item) => ({
      variantId: item.variantId,
      ...toSavedMatching(item),
    })),
  };
}

export function isSameContent(a: LoadedVersion, b: LoadedVersion): boolean {
  return toContentKey(readContent(a)) === toContentKey(readContent(b));
}

export function isUntouchedCopy(
  parent: LoadedVersion,
  copy: LoadedVersion
): boolean {
  const { id, version, status, parentVersionId } = parent.version;

  return (
    copy.version.status === 'draft' &&
    toContentKey(copy.version.purchaseConstraint) ===
      toContentKey(parent.version.purchaseConstraint) &&
    isSameContent(parent, {
      ...copy,
      version: { ...copy.version, id, version, status, parentVersionId },
    })
  );
}

export function hasUnsavedPrice({
  price,
  membershipPrice,
}: Pick<EditorRow, 'price' | 'membershipPrice'>): boolean {
  return price !== null || membershipPrice !== null;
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

  if (listConflicts({ form, saved }).length > 0) {
    held.push('links');
  }

  if (
    saved.rules &&
    !readTablePrices(saved.rules, []).editable &&
    form.rows.some(hasUnsavedPrice)
  ) {
    held.push('prices');
  }

  const hasDoubtfulMatching = saved.variants.some((variant) =>
    saved.unansweredMatchings.has(variant.id)
  );

  if (saved.versionInDoubt || saved.rulesInDoubt || hasDoubtfulMatching) {
    held.push('unconfirmed');
  }

  return held;
}
