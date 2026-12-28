import type {
  ProductOptionGroupFormRow,
  ProductOptionValueFormRow,
} from '../../products-detail/components/options/product-options-model';
import type { EditorRow } from './editor-row';

const SINGLE_KEY = 'single';

export function splitOptionInput(text: string): string[] {
  const values = text
    .split(/[,\n\t]/)
    .map((value) => value.trim())
    .filter(Boolean);

  return [...new Set(values)];
}

export function bySortOrder(
  a: { sortOrder: number },
  b: { sortOrder: number }
) {
  return a.sortOrder - b.sortOrder;
}

function combineValues(
  groups: ProductOptionGroupFormRow[]
): ProductOptionValueFormRow[][] {
  return groups
    .filter((group) => group.values.length > 0)
    .sort(bySortOrder)
    .reduce<ProductOptionValueFormRow[][]>(
      (combinations, group) => {
        const values = [...group.values].sort(bySortOrder);

        return combinations.flatMap((combination) =>
          values.map((value) => [...combination, value])
        );
      },
      [[]]
    );
}

function valueIdsOf(key: string): string[] {
  return key === SINGLE_KEY ? [] : key.split('.');
}

function isSubset(part: string[], whole: string[]): boolean {
  return part.every((id) => whole.includes(id));
}

function emptyRow(key: string, label: string): EditorRow {
  return {
    key,
    variantId: null,
    label,
    price: null,
    membershipPrice: null,
    sku: null,
    bundle: null,
    quantityPerSale: 1,
    saleMode: 'backorder',
    date: null,
    discontinuing: false,
    active: true,
  };
}

function inheritRow(row: EditorRow, source: EditorRow): EditorRow {
  return {
    ...row,
    price: source.price,
    membershipPrice: source.membershipPrice,
    saleMode: source.saleMode,
    date: source.date,
    discontinuing: source.discontinuing,
    policy: source.policy,
    active: source.active,
  };
}

type PickValues = (row: EditorRow) => Partial<EditorRow>;

const SHARED_VALUES: PickValues[] = [
  ({ price }) => ({ price }),
  ({ membershipPrice }) => ({ membershipPrice }),
  ({ saleMode, date, policy }) => ({ saleMode, date, policy }),
  ({ discontinuing }) => ({ discontinuing }),
  ({ active }) => ({ active }),
];

export const pickLinks: PickValues = ({ sku, bundle, quantityPerSale }) => ({
  sku,
  bundle,
  quantityPerSale,
});

export function isSame(pick: PickValues, a: EditorRow, b: EditorRow): boolean {
  return JSON.stringify(pick(a)) === JSON.stringify(pick(b));
}

function findRelated(rows: EditorRow[], key: string): EditorRow | undefined {
  const ids = valueIdsOf(key);

  return rows.find((row) => {
    const rowIds = valueIdsOf(row.key);

    return isSubset(rowIds, ids) || isSubset(ids, rowIds);
  });
}

export type GoneRow = { row: EditorRow; basis: EditorRow | null };

export type RowState = {
  rows: EditorRow[];
  gone: ReadonlyMap<string, GoneRow>;
};

function bringBack(
  { row, basis }: GoneRow,
  label: string,
  source: EditorRow | undefined
): EditorRow {
  const edited =
    basis && source
      ? SHARED_VALUES.filter((pick) => !isSame(pick, basis, source)).map(
          (pick) => pick(source)
        )
      : [];

  return edited.reduce<EditorRow>((next, values) => ({ ...next, ...values }), {
    ...row,
    label,
  });
}

export function carryRowState(
  { rows: previous, gone }: RowState,
  groups: ProductOptionGroupFormRow[]
): RowState {
  const previousByKey = new Map(previous.map((row) => [row.key, row]));

  const rows = combineValues(groups).map((values) => {
    const ids = values.map((value) => value.clientId);
    const key = [...ids].sort().join('.') || SINGLE_KEY;
    const label = values.map((value) => value.displayName).join(' / ');
    const same = previousByKey.get(key);

    if (same) {
      return same.label === label ? same : { ...same, label };
    }

    const source = findRelated(previous, key);
    const old = gone.get(key);

    if (old) {
      return bringBack(old, label, source);
    }

    const row = emptyRow(key, label);

    return source ? inheritRow(row, source) : row;
  });

  const keys = new Set(rows.map((row) => row.key));
  const left = previous.filter((row) => !keys.has(row.key));

  if (left.length === 0) {
    return { rows, gone };
  }

  return {
    rows,
    gone: new Map([
      ...gone,
      ...left.map((row): [string, GoneRow] => [
        row.key,
        { row, basis: findRelated(rows, row.key) ?? null },
      ]),
    ]),
  };
}

export function carryRows(
  previous: EditorRow[],
  groups: ProductOptionGroupFormRow[]
): EditorRow[] {
  return carryRowState({ rows: previous, gone: new Map() }, groups).rows;
}

export function pickGone(
  gone: RowState['gone'],
  keptKeys: ReadonlySet<string>
): RowState['gone'] {
  return new Map([...gone].filter(([key]) => keptKeys.has(key)));
}

export function forgetGone(
  gone: RowState['gone'],
  sent: RowState['gone']
): RowState['gone'] {
  return new Map([...gone].filter(([key, entry]) => sent.get(key) !== entry));
}

export type RowConflict = 'links' | 'values';

export function findConflict({ rows, gone }: RowState): RowConflict | null {
  const oldValues = new Map<string, string>();

  for (const { row, basis } of gone.values()) {
    const source = findRelated(rows, row.key);

    if (!basis || !source) {
      continue;
    }

    if (!isSame(pickLinks, basis, source)) {
      return 'links';
    }

    for (const [index, pick] of SHARED_VALUES.entries()) {
      const place = `${source.key}:${index}`;
      const value = JSON.stringify(pick(row));

      if (isSame(pick, basis, source)) {
        continue;
      }

      if ((oldValues.get(place) ?? value) !== value) {
        return 'values';
      }

      oldValues.set(place, value);
    }
  }

  return null;
}

export function moveValue(
  group: ProductOptionGroupFormRow,
  from: number,
  to: number
): ProductOptionGroupFormRow {
  const values = [...group.values].sort(bySortOrder);
  const [moved] = values.splice(from, 1);
  values.splice(to, 0, moved);

  return {
    ...group,
    values: values.map((value, index) => ({
      ...value,
      sortOrder: index + 1,
    })),
  };
}
