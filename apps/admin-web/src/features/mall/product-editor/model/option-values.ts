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

function bySortOrder(a: { sortOrder: number }, b: { sortOrder: number }) {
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
    saleMode: 'stock',
    date: null,
    discontinuing: false,
    active: true,
  };
}

// 옵션 종류가 늘거나 줄면 다른 옵션이 되므로 재고 연결은 넘기지 않는다
function inheritRow(row: EditorRow, source: EditorRow): EditorRow {
  return {
    ...row,
    price: source.price,
    membershipPrice: source.membershipPrice,
    saleMode: source.saleMode,
    date: source.date,
    discontinuing: source.discontinuing,
    active: source.active,
  };
}

export function carryRows(
  previous: EditorRow[],
  groups: ProductOptionGroupFormRow[]
): EditorRow[] {
  const previousByKey = new Map(previous.map((row) => [row.key, row]));

  return combineValues(groups).map((values) => {
    const ids = values.map((value) => value.clientId);
    const key = [...ids].sort().join('.') || SINGLE_KEY;
    const label = values.map((value) => value.displayName).join(' / ');
    const same = previousByKey.get(key);

    if (same) {
      return same.label === label ? same : { ...same, label };
    }

    const source = previous.find((row) => {
      const previousIds = valueIdsOf(row.key);

      return isSubset(previousIds, ids) || isSubset(ids, previousIds);
    });
    const row = emptyRow(key, label);

    return source ? inheritRow(row, source) : row;
  });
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
