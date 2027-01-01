const KEPT = ['warehouseId', 'receiptId', 'lineId'];

type Params = Record<string, string | string[] | undefined>;

const first = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;

export function historyRedirect(params: Params): string | null {
  if (first(params.tab) !== 'history') return null;

  const next = new URLSearchParams();

  for (const key of KEPT) {
    const value = first(params[key]);

    if (value) next.set(key, value);
  }

  const query = next.toString();

  return `/inventory/status/events${query && `?${query}`}`;
}
