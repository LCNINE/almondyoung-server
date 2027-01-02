import type {
  ProductOptionGroupFormRow,
  ProductOptionValueFormRow,
} from '../../products-detail/components/options/product-options-model';
import type { EditorRow } from './editor-row';
import type { Options } from './option-edits';
import { bySortOrder } from './option-values';

export type PhotoChange = {
  valueId: string;
  before: string | null;
  after: string | null;
};

export type RowPhoto = {
  valueId: string;
  name: string;
  photoId: string | null;
};

export function findValue(
  groups: ProductOptionGroupFormRow[],
  valueId: string
): ProductOptionValueFormRow | undefined {
  return groups
    .flatMap((group) => group.values)
    .find((value) => value.clientId === valueId);
}

export function listPhotoGroups(
  groups: ProductOptionGroupFormRow[]
): ProductOptionGroupFormRow[] {
  return groups.filter((group) => group.values.length > 0).sort(bySortOrder);
}

export function pickPhotoGroup(
  groups: ProductOptionGroupFormRow[],
  chosenId: string | null
): ProductOptionGroupFormRow | undefined {
  const usable = listPhotoGroups(groups);

  return (
    usable.find((group) => group.clientId === chosenId) ??
    usable.find((group) => group.values.some((value) => value.imageFileId)) ??
    usable[0]
  );
}

export function readRowPhotos(
  rows: EditorRow[],
  groups: ProductOptionGroupFormRow[],
  chosenId: string | null
): ReadonlyMap<string, RowPhoto> {
  const main = pickPhotoGroup(groups, chosenId);

  if (!main) {
    return new Map();
  }

  const ordered = [
    main,
    ...listPhotoGroups(groups).filter((group) => group !== main),
  ];
  const valuesById = ordered.map(
    (group) => new Map(group.values.map((value) => [value.clientId, value]))
  );

  return new Map(
    rows.flatMap((row): [string, RowPhoto][] => {
      const ids = row.key.split('.');
      const values = valuesById.flatMap((byId) =>
        ids.flatMap((id) => byId.get(id) ?? [])
      );
      const value = values.find((item) => item.imageFileId) ?? values.at(0);

      return value
        ? [
            [
              row.key,
              {
                valueId: value.clientId,
                name: value.displayName.trim() || '이름 없는 값',
                photoId: value.imageFileId,
              },
            ],
          ]
        : [];
    })
  );
}

export function setPhoto(
  options: Options,
  { valueId, before, after }: PhotoChange
): Options {
  if (findValue(options.groups, valueId)?.imageFileId !== before) {
    return options;
  }

  return {
    ...options,
    groups: options.groups.map((group) =>
      group.values.some((value) => value.clientId === valueId)
        ? {
            ...group,
            values: group.values.map((value) =>
              value.clientId === valueId
                ? { ...value, imageFileId: after }
                : value
            ),
          }
        : group
    ),
  };
}

export function undoPhotos(options: Options, changes: PhotoChange[]): Options {
  return changes.reduce(
    (current, { valueId, before, after }) =>
      setPhoto(current, { valueId, before: after, after: before }),
    options
  );
}

export function countKept(options: Options, changes: PhotoChange[]): number {
  return changes.filter(({ valueId, before, after }) => {
    const photoId = findValue(options.groups, valueId)?.imageFileId;

    return photoId !== before && photoId !== after;
  }).length;
}
