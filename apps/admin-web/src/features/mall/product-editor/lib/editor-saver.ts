import type {
  BulkUpdateProductVariantDto,
  BulkUpdateProductVariantResultDto,
  MasterVersionDetailDto,
  UpdateMasterVersionDto,
} from '@/lib/services/products/products-detail.types';
import type {
  BulkUpsertMatchingItemDto,
  NewStockItemDto,
  VariantMatchingBatchItemDto,
  VariantMatchingBatchResponseDto,
} from '@/lib/types/dto/matching';
import type {
  PricingRulesResponseDto,
  ReplacePricingRulesDto,
} from '@/lib/types/dto/products';
import { parseServerError } from '@/lib/api/server-error';
import type { EditorRow } from '../model/editor-row';
import type { NamedSku } from '../model/match-sku';
import { compareExtras, type VersionExtras } from '../model/editor-diff';
import { readTakenNames, type TakenName } from '../model/new-sku';
import { isUnlinked } from '../model/stock-links';
import { readChangedVariants } from './apply-refusals';
import { explainSkuError } from './find-skus';
import { inheritMatchings } from './load-editor';
import { WriteBlocked } from './open-writes';
import {
  HELD_LIMIT,
  HELD_LIMIT_REASON,
  acceptMatchings,
  acceptStatuses,
  acceptVersion,
  assignIds,
  createSavedState,
  findHeld,
  followPrices,
  hasOnlyOptions,
  isSameContent,
  isUntouchedCopy,
  listConflicts,
  listHeld,
  noteStored,
  planHeld,
  planMatchings,
  planPrices,
  planStatuses,
  planVersion,
  refuseMatchings,
  restoreSaved,
  settleOption,
  submitMatchings,
  submitVersion,
  toLinks,
  toLinksKey,
  type EditorForm,
  type HeldChoice,
  type HeldChoices,
  type HeldInput,
  type HeldStock,
  type HeldStockPlan,
  type LoadedEditor,
  type LoadedVersion,
  type NewSkuRequest,
  type OptionConflict,
  type SaveStep,
  type SavedState,
  type StepAccess,
} from './save-plan';

const MATCHING_CHUNK = 100;
const STATUS_CHUNK = 500;
const MATCHING_PASSES = 3;

export type EditorSaveApi = {
  createDraft(): Promise<void>;
  claimDraft(): Promise<void>;
  adoptDraft(): Promise<boolean>;
  removeDraft(): Promise<void>;
  readExtras(openedId?: string): Promise<VersionExtras>;
  readVersion(openedId?: string): Promise<MasterVersionDetailDto>;
  readRules(openedId?: string): Promise<PricingRulesResponseDto>;
  updateVersion(dto: UpdateMasterVersionDto): Promise<MasterVersionDetailDto>;
  updateStatuses(
    updates: BulkUpdateProductVariantDto['updates']
  ): Promise<BulkUpdateProductVariantResultDto>;
  replaceRules(dto: ReplacePricingRulesDto): Promise<PricingRulesResponseDto>;
  saveMatchings(
    items: BulkUpsertMatchingItemDto[],
    newStocks?: NewStockItemDto[]
  ): Promise<VariantMatchingBatchResponseDto>;
  readMatchings(variantIds: string[]): Promise<VariantMatchingBatchItemDto[]>;
  findTakenNames(names: string[]): Promise<TakenName[]>;
};

type SentOptions = { form: EditorForm; dropGone: () => void };

type Creation = (NewStockItemDto & { rowKey: string })[];

export type NewSkuResult =
  | { status: 'created'; count: number }
  | { status: 'partial'; count: number; missing: string[] }
  | { status: 'changed' | 'unknown' }
  | { status: 'taken'; taken: TakenName[] }
  | { status: 'refused' | 'unchecked'; reason: string };

export type EditorSaverInput = {
  masterId: string;
  api: EditorSaveApi;
  loaded: LoadedEditor;
  getForm: () => EditorForm;
  updateForm: (update: (form: EditorForm) => EditorForm) => void;
  markGone: () => () => void;
  accessOf: (step: SaveStep) => StepAccess;
  getViewOnly: () => ViewOnly | null;
};

