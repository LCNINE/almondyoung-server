import type { ReceiptSource } from '../domains/inbound/types';
import type { StockDetailRow } from '../domains/inventory/types';

export type StockFilter =
  | 'out_of_stock'
  | 'below_safety_stock'
  | 'unshipped'
  | 'in_stock'
  | 'has_safety_stock'
  | 'negative'
  | 'no_unshipped';

export type StockSearchBy =
  'all' | 'name' | 'barcode' | 'location' | 'supplier';

export type StockSort =
  | 'name_asc'
  | 'name_desc'
  | 'registered_asc'
  | 'registered_desc'
  | 'supplier_asc'
  | 'code_asc'
  | 'code_desc'
  | 'option_stock_asc'
  | 'option_stock_desc'
  | 'product_stock_asc'
  | 'product_stock_desc'
  | 'unshipped_asc'
  | 'unshipped_desc';

export type StockOptionSort =
  | 'name_asc'
  | 'name_desc'
  | 'registered_asc'
  | 'registered_desc'
  | 'stock_asc'
  | 'stock_desc'
  | 'barcode_asc'
  | 'barcode_desc';

export interface StockExtFilters {
  supplierId?: string;
  saleStatus?: 'on_sale' | 'not_on_sale';
  soldOut?: 'none' | 'partial' | 'all';
  registeredFrom?: string;
  registeredTo?: string;
  restockFrom?: string;
  restockTo?: string;
}

export interface StockGroupsQuery {
  warehouseId: string;
  search?: string;
  searchBy?: StockSearchBy;
  search2?: string;
  searchBy2?: StockSearchBy;
  optionSearch?: string;
  optionSearch2?: string;
  queue: StockFilter[];
  ext?: StockExtFilters;
  sort?: StockSort;
  optionSort?: StockOptionSort;
  page: number;
  limit: number;
}

export type StockType =
  'physical' | 'infinite' | 'drop_shipped' | 'consignment';

/** GET /inventory/stocks/summary/by-group 의 skus[] 한 행. */
export interface StockSku {
  skuId: string;
  skuName: string;
  skuCode: string;
  warehouseId: string;
  warehouseName: string;
  shelfPosition: string | null;
  /** 등록된 정해진 선반. 없으면 null 이고 code 에는 가져온 글자가 남을 수 있다. */
  usualShelfId: string | null;
  usualShelfCode: string | null;
  canRememberUsual: boolean;
  currentQuantity: number;
  onHandQuantity: number;
  availableQuantity: number;
  unshippedQuantity: number;
  shortageQuantity: number;
  safetyStock: number | null;
  belowSafetyStock: boolean;
  variantIds: string[];
  stockType: StockType;
  barcodes: string[];
}

export interface StockGroup {
  groupId: string | null;
  groupName: string;
  groupCode: string | null;
  imageFileId: string | null;
  masterId: string | null;
  skus: StockSku[];
}

export interface StockGroupsPage {
  data: StockGroup[];
  total: number;
  page: number;
  limit: number;
  summary: {
    unshippedProducts: number;
    shortageQuantity: number;
    shortageOptions: number;
    belowSafetyOptions: number;
    emptyOptions: number;
    totalQuantity: number;
    totalCostAmount: number | null;
  };
}

export interface StockSupplier {
  id: string;
  name: string;
}

export interface UnshippedOrder {
  fulfillmentOrderItemId: string;
  salesOrderId: string | null;
  orderNo: string | null;
  channelName: string | null;
  orderedAt: string;
  delayDays: number;
  customerName: string | null;
  remainingQuantity: number;
  reservedQuantity: number;
  canShip: boolean;
}

export type StockEventType = 'in' | 'out' | 'adjust' | 'move';

export interface StockEventRow {
  id: string;
  occurredAt: string;
  type: StockEventType;
  transitionType: string;
  skuId: string;
  skuName: string;
  groupName: string | null;
  locationCode: string | null;
  quantity: number;
  reason: string | null;
  actorId: string | null;
  cancelled: boolean;
  isReversal: boolean;
  memo?: string | null;
  /** 입고 회차 줄의 기록에만 있다 */
  lineId?: string | null;
  /** 옛 서버는 보내지 않는다 */
  source?: ReceiptSource | null;
  /** 마지막 수정 번호. 고친 적 없으면 null 이고, 옛 서버는 보내지 않는다 */
  lastEditId?: string | null;
}

export interface StockEventsPage {
  data: StockEventRow[];
  total: number;
}

export interface StockEventsQuery {
  warehouseId: string;
  from: string;
  to: string;
  type?: StockEventType;
  search?: string;
  page: number;
}

export type { StockDetailRow };
