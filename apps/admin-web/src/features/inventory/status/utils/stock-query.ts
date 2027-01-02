import type {
  StockOptionSort,
  StockQueue,
  StockSaleStatus,
  StockSearchBy,
  StockSoldOut,
  StockSort,
  StockSummaryByGroupQuery,
} from '@/lib/types/dto/inventory';

export type StockListState = Omit<
  StockSummaryByGroupQuery,
  'limit' | 'page' | 'queue'
> & { queue: StockQueue[]; page: number };

export const STOCK_FILTERS: { value: StockQueue; label: string }[] = [
  { value: 'in_stock', label: '재고있는상품만표시' },
  { value: 'out_of_stock', label: '재고없는상품만표시' },
  { value: 'has_safety_stock', label: '안정재고있는상품만표시' },
  { value: 'below_safety_stock', label: '안정재고미만만표시' },
  { value: 'negative', label: '마이너스재고상품만표시' },
  { value: 'unshipped', label: '미발송있는상품만표시' },
  { value: 'no_unshipped', label: '미발송없는상품만표시' },
];

export const SEARCH_BY: { value: StockSearchBy; label: string }[] = [
  { value: 'all', label: '통합검색' },
  { value: 'name', label: '상품명' },
  { value: 'barcode', label: '바코드번호' },
  { value: 'location', label: '위치(포함)' },
  { value: 'supplier', label: '공급처' },
];

export const PRODUCT_SORTS: { value: StockSort | ''; label: string }[] = [
  { value: '', label: '상품정렬' },
  { value: 'name_asc', label: '상품명(오름)' },
  { value: 'name_desc', label: '상품명(내림)' },
  { value: 'registered_asc', label: '등록일(오름)' },
  { value: 'registered_desc', label: '등록일(내림)' },
  { value: 'supplier_asc', label: '공급처(오름)' },
  { value: 'code_asc', label: '상품코드(오름)' },
  { value: 'code_desc', label: '상품코드(내림)' },
  { value: 'option_stock_asc', label: '옵션현재재고(오름)' },
  { value: 'option_stock_desc', label: '옵션현재재고(내림)' },
  { value: 'product_stock_asc', label: '상품현재재고(오름)' },
  { value: 'product_stock_desc', label: '상품현재재고(내림)' },
  { value: 'unshipped_asc', label: '미발송수량순(오름)' },
  { value: 'unshipped_desc', label: '미발송수량순(내림)' },
];

export const OPTION_SORTS: {
  value: StockOptionSort | '';
  label: string;
}[] = [
  { value: '', label: '상품내 옵션정렬' },
  { value: 'name_asc', label: '옵션명(오름)' },
  { value: 'name_desc', label: '옵션명(내림)' },
  { value: 'registered_asc', label: '옵션등록일(오름)' },
  { value: 'registered_desc', label: '옵션등록일(내림)' },
  { value: 'stock_asc', label: '현재재고(오름)' },
  { value: 'stock_desc', label: '현재재고(내림)' },
  { value: 'barcode_asc', label: '바코드번호(오름)' },
  { value: 'barcode_desc', label: '바코드번호(내림)' },
];

const SALE_STATUSES: readonly StockSaleStatus[] = ['on_sale', 'not_on_sale'];
const SOLD_OUTS: readonly StockSoldOut[] = ['none', 'partial', 'all'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_PAGE = 100000;

function pick<T extends string>(
  options: readonly T[],
  value: string | null
): T | undefined {
  return options.find((option) => option === value);
}

function isSet<T extends string>(value: T | ''): value is T {
  return value !== '';
}

function text(value: string | null): string | undefined {
  const trimmed = value?.trim();

  return trimmed || undefined;
}

function uuid(value: string | null): string | undefined {
  return value && UUID.test(value) ? value : undefined;
}

function day(value: string | null): string | undefined {
  if (!value || !DATE.test(value)) return undefined;

  const parsed = new Date(`${value}T00:00:00Z`);
  const real =
    !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);

  return real ? value : undefined;
}

function page(value: string | null): number {
  const parsed = Number(value);

  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= MAX_PAGE
    ? parsed
    : 1;
}

