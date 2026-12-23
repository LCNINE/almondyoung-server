import type {
  BulkUpdateProductVariantDto,
  BulkUpdateProductVariantResultDto,
  MasterVersionDetailDto,
  UpdateMasterVersionDto,
} from '@/lib/services/products/products-detail.types';
import type {
  BulkUpsertMatchingItemDto,
  CreateSkuInputDto,
  UpdateVariantStockPolicyDto,
  VariantMatchingBatchItemDto,
  VariantMatchingBatchResponseDto,
} from '@/lib/types/dto/matching';
import type {
  PricingRulesResponseDto,
  ReplacePricingRulesDto,
} from '@/lib/types/dto/products';
import { parseServerError } from '@/lib/api/server-error';
import { isSameName, pickSku, type NamedSku } from '../model/match-sku';
import { readTakenNames, type TakenName } from '../model/new-sku';
import { isUnlinked, recoverRows, type Recoveries } from '../model/stock-links';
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
  findUnreadSkus,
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
  submitSkuCreation,
  submitVersion,
  trackVariants,
  type EditorForm,
  type HeldInput,
  type HeldPlan,
  type HeldStock,
  type LoadedEditor,
  type NewSkuRequest,
  type RefusedEdits,
  type SaveStep,
  type StepAccess,
} from './save-plan';

const MATCHING_CHUNK = 100;
const STATUS_CHUNK = 500;
const MATCHING_PASSES = 2;
const POLICY_WRITES = 5;

export type EditorSaveApi = {
  createDraft(): Promise<void>;
  adoptDraft(): Promise<boolean>;
  isActive(): Promise<boolean>;
  savePolicy(
    variantId: string,
    policy: UpdateVariantStockPolicyDto
  ): Promise<VariantMatchingBatchItemDto>;
  createSku(sku: CreateSkuInputDto): Promise<NamedSku>;
  readVersion(): Promise<MasterVersionDetailDto>;
  readRules(): Promise<PricingRulesResponseDto>;
  updateVersion(dto: UpdateMasterVersionDto): Promise<MasterVersionDetailDto>;
  updateStatuses(
    updates: BulkUpdateProductVariantDto['updates']
  ): Promise<BulkUpdateProductVariantResultDto>;
  replaceRules(dto: ReplacePricingRulesDto): Promise<PricingRulesResponseDto>;
  saveMatchings(
    items: BulkUpsertMatchingItemDto[]
  ): Promise<VariantMatchingBatchResponseDto>;
  readMatchings(variantIds: string[]): Promise<VariantMatchingBatchItemDto[]>;
  findTakenNames(names: string[]): Promise<TakenName[]>;
};

export type SkuFailure = { name: string; reason: string };

export type NewSkuResult =
  | { status: 'created'; count: number }
  | { status: 'partial'; count: number; failures: SkuFailure[] }
  | { status: 'conflict' | 'changed' | 'linked' | 'notCreated' | 'unread' }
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
  hasHeldStock: () => boolean;
  sendHeldStock: () => Promise<RefusedEdits[]>;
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

function hasLinks(recoveries: Recoveries): boolean {
  return [...recoveries.values()].some(({ links }) => links);
}

export class VersionSuperseded extends Error {
  constructor() {
    super('another version was applied');
  }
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
  let heldStock: HeldStock | null = null;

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

  function acceptFound(
    items: VariantMatchingBatchItemDto[],
    accept: typeof acceptMatchings
  ): Recoveries {
    const recoveries = readRecoveries(saved, items);
    saved = accept(saved, items);
    recover(recoveries);

    return recoveries;
  }

  async function readCreatedSkus(variantIds: string[]): Promise<Recoveries> {
    return acceptFound(
      await api.readMatchings(variantIds),
      acceptReadMatchings
    );
  }

  async function settleUnreadSkus() {
    const unread = findUnreadSkus(saved);

    if (unread.length > 0) {
      await readCreatedSkus(unread);
    }
  }

