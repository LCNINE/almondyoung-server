import type {
  BulkUpdateProductVariantDto,
  BulkUpdateProductVariantResultDto,
  MasterVersionDetailDto,
  UpdateMasterVersionDto,
} from '@/lib/services/products/products-detail.types';
import type {
  BulkUpsertMatchingItemDto,
  VariantMatchingBatchResponseDto,
} from '@/lib/types/dto/matching';
import type {
  PricingRulesResponseDto,
  ReplacePricingRulesDto,
} from '@/lib/types/dto/products';
import {
  acceptMatchings,
  acceptStatuses,
  acceptVersion,
  assignIds,
  createSavedState,
  doubtMatchings,
  doubtVersion,
  findHeld,
  planMatchings,
  planPrices,
  planStatuses,
  planVersion,
  type EditorForm,
  type LoadedEditor,
  type SaveStep,
} from './save-plan';

const MATCHING_CHUNK = 100;
const STATUS_CHUNK = 500;
const MATCHING_PASSES = 2;

export type EditorSaveApi = {
  readVersion(): Promise<MasterVersionDetailDto>;
  updateVersion(dto: UpdateMasterVersionDto): Promise<MasterVersionDetailDto>;
  updateStatuses(
    updates: BulkUpdateProductVariantDto['updates']
  ): Promise<BulkUpdateProductVariantResultDto>;
  replaceRules(dto: ReplacePricingRulesDto): Promise<PricingRulesResponseDto>;
  saveMatchings(
    items: BulkUpsertMatchingItemDto[]
  ): Promise<VariantMatchingBatchResponseDto>;
};

export type EditorSaverInput = {
  masterId: string;
  api: EditorSaveApi;
  loaded: LoadedEditor;
  getForm: () => EditorForm;
  updateForm: (update: (form: EditorForm) => EditorForm) => void;
  canSend: (step: SaveStep) => boolean;
};

function chunk<T>(items: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size)
  );
}

type EditorSaver = {
  save: () => Promise<void>;
  hasHeld: () => boolean;
};

export function createEditorSaver(input: EditorSaverInput): EditorSaver {
  const { masterId, api, loaded, getForm, updateForm, canSend } = input;
  let saved = createSavedState(loaded);
  let held = false;

  function withServerIds(form: EditorForm): EditorForm {
    const current = saved;
    updateForm((latest) => assignIds(latest, current));

    return assignIds(form, current);
  }

  async function saveVersion(initial: EditorForm): Promise<EditorForm> {
    let form = initial;

    if (saved.versionInDoubt) {
      saved = acceptVersion(saved, await api.readVersion(), form);
      form = withServerIds(form);
    }

    const dto = planVersion(form, saved);

    if (dto) {
      const basics = { ...dto };
      delete basics.optionDiff;

      saved = doubtVersion(saved, basics);
      saved = acceptVersion(saved, await api.updateVersion(dto), form, basics);
      form = withServerIds(form);
    }

    for (const updates of chunk(planStatuses(form, saved), STATUS_CHUNK)) {
      saved = doubtVersion(saved);
      saved = acceptStatuses(saved, updates, await api.updateStatuses(updates));
      form = withServerIds(form);
    }

    return form;
  }

  async function savePrices(form: EditorForm) {
    const rules = planPrices(form, saved);

    if (!rules) {
      return;
    }

    saved = { ...saved, rulesInDoubt: true };
    const response = await api.replaceRules(rules);
    saved = { ...saved, rules: response, rulesInDoubt: false };
  }

  async function saveMatchings(form: EditorForm) {
    for (let pass = 0; pass < MATCHING_PASSES; pass += 1) {
      const items = planMatchings(form, saved, masterId);

      for (const part of chunk(items, MATCHING_CHUNK)) {
        saved = doubtMatchings(
          saved,
          part.map((item) => item.variantId)
        );
        const response = await api.saveMatchings(part);
        saved = acceptMatchings(saved, response.data);
      }
    }

    if (planMatchings(form, saved, masterId).length > 0) {
      throw new Error('saved matchings differ from the form');
    }
  }

  return {
    save: async () => {
      let form = assignIds(getForm(), saved);

      if (canSend('version')) {
        form = await saveVersion(form);
      }

      if (canSend('prices')) {
        await savePrices(form);
      }

      if (canSend('matching')) {
        await saveMatchings(form);
      }

      held = findHeld(form, saved).length > 0;
    },

    hasHeld: () => held,
  };
}
