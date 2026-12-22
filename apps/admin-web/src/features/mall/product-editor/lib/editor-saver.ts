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
  findHeld,
  planMatchings,
  planPrices,
  planStatuses,
  planVersion,
  restoreSaved,
  submitMatchings,
  submitVersion,
  type EditorForm,
  type HeldInput,
  type LoadedEditor,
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
};

export type EditorSaverInput = {
  masterId: string;
  api: EditorSaveApi;
  loaded: LoadedEditor;
  getForm: () => EditorForm;
  updateForm: (update: (form: EditorForm) => EditorForm) => void;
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
};

export function createEditorSaver(input: EditorSaverInput): EditorSaver {
  const { masterId, api, loaded, getForm, updateForm, accessOf } = input;
  let saved = createSavedState(loaded);

  function withServerIds(form: EditorForm): EditorForm {
    const current = saved;
    updateForm((latest) => assignIds(latest, current));

    return assignIds(form, current);
  }

  async function saveVersion(initial: EditorForm): Promise<EditorForm> {
    let form = initial;

    if (saved.versionInDoubt) {
      const [version, rules] = await Promise.all([
        api.readVersion(),
        saved.rules && api.readRules(),
      ]);

      saved = restoreSaved(saved, version, rules);
      form = withServerIds(form);
    }

    const dto = planVersion(form, saved);

    if (dto) {
      const basics = { ...dto };
      delete basics.optionDiff;

      saved = submitVersion(saved, form.groups);
      saved = acceptVersion(saved, await api.updateVersion(dto));
      saved = { ...saved, basics: { ...saved.basics, ...basics } };
      form = withServerIds(form);
    }

    for (const updates of chunk(planStatuses(form, saved), STATUS_CHUNK)) {
      saved = submitVersion(saved, form.groups);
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
        saved = submitMatchings(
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
      let form = withServerIds(getForm());

      if (accessOf('version') === 'unknown') {
        return;
      }

      if (accessOf('version') === 'allowed') {
        form = await saveVersion(form);
      }

      if (accessOf('prices') === 'unknown') {
        return;
      }

      if (accessOf('prices') === 'allowed') {
        await savePrices(form);
      }

      if (accessOf('matching') === 'allowed') {
        await saveMatchings(form);
      }
    },

    getHeld: () => findHeld(assignIds(getForm(), saved), saved, accessOf),
  };
}