  async function findLateLinks(
    items: BulkUpsertMatchingItemDto[],
    error: unknown
  ): Promise<Recoveries> {
    const guarded = items.filter((item) => item.expectUnlinked);

    if (guarded.length === 0 || !parseServerError(error).conflict) {
      throw error;
    }

    const found = await readCreatedSkus(guarded.map((item) => item.variantId));

    if (!hasLinks(found)) {
      throw error;
    }

    return found;
  }

  async function createSkus(requests: NewSkuRequest[]): Promise<NewSkuResult> {
    if (isAppliedElsewhere) {
      return APPLIED_ELSEWHERE;
    }

    if (accessOf('matching') !== 'allowed') {
      return { status: 'refused', reason: '재고를 연결할 권한이 없어요.' };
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
    const liveRequests = requests.filter(({ rowKey }) => liveRows.has(rowKey));
    const items = planNewSkus(
      form,
      saved,
      masterId,
      requests.filter(({ rowKey }) => !liveRows.has(rowKey))
    );
    const isChanged = liveRequests.some(({ rowKey }) => {
      const row = liveRows.get(rowKey);

      return !row || !isUnlinked(row);
    });

    if (!items || isChanged) {
      return { status: 'changed' };
    }

    if (items.length > 0) {
      const result = await createLinkedSkus(items);

      if (result.status !== 'created') {
        return result;
      }
    }

    return createHeldSkus(liveRequests, items.length);
  }

  async function createHeldSkus(
    requests: NewSkuRequest[],
    linkedCount: number
  ): Promise<NewSkuResult> {
    const failures: SkuFailure[] = [];
    let isCutOff = false;

    for (const { rowKey, sku } of requests) {
      if (isCutOff) {
        failures.push({ name: sku.name, reason: '아직 만들지 않았어요.' });
        continue;
      }

      try {
        const created = pickSku(await api.createSku(sku));

        updateForm((form) => ({
          ...form,
          rows: form.rows.map((row) =>
            row.key === rowKey && isUnlinked(row)
              ? { ...row, sku: created }
              : row
          ),
        }));
      } catch (error) {
        const taken = readTakenNames(error);

        if (taken.length > 0 && requests.length === 1 && linkedCount === 0) {
          return { status: 'taken', taken };
        }

        const reason = readRefusal(error);
        isCutOff = reason === null;
        failures.push({
          name: sku.name,
          reason: reason ?? '만들어졌는지 확인하지 못했어요.',
        });
      }
    }

    const count = linkedCount + requests.length - failures.length;

    return failures.length > 0
      ? { status: 'partial', count, failures }
      : { status: 'created', count };
  }

  async function createLinkedSkus(
    items: BulkUpsertMatchingItemDto[]
  ): Promise<NewSkuResult> {
    const variantIds = items.map((item) => item.variantId);
    const before = saved.skuCreations;
    saved = submitSkuCreation(saved, variantIds);

    try {
      const { data } = await api.saveMatchings(items);
      acceptFound(data, acceptMatchings);

      return { status: 'created', count: items.length };
    } catch (error) {
      if (isLiveRefusal(error)) {
        isAppliedElsewhere = true;
        saved = { ...saved, skuCreations: before };

        return APPLIED_ELSEWHERE;
      }

      const reason = readRefusal(error);

      if (reason !== null) {
        saved = { ...saved, skuCreations: before };
        const taken = readTakenNames(error);

        if (taken.length > 0) {
          return { status: 'taken', taken };
        }

        return { status: 'refused', reason };
      }

      try {
        const found = await readCreatedSkus(variantIds);

        if (parseServerError(error).conflict && hasLinks(found)) {
          return { status: 'conflict' };
        }

        if (!hasLinks(found)) {
          return { status: 'notCreated' };
        }

        const isMine = items.every(({ variantId, links: [link] }) => {
          const name = found.get(variantId)?.links?.sku?.name;

          return name && isSameName(name, link.newSku?.name ?? '');
        });

        return isMine
          ? { status: 'created', count: items.length }
          : { status: 'linked' };
      } catch {
        return { status: 'unread' };
      }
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

          const found = await findLateLinks(part, error);

          return saveMatchings({
            ...form,
            rows: recoverRows(form.rows, found),
          });
        }
      }
    }

