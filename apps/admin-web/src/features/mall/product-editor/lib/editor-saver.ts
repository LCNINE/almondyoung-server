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
import type { NamedSku } from '../model/match-sku';
import { readTakenNames, type TakenName } from '../model/new-sku';
import { isUnlinked, type Recoveries } from '../model/stock-links';
import { explainSkuError } from './find-skus';
import {
  acceptMatchings,
  acceptReadMatchings,
  acceptStatuses,
  acceptVersion,
  assignIds,
  compareHeld,
  createSavedState,
  findHeld,
  forgetReplaced,
  planHeldMatchings,
  planMatchings,
  planNewSkus,
  planPrices,
  planStatuses,
  planVersion,
  readRecoveries,
  restoreSaved,
  submitMatchings,
  submitVersion,
  trackVariants,
  type EditorForm,
  type HeldChoice,
  type HeldInput,
  type HeldPlan,
  type HeldStock,
  type HeldStockPlan,
  type RefusedEdits,
  type LoadedEditor,
  type NewSkuRequest,
  type SaveStep,
  type StepAccess,
} from './save-plan';

const MATCHING_CHUNK = 100;
const STATUS_CHUNK = 500;
const MATCHING_PASSES = 2;

export type EditorSaveApi = {
  createDraft(): Promise<void>;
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

export type SkuFailure = { name: string; reason: string };

type HeldRequest = NewStockItemDto & { rowKey: string };

type Creation = { items: BulkUpsertMatchingItemDto[]; held: HeldRequest[] };

export type NewSkuResult =
  | { status: 'created'; count: number }
  | { status: 'partial'; count: number; failures: SkuFailure[] }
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
  recover: (recoveries: Recoveries) => void;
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
  hasUnreadSkus: () => boolean;
  requireDraft: () => void;
  allowDraft: () => void;
  getDraftError: () => unknown;
  isAppliedElsewhere: () => boolean;
  isTakenOver: () => boolean;
  hasHeldStock: () => boolean;
  planHeldStock: () => Promise<HeldStockPlan>;
  chooseHeldStock: (choices: ReadonlyMap<string, HeldChoice>) => void;
  noteRefusal: (error: unknown) => boolean;
  settleHeldStock: () => void;
};

export function readRefusal(error: unknown): string | null {
  const { status, code, conflict, message } = parseServerError(error);
  const rejected =
    status !== null &&
    status >= 400 &&
    status < 500 &&
    status !== 408 &&
    (!conflict || code?.startsWith('SKU_NAME_'));

  return rejected ? message : null;
}

function isLiveRefusal(error: unknown): boolean {
  return parseServerError(error).code === 'VARIANT_ALREADY_LIVE';
}

const APPLIED_ELSEWHERE: NewSkuResult = {
  status: 'refused',
  reason: '다른 곳에서 먼저 반영한 상품이에요.',
};

class AccessBlocked extends Error {
  constructor(readonly access: StepAccess) {
    super(`access is ${access}`);
  }
}

async function skipWhenDenied(run: Promise<void>): Promise<void> {
  try {
    await run;
  } catch (error) {
    if (!(error instanceof AccessBlocked) || error.access !== 'denied') {
      throw error;
    }
  }
}

