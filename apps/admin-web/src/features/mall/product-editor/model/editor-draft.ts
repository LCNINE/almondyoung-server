import type { VariantMatchingBatchItemDto } from '@/lib/types/dto/matching';
import {
  toBasicInformationFormValues,
  toBasicInformationUpdateDto,
  type BasicInformationFormValues,
} from '../../products-detail/components/general/basic-information-model';
import {
  toProductImageFormValues,
  toProductImageUpdateDto,
} from '../../products-detail/components/images/product-images-model';
import {
  toProductOptionsFormValues,
  type ProductOptionGroupFormRow,
} from '../../products-detail/components/options/product-options-model';
import {
  assignIds,
  createSavedState,
  toVersionDetail,
  type EditorForm,
  type LoadedEditor,
} from '../lib/save-plan';
import type { EditorRow } from './editor-row';
import { carryRows } from './option-values';
import { readTablePrices } from './price-rules';
import { readSaleDate, readSaleMode } from './sale-mode';

export type EditorDraft = {
  info: BasicInformationFormValues;
  photos: string[];
  description: string | null;
  descriptionHtml: string | null;
  groups: ProductOptionGroupFormRow[];
  rows: EditorRow[];
};

function readMatching({
  matching,
  stockPolicy,
}: VariantMatchingBatchItemDto): Partial<EditorRow> {
  const links = matching?.links ?? [];
  const [first] = links;
  const policy = {
    saleMode: readSaleMode(stockPolicy),
    date: readSaleDate(stockPolicy),
    discontinuing: stockPolicy.discontinuing ?? false,
  };

  if (links.length > 1) {
    return {
      ...policy,
      bundle: links.map((link) => ({
        skuId: link.skuId,
        name: link.skuName ?? '',
        quantity: link.quantity,
      })),
    };
  }

  if (!first) {
    return policy;
  }

  return {
    ...policy,
    sku: { id: first.skuId, name: first.skuName ?? '' },
    quantityPerSale: first.quantity,
  };
}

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
        ...(matching && readMatching(matching)),
        active: !inactiveIds.has(row.variantId),
      },
    ];
  });
}

export function toEditorDraft(loaded: LoadedEditor): EditorDraft {
  const { version } = loaded;
  const detail = toVersionDetail(version);
  const { groups } = toProductOptionsFormValues(version);
  const { representativeFileId, additionalImageFileIds } =
    toProductImageFormValues(detail);
  const photos = representativeFileId
    ? [representativeFileId, ...additionalImageFileIds]
    : additionalImageFileIds;

  return {
    info: toBasicInformationFormValues(detail),
    photos: [...new Set(photos)],
    description: version.description,
    descriptionHtml: version.descriptionHtml,
    groups,
    rows: toRows(loaded, groups),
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
    },
    groups: draft.groups,
    rows: draft.rows,
  };
}