function chunk<T>(items: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size)
  );
}

export type StoredStock = {
  items: ReadonlyMap<string, VariantMatchingBatchItemDto>;
  heldIds: ReadonlySet<string>;
};

export type ContentChange = 'edited' | 'replaced';

export type ViewOnly = 'otherTab' | 'othersDraft';

export type WriteBlock =
  | ViewOnly
  | 'takenOver'
  | 'appliedElsewhere'
  | 'optionsChanged'
  | 'contentChanged';

export const BLOCK_REASONS: Record<WriteBlock, string> = {
  otherTab: '다른 탭에서 이 상품을 고치고 있어서 볼 수만 있어요.',
  othersDraft: '다른 직원이 작성하던 상품이라서 볼 수만 있어요.',
  takenOver: '다른 직원이 이어서 작성하고 있어서 저장을 멈췄어요.',
  appliedElsewhere: '다른 곳에서 먼저 반영한 상품이에요.',
  optionsChanged:
    '다른 곳에서 옵션이 바뀌어서 저장을 멈췄어요. 상품을 다시 열어 주세요.',
  contentChanged:
    '다른 곳에서 상품이 바뀌어서 저장을 멈췄어요. 상품을 다시 열어 주세요.',
};

export type DraftLeft = 'kept' | 'unsure';

type EditorSaver = {
  save: () => Promise<boolean>;
  getHeld: () => HeldInput[];
  createSkus: (requests: NewSkuRequest[]) => Promise<NewSkuResult>;
  recheckSkus: () => Promise<NewSkuResult | null>;
  getUnknownRows: () => ReadonlySet<string>;
  isReady: () => boolean;
  getContentChange: () => ContentChange | null;
  getDraftLeft: () => DraftLeft | null;
  requireDraft: () => void;
  allowDraft: () => void;
  getDraftError: () => unknown;
  getBlock: (viewOnly?: ViewOnly | null) => WriteBlock | null;
  assertWritable: (passes?: readonly WriteBlock[]) => void;
  getLive: () => LoadedVersion | undefined;
  getRules: () => PricingRulesResponseDto | null;
  getLinkConflicts: () => OptionConflict[];
  chooseLinks: (variantId: string, choice: HeldChoice) => void;
  hasHeldStock: () => boolean;
  arePicksLinked: (skuIdByRowKey: ReadonlyMap<string, string>) => boolean;
  countHeld: (rows?: EditorRow[]) => number;
  readStock: () => Promise<StoredStock>;
  planHeldStock: () => Promise<HeldStockPlan>;
  chooseHeldStock: (choices: HeldChoices) => void;
  noteRefusal: (error: unknown) => boolean;
  settleHeldStock: () => void;
};

const TAKEN_OVER_CODES = ['DRAFT_OWNED_BY_OTHER', 'DRAFT_OWNER_CHANGED'];

export function isTakenOverError(error: unknown): boolean {
  return TAKEN_OVER_CODES.includes(parseServerError(error).code ?? '');
}

function isDefiniteRefusal(error: unknown): boolean {
  const { status } = parseServerError(error);

  return status !== null && status >= 400 && status < 500 && status !== 408;
}

export function readRefusal(error: unknown): string | null {
  const { code, conflict, message } = parseServerError(error);
  const rejected =
    isDefiniteRefusal(error) && (!conflict || code?.startsWith('SKU_NAME_'));

  return rejected ? message : null;
}

const CREATION_REFUSALS = [
  'SKU_NAME_TAKEN',
  'SKU_NAME_REPEATED',
  'SKU_ID_TAKEN',
  'SKU_DELIVERY_PROFILE_REQUIRED',
  'SKU_DELIVERY_PROFILE_NOT_FOUND',
  'SKU_DIRECT_SUPPLIER_REQUIRED',
  'SKU_SUPPLIER_NOT_FOUND',
];

export const NOT_READY =
  '고칠 드래프트를 준비하지 못해서 저장하지 않았어요. 다시 눌러 주세요.';

class AccessBlocked extends Error {
  constructor(readonly access: StepAccess) {
    super(`access is ${access}`);
  }
}

