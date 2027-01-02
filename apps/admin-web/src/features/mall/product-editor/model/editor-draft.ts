import type { DescriptionLayout } from '@/lib/services/products/products-detail.types';
import {
  toBasicInformationFormValues,
  toBasicInformationUpdateDto,
  type BasicInformationFormValues,
} from '../../products-detail/components/general/basic-information-model';
import { toProductImageUpdateDto } from '../../products-detail/components/images/product-images-model';
import {
  toProductOptionsFormValues,
  type ProductOptionGroupFormRow,
} from '../../products-detail/components/options/product-options-model';
import {
  assignIds,
  createSavedState,
  readPhotos,
  readStored,
  toVersionDetail,
  type EditorForm,
  type LoadedEditor,
} from '../lib/save-plan';
import type { EditorRow } from './editor-row';
import { carryRows, type RowState } from './option-values';
import { readTablePrices } from './price-rules';

export type EditorDraft = {
  info: BasicInformationFormValues;
  photos: string[];
  description: string | null;
  descriptionHtml: string | null;
  descriptionLayout: DescriptionLayout;
  groups: ProductOptionGroupFormRow[];
  rows: EditorRow[];
  gone: RowState['gone'];
};

function toRows(
  loaded: LoadedEditor,
  groups: ProductOptionGroupFormRow[]
): EditorRow[] {
  const { version, rules, matchings } = loaded;
  const variantIds = version.variants.map((variant) => variant.id);
  const table = rules && readTablePrices(rules, variantIds);
  const prices = table?.editable ? table.prices : null;
  const inactiveIds = new Set(
    version.variants
      .filter((variant) => variant.status === 'inactive')
      .map((variant) => variant.id)
  );
  const matchingById = new Map(
    matchings?.map((item) => [item.variantId, item])
  );
  const { rows } = assignIds(
    { basics: {}, groups, rows: carryRows([], groups) },
    createSavedState(loaded)
  );

  return rows.flatMap((row): EditorRow[] => {
    if (!row.variantId) {
      return [];
    }

    const matching = matchingById.get(row.variantId);

    return [
      {
        ...row,
        ...prices?.get(row.variantId),
        ...(matching && readStored(matching)),
        active: !inactiveIds.has(row.variantId),
      },
    ];
  });
}

export function toEditorDraft(loaded: LoadedEditor): EditorDraft {
  const { version } = loaded;
  const { groups } = toProductOptionsFormValues(version);

  return {
    info: toBasicInformationFormValues(toVersionDetail(version)),
    photos: readPhotos(version),
    description: version.description,
    descriptionHtml: version.descriptionHtml,
    descriptionLayout: version.descriptionLayout ?? null,
    groups,
    rows: toRows(loaded, groups),
    gone: new Map(),
  };
}

export function toEditorForm(draft: EditorDraft): EditorForm {
  const [representativeFileId = null, ...additionalImageFileIds] = draft.photos;

  return {
    basics: {
      ...toBasicInformationUpdateDto(draft.info),
      ...toProductImageUpdateDto({
        representativeFileId,
        additionalImageFileIds,
      }),
      description: draft.description,
      descriptionHtml: draft.descriptionHtml,
      descriptionLayout: draft.descriptionLayout,
    },
    groups: draft.groups,
    rows: draft.rows,
  };
}
