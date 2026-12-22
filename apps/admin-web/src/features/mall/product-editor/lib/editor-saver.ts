import type {
  BulkUpdateProductVariantDto,
  BulkUpdateProductVariantResultDto,
  MasterVersionDetailDto,
  UpdateMasterVersionDto,
} from '@/lib/services/products/products-detail.types';
import type {
  BulkUpsertMatchingItemDto,
  VariantMatchingBatchItemDto,
  VariantMatchingBatchResponseDto,
} from '@/lib/types/dto/matching';
import type {
  PricingRulesResponseDto,
  ReplacePricingRulesDto,
} from '@/lib/types/dto/products';
import { parseServerError } from '@/lib/api/server-error';
import {
  fillLinks,
  readLinks,
  type FoundLinks,
  type StockLinks,
} from '../model/stock-links';
import {
  acceptMatchings,
  acceptReadMatchings,
  acceptStatuses,
  acceptVersion,
  assignIds,
  createSavedState,
  findHeld,
  findUnreadSkus,
  forgetReplaced,
  planMatchings,
  planNewSkus,
  planPrices,
  planStatuses,
  planVersion,
  restoreSaved,
  submitMatchings,
  submitSkuCreation,
  submitVersion,
  trackVariants,
  type EditorForm,
  type HeldInput,
  type LoadedEditor,
  type NewSkuRequest,
  type SaveStep,
  type StepAccess,
} from './save-plan';

const MATCHING_CHUNK = 100;
const STATUS_CHUNK = 500;
const MATCHING_PASSES = 2;

export type EditorSaveApi = {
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
};

export type NewSkuResult =
  | { status: 'created'; count: number }
  | { status: 'conflict' | 'changed' | 'notCreated' | 'unread' }
  | { status: 'refused'; reason: string };

export type EditorSaverInput = {
  masterId: string;
  api: EditorSaveApi;
  loaded: LoadedEditor;
  getForm: () => EditorForm;
  updateForm: (update: (form: EditorForm) => EditorForm) => void;
  markGone: () => () => void;
  linkRows: (found: FoundLinks) => void;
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
};

function readRefusal(error: unknown): string | null {
  const { status, conflict, message } = parseServerError(error);
  const rejected =
    status !== null &&
    status >= 400 &&
    status < 500 &&
    status !== 408 &&
    !conflict;

  return rejected ? message : null;
}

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
    linkRows,
    accessOf,
  } = input;
  let saved = createSavedState(loaded);
  let sentOptions: { form: EditorForm; dropGone: () => void } | null = null;
  let waiting = false;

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

  function linkFound(items: VariantMatchingBatchItemDto[]): FoundLinks {
    const found = new Map(
      items.flatMap((item): [string, StockLinks][] => {
        const links = readLinks(item);

        return links ? [[item.variantId, links]] : [];
      })
    );
    linkRows(found);

    return found;
  }

  async function readCreatedSkus(variantIds: string[]): Promise<FoundLinks> {
    const items = await api.readMatchings(variantIds);
    saved = acceptReadMatchings(saved, items);

    return linkFound(items);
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
  ): Promise<FoundLinks> {
    const guarded = items.filter((item) => item.expectUnlinked);

    if (guarded.length === 0 || !parseServerError(error).conflict) {
      throw error;
    }

    const found = await readCreatedSkus(guarded.map((item) => item.variantId));

    if (found.size === 0) {
      throw error;
    }

    return found;
  }

  async function createSkus(requests: NewSkuRequest[]): Promise<NewSkuResult> {
    if (accessOf('matching') !== 'allowed') {
      return { status: 'refused', reason: '재고를 연결할 권한이 없어요.' };
    }

    const form = withServerIds(getForm());
    const items = planNewSkus(form, saved, masterId, requests);

    if (!items) {
      return { status: 'changed' };
    }

    const variantIds = items.map((item) => item.variantId);
    const before = saved.skuCreations;
    saved = submitSkuCreation(saved, variantIds);

    try {
      const { data } = await api.saveMatchings(items);
      saved = acceptMatchings(saved, data);
      linkFound(data);

      return { status: 'created', count: items.length };
    } catch (error) {
      const reason = readRefusal(error);

      if (reason !== null) {
        saved = { ...saved, skuCreations: before };

        return { status: 'refused', reason };
      }

      try {
        const found = await readCreatedSkus(variantIds);

        if (parseServerError(error).conflict && found.size > 0) {
          return { status: 'conflict' };
        }

        return variantIds.every((id) => found.has(id))
          ? { status: 'created', count: items.length }
          : { status: 'notCreated' };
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
          const found = await findLateLinks(part, error);

          return saveMatchings({ ...form, rows: fillLinks(form.rows, found) });
        }
      }
    }

    if (planMatchings(form, saved, masterId).length > 0) {
      throw new Error('saved matchings differ from the form');
    }
  }

  return {
    save: async () => {
      await settleUnreadSkus();

      const form = withServerIds(getForm());
      const dropGone = markGone();
      waiting = false;

      try {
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
  };
}
