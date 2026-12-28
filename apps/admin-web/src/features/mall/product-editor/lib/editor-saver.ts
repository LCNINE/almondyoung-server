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
import { readTakenNames, type TakenName } from '../model/new-sku';
import { isUnlinked } from '../model/stock-links';
import { readChangedVariants } from './apply-refusals';
import { explainSkuError } from './find-skus';
import { inheritMatchings } from './load-editor';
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
  followSaved,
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
  type StepAccess,
} from './save-plan';

const MATCHING_CHUNK = 100;
const STATUS_CHUNK = 500;
const MATCHING_PASSES = 3;

export type EditorSaveApi = {
  createDraft(): Promise<void>;
  claimDraft(): Promise<void>;
  adoptDraft(): Promise<boolean>;
  readVersion(): Promise<MasterVersionDetailDto>;
  readRules(): Promise<PricingRulesResponseDto>;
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
  followVersion: (version: MasterVersionDetailDto) => void;
  followDraft: (fresh: LoadedEditor) => void;
  accessOf: (step: SaveStep) => StepAccess;
};

function chunk<T>(items: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size)
  );
}

type EditorSaver = {
  save: () => Promise<void>;
  getHeld: () => HeldInput[];
  createSkus: (requests: NewSkuRequest[]) => Promise<NewSkuResult>;
  recheckSkus: () => Promise<NewSkuResult | null>;
  getUnknownRows: () => ReadonlySet<string>;
  requireDraft: () => void;
  allowDraft: () => void;
  getDraftError: () => unknown;
  isAppliedElsewhere: () => boolean;
  isTakenOver: () => boolean;
  isOptionsChanged: () => boolean;
  getLive: () => LoadedVersion | undefined;
  getRules: () => PricingRulesResponseDto | null;
  getLinkConflicts: () => OptionConflict[];
  chooseLinks: (variantId: string, choice: HeldChoice) => void;
  hasHeldStock: () => boolean;
  areSkusLinked: (skuIds: string[]) => boolean;
  countHeld: (rows?: EditorRow[]) => number;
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

const APPLIED_ELSEWHERE: NewSkuResult = {
  status: 'refused',
  reason: '다른 곳에서 먼저 반영한 상품이에요.',
};

export const OPTIONS_CHANGED =
  '다른 곳에서 옵션이 바뀌어서 저장을 멈췄어요. 상품을 다시 열어 주세요.';

class AccessBlocked extends Error {
  constructor(readonly access: StepAccess) {
    super(`access is ${access}`);
  }
}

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
    followVersion,
    followDraft,
    accessOf,
  } = input;
  let saved = createSavedState(loaded);
  let lostOptions: SentOptions[] = [];
  let isOptionsChanged = false;
  let waiting = false;
  let isLeftOut = false;
  let hasDraft = loaded.version.status === 'draft';
  let isOwnerless =
    hasDraft && !loaded.version.draftOwnerId && !loaded.version.bulkSessionId;
  let isUnread = false;
  let isNewDraft = false;
  let needsDraft = false;
  let draftError: Error | null = null;
  let isDraftInDoubt = false;
  let isAppliedElsewhere = false;
  let unknownCreation: Creation | null = null;
  let isHeldSettled = false;
  let refused: OptionConflict[] = [];
  let live = loaded.live;
  let isTakenOver = false;

  function noteRefusal(error: unknown): boolean {
    isTakenOver ||= isTakenOverError(error);

    return isTakenOver;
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
    const stored = (answered ? [answered] : [null, ...lostOptions]).find(
      (sent) => hasOnlyOptions(saved, sent?.form.groups ?? null, version)
    );

    if (stored === undefined) {
      isOptionsChanged = true;

      throw new Error('the options were changed elsewhere');
    }

    saved = acceptVersion(saved, version, stored?.form.groups);

    if (stored) {
      lostOptions = [];
      stored.dropGone();
    }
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

  async function readClaimed() {
    const [version, rules] = await Promise.all([
      api.readVersion(),
      saved.rules && api.readRules(),
    ]);
    const matchings =
      saved.matchings &&
      (await api.readMatchings(version.variants.map(({ id }) => id)));
    const own = { version, rules, matchings };
    const fresh = {
      ...own,
      matchings: live ? inheritMatchings(own, live) : matchings,
      live,
    };

    saved = followSaved({ form: assignIds(getForm(), saved), saved }, fresh);
    followDraft(fresh);
    isUnread = false;
  }

  async function prepareDraft(form: EditorForm): Promise<boolean> {
    if (isUnread) {
      await readClaimed();
    }

    if (hasDraft && !isOwnerless) {
      return true;
    }

    if (accessOf('version') === 'denied' || !(needsDraft || hasEdits(form))) {
      return hasDraft;
    }

    assertAccess('version');

    if (isOwnerless) {
      await api.claimDraft();
      isOwnerless = false;
      isUnread = true;
      await readClaimed();

      return true;
    }

    if (draftError) {
      throw draftError;
    }

    try {
      const isAdopted = isDraftInDoubt && (await api.adoptDraft());

      if (!isAdopted) {
        isDraftInDoubt = true;
        await api.createDraft();
      }
    } catch (error) {
      draftError =
        error instanceof Error
          ? error
          : new Error('draft was not created', { cause: error });
      throw draftError;
    }

    hasDraft = true;
    isNewDraft = true;
    saved = submitVersion(saved);

    return true;
  }

  async function readVersionAgain(form: EditorForm): Promise<EditorForm> {
    assertAccess('version');
    const [version, rules] = await Promise.all([
      api.readVersion(),
      saved.rules && api.readRules(),
    ]);

    const before = saved;
    acceptOptions(version, null);
    saved = restoreSaved(saved, version, rules);
    const after = saved;
    updateForm((current) => followPrices(current, before, after));

    if (!isNewDraft) {
      return withServerIds(form);
    }

    isNewDraft = false;
    live = live && {
      ...live,
      version: { ...live.version, name: version.name },
    };
    followVersion(version);

    return withServerIds({ ...form, basics: getForm().basics });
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
        lostOptions = [...lostOptions, options];
      }

      throw error;
    }
  }

  async function saveVersion(initial: EditorForm, dropGone: () => void) {
    let form = saved.versionInDoubt ? await readVersionAgain(initial) : initial;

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

  async function saveVersionWithoutRepeat(
    form: EditorForm,
    dropGone: () => void
  ) {
    try {
      await saveVersion(form, dropGone);
    } catch (error) {
      if (parseServerError(error).code !== 'OPTION_NAME_TAKEN') {
        throw error;
      }

      const wasLost = lostOptions.length > 0;
      const next = await readVersionAgain(assignIds(form, saved));

      if (!wasLost || lostOptions.length > 0) {
        throw error;
      }

      await saveVersion(next, dropGone);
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
    if (isAppliedElsewhere) {
      return APPLIED_ELSEWHERE;
    }

    if (isOptionsChanged) {
      return { status: 'refused', reason: OPTIONS_CHANGED };
    }

    if (accessOf('matching') !== 'allowed') {
      return { status: 'refused', reason: '재고를 연결할 권한이 없어요.' };
    }

    if (isOwnerless || isUnread) {
      needsDraft = true;

      try {
        await prepareDraft(getForm());
      } catch (error) {
        noteRefusal(error);

        return { status: 'unchecked', reason: explainSkuError(error) };
      }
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
    return unknownCreation && sendCreation(unknownCreation);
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

  async function sendMatchings(part: BulkUpsertMatchingItemDto[]) {
    let items = part;

    while (items.length > 0) {
      const retriedIds = new Set(saved.unansweredMatchings.keys());

      assertAccess('matching');
      saved = submitMatchings(saved, items);

      try {
        const response = await api.saveMatchings(items);
        saved = acceptMatchings(saved, response.data);

        return;
      } catch (error) {
        if (isDefiniteRefusal(error)) {
          saved = refuseMatchings(saved, items, retriedIds);
        }

        const asked = new Set(readChangedVariants(error));
        const rest = items.filter(({ variantId }) => !asked.has(variantId));

        if (rest.length === items.length) {
          isAppliedElsewhere =
            parseServerError(error).code === 'VARIANT_ALREADY_LIVE';

          throw error;
        }

        const stored = await api.readMatchings([...asked]);
        saved = noteStored(
          { form: assignIds(getForm(), saved), saved },
          stored
        );
        items = rest;
      }
    }
  }

  async function saveMatchings(form: EditorForm): Promise<void> {
    saved = noteStored({ form, saved }, [...saved.conflicts.values()]);

    for (let pass = 0; pass < MATCHING_PASSES; pass += 1) {
      const items = planMatchings(form, saved, masterId);

      for (const part of chunk(items, MATCHING_CHUNK)) {
        await sendMatchings(part);
      }
    }

    if (planMatchings(form, saved, masterId).length > 0) {
      throw new Error('saved matchings differ from the form');
    }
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

  async function planHeldStock(): Promise<HeldStockPlan> {
    const held: HeldStock = { form: assignIds(getForm(), saved), saved };
    const ids = new Set(
      listHeld(held).flatMap(({ variantId, liveId }) => [variantId, liveId])
    );
    const items = new Map<string, VariantMatchingBatchItemDto>();

    for (const part of chunk([...ids], STATUS_CHUNK)) {
      assertAccess('matching');

      for (const item of await api.readMatchings(part)) {
        items.set(item.variantId, item);
      }
    }

    const { same, ...plan } = planHeld(held, items);
    saved = acceptMatchings(saved, same);
    refused = plan.refused;

    return plan;
  }

  return {
    save: async () => {
      if (isHeldSettled) {
        return;
      }

      if (isAppliedElsewhere) {
        throw new Error('the draft was applied elsewhere');
      }

      if (isTakenOver) {
        throw new Error('another person writes this draft now');
      }

      if (isOptionsChanged) {
        throw new Error('the options were changed elsewhere');
      }

      let form = withServerIds(getForm());
      const dropGone = markGone();
      const wasClaimed = !isOwnerless && !isUnread;
      waiting = false;
      isLeftOut = false;

      try {
        if (!(await prepareDraft(form))) {
          isLeftOut = hasEdits(form);

          return;
        }

        if (!wasClaimed) {
          form = withServerIds(getForm());
        }

        const before = saved;
        await skipWhenDenied(saveVersionWithoutRepeat(form, dropGone));

        if (saved.versionInDoubt) {
          return;
        }

        form = followPrices(form, before, saved);
        await skipWhenDenied(savePrices(assignIds(form, saved)));
        await skipWhenDenied(saveMatchings(assignIds(form, saved)));
      } catch (error) {
        if (!(error instanceof AccessBlocked)) {
          stopWhenTakenOver(error);
        }

        waiting = true;
      }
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

    requireDraft: () => {
      needsDraft = true;
      draftError = null;
    },

    allowDraft: () => {
      draftError = null;
    },

    getDraftError: () => draftError,
    isAppliedElsewhere: () => isAppliedElsewhere,
    isTakenOver: () => isTakenOver,
    isOptionsChanged: () => isOptionsChanged,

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

    areSkusLinked: (skuIds) => {
      const linked = new Set(
        saved.variants.flatMap(
          ({ id }) =>
            saved.matchings?.get(id)?.links.map(({ skuId }) => skuId) ?? []
        )
      );

      return skuIds.every((id) => linked.has(id));
    },

    countHeld,

    planHeldStock,
    chooseHeldStock: (choices) => settle(refused, choices),

    noteRefusal,

    settleHeldStock: () => {
      isHeldSettled = true;
    },
  };
}