    if (planMatchings(form, saved, masterId).length > 0) {
      throw new Error('saved matchings differ from the form');
    }
  }

  async function assertStillActive(): Promise<void> {
    if (!(await api.isActive())) {
      throw new VersionSuperseded();
    }
  }

  async function savePolicies(
    plans: HeldPlan[]
  ): Promise<VariantMatchingBatchItemDto[]> {
    const waiting = plans.filter((plan) => plan.policy);
    const answers: VariantMatchingBatchItemDto[] = [];
    const failures: unknown[] = [];

    async function work(): Promise<void> {
      for (
        let plan = waiting.shift();
        plan?.policy && failures.length === 0;
        plan = waiting.shift()
      ) {
        try {
          answers.push(await api.savePolicy(plan.variantId, plan.policy));
        } catch (error) {
          failures.push(error);
        }
      }
    }

    if (waiting.length > 0) {
      await assertStillActive();
      await Promise.all(Array.from({ length: POLICY_WRITES }, work));
    }

    if (failures.length > 0) {
      throw failures[0];
    }

    return answers;
  }

  async function sendHeld(
    held: HeldStock,
    ids: string[],
    refused: Map<string, RefusedEdits>
  ): Promise<string[]> {
    assertAccess('matching');

    const plans = compareHeld(held, await api.readMatchings(ids), masterId);
    const items = plans.flatMap(({ item }) => item ?? []);
    const answers: VariantMatchingBatchItemDto[] = [];

    for (const plan of plans) {
      refused.delete(plan.variantId);

      if (plan.refused) {
        refused.set(plan.variantId, plan.refused);
      }
    }

    if (items.length > 0) {
      await assertStillActive();
      answers.push(...(await api.saveMatchings(items)).data);
    }

    answers.push(...(await savePolicies(plans)));

    return compareHeld(held, answers, masterId).flatMap((plan) =>
      plan.item || plan.policy ? [plan.variantId] : []
    );
  }

  async function sendHeldStock(): Promise<RefusedEdits[]> {
    heldStock ??= { form: assignIds(getForm(), saved), saved };

    const refused = new Map<string, RefusedEdits>();
    let ids = planHeldMatchings(heldStock.form, heldStock.saved, masterId).map(
      (item) => item.variantId
    );

    for (let pass = 0; pass < MATCHING_PASSES; pass += 1) {
      const left: string[] = [];

      for (const part of chunk(ids, MATCHING_CHUNK)) {
        left.push(...(await sendHeld(heldStock, part, refused)));
      }

      ids = left;
    }

    if (ids.length > 0) {
      throw new Error('saved matchings differ from the form');
    }

    saved = { ...saved, liveIds: new Set() };

    return [...refused.values()];
  }

  return {
    save: async () => {
      if (heldStock) {
        return;
      }

      if (isAppliedElsewhere) {
        throw new Error('the draft was applied elsewhere');
      }

      await settleUnreadSkus();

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
          throw error;
        }

        waiting = true;
      }
    },

    getHeld: () => {
      const held = findHeld(assignIds(getForm(), saved), saved);

      return waiting ? [...held, 'permission'] : held;
    },

    createSkus,
    hasUnreadSkus: () => findUnreadSkus(saved).length > 0,

    requireDraft: () => {
      needsDraft = true;
      draftError = null;
    },

    allowDraft: () => {
      draftError = null;
    },

    getDraftError: () => draftError,
    isAppliedElsewhere: () => isAppliedElsewhere,

    hasHeldStock: () =>
      planHeldMatchings(assignIds(getForm(), saved), saved, masterId).length >
      0,

    sendHeldStock,
  };
}