export function createEditorSaver(input: EditorSaverInput): EditorSaver {
  const {
    masterId,
    api,
    loaded,
    getForm,
    updateForm,
    markGone,
    recover,
    accessOf,
  } = input;
  let saved = createSavedState(loaded);
  let sentOptions: { form: EditorForm; dropGone: () => void } | null = null;
  let waiting = false;
  let hasDraft = loaded.version.status === 'draft';
  let needsDraft = false;
  let draftError: Error | null = null;
  let isDraftInDoubt = false;
  let isAppliedElsewhere = false;
  let unknownCreation: Creation | null = null;
  let isHeldSettled = false;
  let conflicts: {
    refused: RefusedEdits[];
    items: VariantMatchingBatchItemDto[];
  } = { refused: [], items: [] };
  let isTakenOver = false;

  function stopWhenTakenOver(error: unknown): never {
    if (parseServerError(error).code === 'DRAFT_OWNED_BY_OTHER') {
      isTakenOver = true;
    }

    throw error;
  }

  function assertAccess(step: SaveStep) {
    const access = accessOf(step);

    if (access !== 'allowed') {
      throw new AccessBlocked(access);
    }
  }

  function withServerIds(form: EditorForm): EditorForm {
    const current = saved;

    function assign(before: EditorForm): EditorForm {
      const after = assignIds(before, current);
      saved = trackVariants(saved, before, after);

      return after;
    }

    updateForm(assign);

    return assign(form);
  }

  function settleOptions(isConfirmed: boolean) {
    const sent = sentOptions;
    sentOptions = null;

    if (!sent) {
      return;
    }

    const form = { ...assignIds(sent.form, saved), basics: {} };

    if (!isConfirmed && planVersion(form, saved)?.optionDiff) {
      return;
    }

    const keptKeys = new Set(sent.form.rows.map((row) => row.key));
    saved = forgetReplaced(saved, keptKeys);
    sent.dropGone();
  }

  function hasEdits(form: EditorForm): boolean {
    return (
      planVersion(form, saved) !== null ||
      planStatuses(form, saved).length > 0 ||
      planPrices(form, saved) !== null ||
      planMatchings(form, saved, masterId).length > 0 ||
      planHeldMatchings(form, saved, masterId).length > 0
    );
  }

  async function prepareDraft(form: EditorForm): Promise<boolean> {
    if (hasDraft) {
      return true;
    }

    if (accessOf('version') === 'denied' || !(needsDraft || hasEdits(form))) {
      return false;
    }

    assertAccess('version');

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
    saved = submitVersion(saved, null);

    return true;
  }

  async function saveVersion(initial: EditorForm, dropGone: () => void) {
    let form = initial;

    if (saved.versionInDoubt) {
      assertAccess('version');
      const [version, rules] = await Promise.all([
        api.readVersion(),
        saved.rules && api.readRules(),
      ]);

      saved = restoreSaved(saved, version, rules);
      settleOptions(false);
      form = withServerIds(form);
    }

    const dto = planVersion(form, saved);

    if (dto) {
      assertAccess('version');

      const basics = { ...dto };
      delete basics.optionDiff;

      sentOptions = dto.optionDiff ? { form, dropGone } : null;
      saved = submitVersion(saved, dto.optionDiff ? form.groups : null);
      saved = acceptVersion(saved, await api.updateVersion(dto));
      settleOptions(true);
      saved = { ...saved, basics: { ...saved.basics, ...basics } };
      form = withServerIds(form);
    }

    for (const updates of chunk(planStatuses(form, saved), STATUS_CHUNK)) {
      assertAccess('version');
      saved = submitVersion(saved, null);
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

  function acceptCreated(items: VariantMatchingBatchItemDto[]) {
    const recoveries = readRecoveries(saved, items);
    saved = acceptMatchings(saved, items);
    recover(recoveries);
  }

  async function createSkus(requests: NewSkuRequest[]): Promise<NewSkuResult> {
    if (isAppliedElsewhere) {
      return APPLIED_ELSEWHERE;
    }

    if (accessOf('matching') !== 'allowed') {
      return { status: 'refused', reason: '재고를 연결할 권한이 없어요.' };
    }

    if (unknownCreation) {
      return sendCreation(unknownCreation);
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
    const liveRows = new Map(
      form.rows
        .filter((row) => row.variantId && saved.liveIds.has(row.variantId))
        .map((row) => [row.key, row])
    );
    const identified = requests.map(({ rowKey, sku }) => ({
      rowKey,
      sku: { ...sku, id: crypto.randomUUID() },
    }));
    const liveRequests = identified.filter(({ rowKey }) =>
      liveRows.has(rowKey)
    );
    const items = planNewSkus(
      form,
      saved,
      masterId,
      identified.filter(({ rowKey }) => !liveRows.has(rowKey))
    );
    const held = liveRequests.flatMap(({ rowKey, sku }): HeldRequest[] => {
      const row = liveRows.get(rowKey);

      return row?.variantId && isUnlinked(row)
        ? [{ rowKey, variantId: row.variantId, newSku: sku }]
        : [];
    });

    if (!items || held.length !== liveRequests.length) {
      return { status: 'changed' };
    }

    return sendCreation({ items, held });
  }

  function holdCreated(
    held: HeldRequest[],
    skuByVariantId: ReadonlyMap<string, NamedSku>
  ) {
    const skuByRowKey = new Map(
      held.flatMap(({ rowKey, variantId }) => {
        const sku = skuByVariantId.get(variantId);

        return sku ? [[rowKey, sku] as const] : [];
      })
    );

    updateForm((form) => ({
      ...form,
      rows: form.rows.map((row) => {
        const sku = skuByRowKey.get(row.key);

        return sku && isUnlinked(row) ? { ...row, sku } : row;
      }),
    }));
  }

  async function sendCreation(creation: Creation): Promise<NewSkuResult> {
    const { items, held } = creation;
    const wasUnknown = unknownCreation !== null;

    try {
      const { data, createdStocks } = await api.saveMatchings(
        items,
        held.length > 0
          ? held.map(({ variantId, newSku }) => ({ variantId, newSku }))
          : undefined
      );
      unknownCreation = null;
      acceptCreated(data);

      if (held.length > 0 && !createdStocks) {
        return {
          status: 'partial',
          count: items.length,
          failures: held.map(({ newSku }) => ({
            name: newSku.name,
            reason: '아직 만들지 않았어요.',
          })),
        };
      }

      holdCreated(
        held,
        new Map(
          (createdStocks ?? []).map((stock) => [
            stock.variantId,
            { id: stock.skuId, name: stock.skuName, code: stock.skuCode },
          ])
        )
      );

      return { status: 'created', count: items.length + held.length };
    } catch (error) {
      const { status, code, message } = parseServerError(error);
      const isRefused =
        status !== null && status >= 400 && status < 500 && status !== 408;

      if (!isRefused || (wasUnknown && code === 'SKU_CREATION_BUSY')) {
        unknownCreation = creation;

        return { status: 'unknown' };
      }

      unknownCreation = null;

      if (isLiveRefusal(error)) {
        isAppliedElsewhere = true;

        return APPLIED_ELSEWHERE;
      }

      const taken = readTakenNames(error);

      return taken.length > 0
        ? { status: 'taken', taken }
        : { status: 'refused', reason: message };
    }
  }

  async function saveMatchings(form: EditorForm): Promise<void> {
    for (let pass = 0; pass < MATCHING_PASSES; pass += 1) {
      const items = planMatchings(form, saved, masterId);

      for (const part of chunk(items, MATCHING_CHUNK)) {
        assertAccess('matching');
        saved = submitMatchings(
          saved,
          part.map((item) => item.variantId)
        );

        try {
          const response = await api.saveMatchings(part);
          saved = acceptMatchings(saved, response.data);
        } catch (error) {
          if (isLiveRefusal(error)) {
            isAppliedElsewhere = true;
            throw error;
          }

          throw error;
        }
      }
    }

    if (planMatchings(form, saved, masterId).length > 0) {
      throw new Error('saved matchings differ from the form');
    }
  }

  async function readHeldPlans(): Promise<{
    plans: HeldPlan[];
    items: VariantMatchingBatchItemDto[];
  }> {
    const held: HeldStock = { form: assignIds(getForm(), saved), saved };
    const ids = planHeldMatchings(held.form, held.saved, masterId).map(
      (item) => item.variantId
    );
    const items: VariantMatchingBatchItemDto[] = [];

    for (const part of chunk(ids, STATUS_CHUNK)) {
      assertAccess('matching');
      items.push(...(await api.readMatchings(part)));
    }

    return { plans: compareHeld(held, items), items };
  }

  function chooseHeldStock(choices: ReadonlyMap<string, HeldChoice>) {
    const chosen = new Map(
      conflicts.refused.flatMap(({ row, current }) => {
        const choice = row.variantId && choices.get(row.variantId);

        return choice
          ? [[row.variantId, choice === 'mine' ? row : current] as const]
          : [];
      })
    );

    saved = acceptReadMatchings(
      saved,
      conflicts.items.filter((item) => chosen.has(item.variantId))
    );
    updateForm((form) => ({
      ...form,
      rows: form.rows.map((row) => {
        const value = chosen.get(row.variantId);

        return value
          ? {
              ...row,
              sku: value.sku,
              bundle: value.bundle,
              quantityPerSale: value.quantityPerSale,
              saleMode: value.saleMode,
              date: value.date,
              discontinuing: value.discontinuing,
            }
          : row;
      }),
    }));
  }

  async function planHeldStock(): Promise<HeldStockPlan> {
    const { plans, items } = await readHeldPlans();
    const refused = plans.flatMap((plan) => plan.refused ?? []);

    conflicts = { refused, items };

    return {
      changes: plans.flatMap(({ change }) => change ?? []),
      refused,
    };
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

      if (
        unknownCreation &&
        (await sendCreation(unknownCreation)).status === 'unknown'
      ) {
        throw new Error('new stock is not confirmed yet');
      }

      const form = withServerIds(getForm());
      const dropGone = markGone();
      waiting = false;

      try {
        if (!(await prepareDraft(form))) {
          return;
        }

        await skipWhenDenied(saveVersion(form, dropGone));

        if (saved.versionInDoubt) {
          return;
        }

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
      const held = findHeld(assignIds(getForm(), saved), saved);

      return waiting ? [...held, 'permission'] : held;
    },

    createSkus,
    hasUnreadSkus: () => unknownCreation !== null,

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

    hasHeldStock: () =>
      !isHeldSettled &&
      planHeldMatchings(assignIds(getForm(), saved), saved, masterId).length >
        0,

    planHeldStock,
    chooseHeldStock,

    noteRefusal: (error: unknown) => {
      if (parseServerError(error).code === 'DRAFT_OWNED_BY_OTHER') {
        isTakenOver = true;
      }

      return isTakenOver;
    },

    settleHeldStock: () => {
      isHeldSettled = true;
    },
  };
}
