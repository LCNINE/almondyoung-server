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
import { carryRows, isSame, type RowState } from './option-values';
import { readTablePrices } from './price-rules';

export type EditorDraft = {
  info: BasicInformationFormValues;
  photos: string[];
  description: string | null;
  descriptionHtml: string | null;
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

function readContent(version: LoadedEditor['version']) {
  return {
    info: toBasicInformationFormValues(toVersionDetail(version)),
    photos: readPhotos(version),
    description: version.description,
    descriptionHtml: version.descriptionHtml,
  };
}

export function toEditorDraft(loaded: LoadedEditor): EditorDraft {
  const { version } = loaded;
  const { groups } = toProductOptionsFormValues(version);

  return {
    ...readContent(version),
    groups,
    rows: toRows(loaded, groups),
    gone: new Map(),
  };
}

function followUnedited<T extends object>(
  mine: T,
  opened: NoInfer<T>,
  fresh: NoInfer<T>
): T {
  const next = { ...mine };

  for (const key in mine) {
    if (JSON.stringify(mine[key]) === JSON.stringify(opened[key])) {
      next[key] = fresh[key];
    }
  }

  return next;
}

export function followVersion(
  draft: EditorDraft,
  opened: LoadedEditor['version'],
  fresh: LoadedEditor['version']
): EditorDraft {
  const [was, now] = [opened, fresh].map(readContent);
  const { info, photos, description, descriptionHtml } = draft;
  const next = followUnedited(info, was.info, now.info);
  const isCategoryEdited =
    next.categoryIds !== now.info.categoryIds ||
    next.primaryCategoryId !== now.info.primaryCategoryId;

  return {
    ...draft,
    ...followUnedited({ photos, description, descriptionHtml }, was, now),
    info: isCategoryEdited
      ? {
          ...next,
          categoryIds: info.categoryIds,
          primaryCategoryId: info.primaryCategoryId,
        }
      : next,
  };
}

type Item = { clientId: string; displayName: string };

function mergeItems<T extends Item>(
  mine: T[],
  opened: T[],
  fresh: T[],
  merge: (mine: T, opened: T, fresh: T) => T
): T[] {
  const mineById = new Map(mine.map((item) => [item.clientId, item]));
  const openedById = new Map(opened.map((item) => [item.clientId, item]));
  const kept = fresh.flatMap((item) => {
    const own = mineById.get(item.clientId);
    const old = openedById.get(item.clientId);

    if (!old) {
      return [item];
    }

    return own ? [merge(own, old, item)] : [];
  });
  const names = new Set(kept.map((item) => item.displayName.trim()));

  return [
    ...kept,
    ...mine.filter(
      (item) =>
        !openedById.has(item.clientId) && !names.has(item.displayName.trim())
    ),
  ];
}

const pickStock = ({
  sku,
  bundle,
  quantityPerSale,
  saleMode,
  date,
  discontinuing,
  policy,
}: EditorRow) => ({
  sku,
  bundle,
  quantityPerSale,
  saleMode,
  date,
  discontinuing,
  policy,
});

function followRow(
  mine: EditorRow,
  opened: EditorRow,
  fresh: EditorRow
): EditorRow {
  const { price, membershipPrice, active } = mine;

  return {
    ...mine,
    ...followUnedited({ price, membershipPrice, active }, opened, fresh),
    ...(isSame(pickStock, mine, opened) && pickStock(fresh)),
  };
}

export function followDraft(
  draft: EditorDraft,
  opened: LoadedEditor,
  fresh: LoadedEditor
): EditorDraft {
  const [was, now] = [opened, fresh].map(toEditorDraft);
  const groups = mergeItems(
    draft.groups,
    was.groups,
    now.groups,
    (mine, old, item) => ({
      ...followUnedited(mine, old, item),
      values: mergeItems(mine.values, old.values, item.values, followUnedited),
    })
  );
  const [oldByKey, newByKey] = [was, now].map(
    ({ rows }) => new Map(rows.map((row) => [row.key, row]))
  );
  const mineKeys = new Set(draft.rows.map((row) => row.key));
  const rows = [
    ...draft.rows.map((row) => {
      const old = oldByKey.get(row.key);
      const item = newByKey.get(row.key);

      return old && item ? followRow(row, old, item) : row;
    }),
    ...now.rows.filter((row) => !mineKeys.has(row.key)),
  ];

  return {
    ...followVersion(draft, opened.version, fresh.version),
    groups,
    rows: carryRows(rows, groups),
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