class PassEnded extends Error {}

function reshapesOptions({ optionDiff }: UpdateMasterVersionDto): boolean {
  return Boolean(
    optionDiff?.add ??
    optionDiff?.remove ??
    optionDiff?.addValues ??
    optionDiff?.removeValues
  );
}

function linkRows(
  rows: EditorRow[],
  skuByRowKey: ReadonlyMap<string, NamedSku>
): EditorRow[] {
  return rows.map((row) => {
    const sku = skuByRowKey.get(row.key);

    return sku && isUnlinked(row) ? { ...row, sku } : row;
  });
}

export function createEditorSaver(input: EditorSaverInput): EditorSaver {
  const {
    masterId,
    api,
    loaded,
    getForm,
    updateForm,
    markGone,
    accessOf,
    getViewOnly,
  } = input;
  let saved = createSavedState(loaded);
  let lostOptions: SentOptions | null = null;
  let beforeRead: SavedState | null = null;
  let stop: Exclude<WriteBlock, ViewOnly> | null = null;
  let waiting = false;
  let differingPasses = 0;
  let isLeftOut = false;
  let hasDraft = loaded.version.status === 'draft';
  let isOwnerless =
    hasDraft && !loaded.version.draftOwnerId && !loaded.version.bulkSessionId;
  let isUnread = false;
  let hasMade = false;
  let draftLeft: DraftLeft | null = null;
  let contentChange: ContentChange | null = null;
  let needsDraft = false;
  let draftError: Error | null = null;
  let isDraftInDoubt = false;
  let unknownCreation: Creation | null = null;
  let isHeldSettled = false;
  let refused: OptionConflict[] = [];
  const writtenLinks = new Map<string, string>();
  let live = loaded.live;

  function noteRefusal(error: unknown): boolean {
    if (isTakenOverError(error)) {
      stop = 'takenOver';
    }

    return stop === 'takenOver';
  }

  function getBlock(viewOnly = getViewOnly()): WriteBlock | null {
    return stop ?? viewOnly;
  }

  function assertWritable(passes: readonly WriteBlock[] = []) {
    const block = getBlock();

    if (block && !passes.includes(block)) {
      throw new WriteBlocked(BLOCK_REASONS[block]);
    }
  }

  function refuseWhenBlocked(): NewSkuResult | null {
    const block = getBlock();

    return block && { status: 'refused', reason: BLOCK_REASONS[block] };
  }

  function stopWhenTakenOver(error: unknown): never {
    noteRefusal(error);

    throw error;
  }

  function assertAccess(step: SaveStep) {
    const access = accessOf(step);

    if (access !== 'allowed') {
      throw new AccessBlocked(access);
    }
  }

  async function skipWhenDenied(run: Promise<void>): Promise<void> {
    try {
      await run;
    } catch (error) {
      if (!(error instanceof AccessBlocked) || error.access !== 'denied') {
        throw error;
      }

      isLeftOut = true;
    }
  }

  function planAllowedVersion(form: EditorForm): UpdateMasterVersionDto | null {
    const dto = planVersion(form, saved);

    if (!dto || !reshapesOptions(dto)) {
      return dto;
    }

    const access = [accessOf('prices'), accessOf('matching')];

    if (!access.includes('denied')) {
      assertAccess('prices');
      assertAccess('matching');

      return dto;
    }

    isLeftOut = true;
    const rest = { ...dto };
    delete rest.optionDiff;

    return Object.keys(rest).length > 0 ? rest : null;
  }

  function withServerIds(form: EditorForm): EditorForm {
    const current = saved;
    updateForm((before) => assignIds(before, current));

    return assignIds(form, current);
  }

  function acceptOptions(
    version: MasterVersionDetailDto,
    answered: SentOptions | null
  ) {
    const candidates = answered ? [answered] : [null, lostOptions];
    const stored = candidates.find((sent) =>
      hasOnlyOptions(saved, sent?.form.groups ?? null, version)
    );
    lostOptions = null;

    if (stored === undefined) {
      stop = 'optionsChanged';

      throw new Error('the options were changed elsewhere');
    }

    saved = acceptVersion(saved, version, stored?.form.groups);
    stored?.dropGone();
  }

  function hasEdits(
    form: EditorForm,
    isIn: (step: SaveStep) => boolean = () => true
  ): boolean {
    return (
      (isIn('version') &&
        (planVersion(form, saved) !== null ||
          planStatuses(form, saved).length > 0)) ||
      (isIn('prices') && planPrices(form, saved) !== null) ||
      (isIn('matching') &&
        (planMatchings(form, saved, masterId).length > 0 ||
          listHeld({ form, saved }).length > 0))
    );
  }

  function countHeld(rows = getForm().rows): number {
    const form = assignIds({ ...getForm(), rows }, saved);

    return listHeld({ form, saved }).length;
  }

  function isReady(): boolean {
    return hasDraft && !isOwnerless && !isUnread;
  }

  async function readAgain(
    opened: LoadedVersion,
    id?: string
  ): Promise<LoadedVersion> {
    const [version, rules] = await Promise.all([
      api.readVersion(id),
      opened.rules && api.readRules(id),
    ]);
    const matchings =
      opened.matchings &&
      (await api.readMatchings(version.variants.map((variant) => variant.id)));

    return { version, rules, matchings };
  }

  async function isUntouched(parent: LoadedVersion): Promise<boolean> {
    if (!parent.rules || !parent.matchings) {
      return false;
    }

    const [made, before, after] = await Promise.all([
      readAgain(parent),
      api.readExtras(parent.version.id),
      api.readExtras(),
    ]);

    return (
      isUntouchedCopy(parent, made) && compareExtras(before, after).length === 0
    );
  }

  async function removeMade(parent: LoadedVersion): Promise<DraftLeft | null> {
    if (!(await isUntouched(parent).catch(() => false))) {
      return 'kept';
    }

    return api.removeDraft().then(
      () => null,
      () => 'unsure'
    );
  }

  async function checkOpened(isJustMade: boolean) {
    const { id, status } = loaded.version;
    const twin = loaded.live?.version.id === id ? null : (loaded.live ?? null);
    const [own, sold] = await Promise.all([
      readAgain(loaded, id),
      twin && readAgain({ ...twin, rules: null }, twin.version.id),
    ]);
    const now = sold ? { ...own, matchings: inheritMatchings(own, sold) } : own;
    const isOnSale = sold?.version.status === twin?.version.status;

    if (!isOnSale || !isSameContent(loaded, now)) {
      if (hasMade) {
        draftLeft = isJustMade ? await removeMade(own) : 'kept';
      }

      contentChange = own.version.status === status ? 'edited' : 'replaced';
      stop = 'contentChanged';

      throw new Error('the product was changed elsewhere');
    }

    isUnread = false;
  }

  async function makeDraft(): Promise<boolean> {
    if (draftError) {
      throw draftError;
    }

    const isFirstTry = !isDraftInDoubt;

    try {
      const isAdopted = isDraftInDoubt && (await api.adoptDraft());

      if (!isAdopted) {
        isDraftInDoubt = true;
        await api.createDraft();
      }
    } catch (error) {
      if (error instanceof WriteBlocked) {
        throw error;
      }

      draftError =
        error instanceof Error
          ? error
          : new Error('draft was not created', { cause: error });
      throw draftError;
    }

    hasDraft = true;
    hasMade = true;
    saved = submitVersion(saved);

    return isFirstTry;
  }

  async function prepareDraft(form: EditorForm): Promise<boolean> {
    let isJustMade = false;

    if (!hasDraft || isOwnerless) {
      if (accessOf('version') === 'denied' || !(needsDraft || hasEdits(form))) {
        return false;
      }

      assertAccess('version');

      if (hasDraft) {
        await api.claimDraft();
        isOwnerless = false;
      } else {
        isJustMade = await makeDraft();
      }

      isUnread = true;
    }

    if (isUnread) {
      await checkOpened(isJustMade);
    }

    return true;
  }

  async function readVersionAgain() {
    assertAccess('version');
    const version = await api.readVersion();
    const before = beforeRead ?? saved;
    acceptOptions(version, null);
    beforeRead = before;
    saved = submitVersion(saved);

    const rules = saved.rules && (await api.readRules());
    saved = restoreSaved(saved, version, rules);
    beforeRead = null;
    const after = saved;
    updateForm((current) => followPrices(current, before, after));
  }

  async function updateVersion(
    dto: UpdateMasterVersionDto,
    options: SentOptions | null
  ): Promise<MasterVersionDetailDto> {
    saved = submitVersion(saved);

    try {
      return await api.updateVersion(dto);
    } catch (error) {
      if (options && !isDefiniteRefusal(error)) {
        lostOptions = options;
      }

      if (parseServerError(error).code === 'OPTION_NAME_TAKEN') {
        stop = 'optionsChanged';
      }

      throw error;
    }
  }

  async function saveVersion(initial: EditorForm, dropGone: () => void) {
    let form = initial;
    const dto = planAllowedVersion(form);

    if (dto) {
      assertAccess('version');

      const basics = { ...dto };
      delete basics.optionDiff;

      const options = dto.optionDiff ? { form, dropGone } : null;
      acceptOptions(await updateVersion(dto, options), options);
      saved = { ...saved, basics: { ...saved.basics, ...basics } };
      form = withServerIds(form);
    }

    for (const updates of chunk(planStatuses(form, saved), STATUS_CHUNK)) {
      assertAccess('version');
      saved = submitVersion(saved);
      saved = acceptStatuses(saved, updates, await api.updateStatuses(updates));
      form = withServerIds(form);
    }
  }

  async function savePrices(form: EditorForm) {
    const rules = planPrices(form, saved);

    if (!rules) {
      return;
    }

    assertAccess('prices');
    saved = { ...saved, rulesInDoubt: true };
    const response = await api.replaceRules(rules);
    saved = { ...saved, rules: response, rulesInDoubt: false };
  }

  async function createSkus(requests: NewSkuRequest[]): Promise<NewSkuResult> {
    const blocked = refuseWhenBlocked();

    if (blocked) {
      return blocked;
    }

    if (accessOf('matching') !== 'allowed') {
      return { status: 'refused', reason: '재고를 연결할 권한이 없어요.' };
    }

    if (!isReady()) {
      return { status: 'unchecked', reason: NOT_READY };
    }

    try {
      const taken = await api.findTakenNames(
        requests.map(({ sku }) => sku.name)
      );

      if (taken.length > 0) {
        return { status: 'taken', taken };
      }
    } catch (error) {
      return { status: 'unchecked', reason: explainSkuError(error) };
    }

    const form = withServerIds(getForm());
    const rowByKey = new Map(form.rows.map((row) => [row.key, row]));
    const creation = requests.flatMap(({ rowKey, sku }): Creation => {
      const row = rowByKey.get(rowKey);

      return row?.variantId && isUnlinked(row)
        ? [
            {
              rowKey,
              variantId: row.variantId,
              newSku: { ...sku, id: crypto.randomUUID() },
            },
          ]
        : [];
    });

    if (creation.length !== requests.length) {
      return { status: 'changed' };
    }

    const skuByRowKey = new Map(
      creation.map(({ rowKey, newSku }) => [rowKey, newSku])
    );

    if (countHeld(linkRows(form.rows, skuByRowKey)) > HELD_LIMIT) {
      return { status: 'refused', reason: HELD_LIMIT_REASON };
    }

    return sendCreation(creation);
  }

  async function recheckSkus(): Promise<NewSkuResult | null> {
    return (
      unknownCreation && (refuseWhenBlocked() ?? sendCreation(unknownCreation))
    );
  }

  function linkCreated(skuByRowKey: ReadonlyMap<string, NamedSku>) {
    updateForm((form) => ({
      ...form,
      rows: linkRows(form.rows, skuByRowKey),
    }));
  }

  async function sendCreation(creation: Creation): Promise<NewSkuResult> {
    const wasUnknown = unknownCreation !== null;

    try {
      const { createdStocks = [] } = await api.saveMatchings(
        [],
        creation.map(({ variantId, newSku }) => ({ variantId, newSku }))
      );
      const stockById = new Map(
        createdStocks.map((stock) => [stock.skuId, stock])
      );
      const skuByRowKey = new Map(
        creation.flatMap(({ rowKey, newSku }) => {
          const stock = stockById.get(newSku.id);

          return stock
            ? [
                [
                  rowKey,
                  {
                    id: stock.skuId,
                    name: stock.skuName,
                    code: stock.skuCode,
                  },
                ] as const,
              ]
            : [];
        })
      );
      const missing = creation.filter(({ rowKey }) => !skuByRowKey.has(rowKey));

      unknownCreation = null;
      linkCreated(skuByRowKey);

      return missing.length > 0
        ? {
            status: 'partial',
            count: skuByRowKey.size,
            missing: missing.map(({ newSku }) => newSku.name),
          }
        : { status: 'created', count: skuByRowKey.size };
    } catch (error) {
      if (error instanceof WriteBlocked) {
        return { status: 'refused', reason: error.message };
      }

      const { code, message } = parseServerError(error);
      const isRefused = wasUnknown
        ? code !== null && CREATION_REFUSALS.includes(code)
        : isDefiniteRefusal(error);

      if (!isRefused) {
        unknownCreation = creation;

        return { status: 'unknown' };
      }

      unknownCreation = null;

      const taken = readTakenNames(error);

      return taken.length > 0
        ? { status: 'taken', taken }
        : { status: 'refused', reason: message };
    }
  }

  async function sendMatchings(items: BulkUpsertMatchingItemDto[]) {
    const retriedIds = new Set(saved.unansweredMatchings.keys());

    assertAccess('matching');
    saved = submitMatchings(saved, items);

    try {
      const response = await api.saveMatchings(items);
      saved = acceptMatchings(saved, response.data);

      for (const { variantId } of items) {
        const links = saved.matchings?.get(variantId)?.links ?? [];
        writtenLinks.set(variantId, toLinksKey(links));
      }
    } catch (error) {
      if (isDefiniteRefusal(error)) {
        saved = refuseMatchings(saved, items, retriedIds);
      }

      const sentIds = new Set(items.map(({ variantId }) => variantId));
      const asked = readChangedVariants(error).filter((id) => sentIds.has(id));

      if (asked.length === 0) {
        if (parseServerError(error).code === 'VARIANT_ALREADY_LIVE') {
          stop = 'appliedElsewhere';
        }

        throw error;
      }

      const stored = await api.readMatchings(asked);
      saved = noteStored({ form: assignIds(getForm(), saved), saved }, stored);

      throw new PassEnded();
    }
  }

  async function saveMatchings(form: EditorForm): Promise<void> {
    saved = noteStored({ form, saved }, [...saved.conflicts.values()]);
    const items = planMatchings(form, saved, masterId);

    for (const part of chunk(items, MATCHING_CHUNK)) {
      await sendMatchings(part);
    }

    if (planMatchings(form, saved, masterId).length === 0) {
      differingPasses = 0;

      return;
    }

    differingPasses += 1;

    if (differingPasses === MATCHING_PASSES) {
      differingPasses = 0;

      throw new Error('saved matchings differ from the form');
    }

    throw new PassEnded();
  }

  function settle(
    conflicts: OptionConflict[],
    choices: ReadonlyMap<string, HeldChoice>
  ) {
    const before = saved;
    const chosen = conflicts.flatMap(({ item, twin }) => {
      const choice = choices.get(item.variantId);

      return choice ? [{ item, twin, choice }] : [];
    });
    const decide = (form: EditorForm) =>
      chosen.reduce<HeldStock>(
        (held, { item, choice }) => settleOption(held, item, choice),
        { form: assignIds(form, before), saved: before }
      );
    const twins = new Map(chosen.map(({ twin }) => [twin?.variantId, twin]));

    saved = decide(getForm()).saved;
    updateForm((form) => decide(form).form);
    live = live && {
      ...live,
      matchings:
        live.matchings?.map((item) => twins.get(item.variantId) ?? item) ??
        null,
    };
  }

  async function readOptions(ids: string[]) {
    const items = new Map<string, VariantMatchingBatchItemDto>();

    for (const part of chunk([...new Set(ids)], STATUS_CHUNK)) {
      for (const item of await api.readMatchings(part)) {
        items.set(item.variantId, item);
      }
    }

    const { same, ...plan } = planHeld(
      { form: assignIds(getForm(), saved), saved },
      items
    );
    saved = acceptMatchings(saved, same);
    refused = plan.refused;

    return { items, plan };
  }

  async function readStock(): Promise<StoredStock> {
    const { items, plan } = await readOptions([
      ...saved.variants.map(({ id }) => id),
      ...saved.liveIdByKey.values(),
    ]);

    return {
      items,
      heldIds: new Set([
        ...plan.changes.map(({ variantId }) => variantId),
        ...plan.refused.map(({ item }) => item.variantId),
      ]),
    };
  }

  async function planHeldStock(): Promise<HeldStockPlan> {
    const held = listHeld({ form: assignIds(getForm(), saved), saved });

    if (held.length > 0) {
      assertAccess('matching');
    }

    const { plan } = await readOptions(
      held.flatMap(({ variantId, liveId }) => [variantId, liveId])
    );

    return plan;
  }

  return {
    save: async () => {
      if (isHeldSettled) {
        return false;
      }

      assertWritable();
      waiting = false;
      isLeftOut = false;

      try {
        if (!(await prepareDraft(withServerIds(getForm())))) {
          isLeftOut = hasEdits(withServerIds(getForm()));

          return false;
        }

        if (saved.versionInDoubt) {
          await skipWhenDenied(readVersionAgain());
        }

        if (saved.versionInDoubt) {
          return false;
        }

        const form = withServerIds(getForm());
        await skipWhenDenied(saveVersion(form, markGone()));
        await skipWhenDenied(savePrices(assignIds(form, saved)));
        await skipWhenDenied(saveMatchings(assignIds(form, saved)));
      } catch (error) {
        if (error instanceof PassEnded) {
          return true;
        }

        if (!(error instanceof AccessBlocked)) {
          stopWhenTakenOver(error);
        }

        waiting = true;
      }

      return false;
    },

    getHeld: () => {
      const form = assignIds(getForm(), saved);
      const isDenied =
        (isLeftOut && hasEdits(form)) ||
        hasEdits(form, (step) => accessOf(step) === 'denied');

      return [
        ...(isDenied ? (['denied'] as const) : []),
        ...findHeld(form, saved),
        ...(waiting ? (['permission'] as const) : []),
      ];
    },

    createSkus,
    recheckSkus,
    getUnknownRows: () => new Set(unknownCreation?.map(({ rowKey }) => rowKey)),

    isReady,
    getContentChange: () => contentChange,
    getDraftLeft: () => draftLeft,

    requireDraft: () => {
      needsDraft = true;
      draftError = null;
    },

    allowDraft: () => {
      draftError = null;
    },

    getDraftError: () => draftError,
    getBlock,
    assertWritable,

    getLive: () => live,
    getRules: () => saved.rules,

    getLinkConflicts: () =>
      listConflicts({ form: assignIds(getForm(), saved), saved }),

    chooseLinks: (variantId, choice) =>
      settle(
        listConflicts({ form: assignIds(getForm(), saved), saved }),
        new Map([[variantId, choice]])
      ),

    hasHeldStock: () => !isHeldSettled && countHeld() > 0,

    arePicksLinked: (skuIdByRowKey) => {
      const { rows } = assignIds(getForm(), saved);
      const rowByKey = new Map(rows.map((row) => [row.key, row]));

      return [...skuIdByRowKey].every(([key, skuId]) => {
        const row = rowByKey.get(key);

        return (
          row?.sku?.id === skuId &&
          writtenLinks.get(row.variantId ?? '') === toLinksKey(toLinks(row))
        );
      });
    },

    countHeld,

    readStock,
    planHeldStock,
    chooseHeldStock: (choices) => settle(refused, choices),

    noteRefusal,

    settleHeldStock: () => {
      isHeldSettled = true;
    },
  };
}