function queues(values: readonly string[]): StockQueue[] {
  const allowed = STOCK_FILTERS.map((item) => item.value);
  const kept: StockQueue[] = [];

  for (const value of values) {
    const found = allowed.find((item) => item === value);

    if (found && !kept.includes(found)) kept.push(found);
  }

  return kept;
}

export function readStockState(params: URLSearchParams): StockListState {
  const picked = params.get('queue')?.split(',') ?? [];
  const searchBy = pick(
    SEARCH_BY.map((item) => item.value),
    params.get('searchBy')
  );
  const searchBy2 = pick(
    SEARCH_BY.map((item) => item.value),
    params.get('searchBy2')
  );

  return {
    warehouseId: uuid(params.get('warehouseId')),
    supplierId: uuid(params.get('supplierId')),
    search: text(params.get('q')),
    searchBy: searchBy ?? 'all',
    search2: text(params.get('q2')),
    searchBy2: searchBy2 ?? 'all',
    optionSearch: text(params.get('optionSearch')),
    optionSearch2: text(params.get('optionSearch2')),
    queue: queues(picked),
    saleStatus: pick(SALE_STATUSES, params.get('saleStatus')),
    soldOut: pick(SOLD_OUTS, params.get('soldOut')),
    registeredFrom: day(params.get('registeredFrom')),
    registeredTo: day(params.get('registeredTo')),
    restockFrom: day(params.get('restockFrom')),
    restockTo: day(params.get('restockTo')),
    sort: pick(
      PRODUCT_SORTS.map((item) => item.value).filter(isSet),
      params.get('sort')
    ),
    optionSort: pick(
      OPTION_SORTS.map((item) => item.value).filter(isSet),
      params.get('optionSort')
    ),
    page: page(params.get('page')),
  };
}

export function writeStockState(state: StockListState): URLSearchParams {
  const params = new URLSearchParams();
  const set = (key: string, value: string | undefined) => {
    if (value) params.set(key, value);
  };

  set('warehouseId', state.warehouseId);
  set('supplierId', state.supplierId);

  set('q', text(state.search ?? null));

  if (state.searchBy && state.searchBy !== 'all') {
    params.set('searchBy', state.searchBy);
  }

  set('q2', text(state.search2 ?? null));

  if (state.searchBy2 && state.searchBy2 !== 'all') {
    params.set('searchBy2', state.searchBy2);
  }

  set('optionSearch', text(state.optionSearch ?? null));
  set('optionSearch2', text(state.optionSearch2 ?? null));

  if (state.queue.length) params.set('queue', state.queue.join(','));

  set('saleStatus', state.saleStatus);
  set('soldOut', state.soldOut);

  set('registeredFrom', state.registeredFrom);
  set('registeredTo', state.registeredTo);

  set('restockFrom', state.restockFrom);
  set('restockTo', state.restockTo);

  set('sort', state.sort);
  set('optionSort', state.optionSort);

  if (state.page > 1) params.set('page', String(state.page));

  return params;
}

export function toStockQuery(
  state: StockListState,
  limit: number
): StockSummaryByGroupQuery {
  const search = text(state.search ?? null);
  const search2 = text(state.search2 ?? null);
  const kept = queues(state.queue);

  return {
    warehouseId: state.warehouseId,
    supplierId: state.supplierId,
    search,
    searchBy: search && state.searchBy !== 'all' ? state.searchBy : undefined,
    search2,
    searchBy2:
      search2 && state.searchBy2 !== 'all' ? state.searchBy2 : undefined,
    optionSearch: text(state.optionSearch ?? null),
    optionSearch2: text(state.optionSearch2 ?? null),
    queue: kept.length ? kept : undefined,
    saleStatus: state.saleStatus,
    soldOut: state.soldOut,
    registeredFrom: state.registeredFrom,
    registeredTo: state.registeredTo,
    restockFrom: state.restockFrom,
    restockTo: state.restockTo,
    sort: state.sort,
    optionSort: state.optionSort,
    page: state.page,
    limit,
  };
}
