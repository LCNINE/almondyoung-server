import type { SalesOrderListFilter } from '../services/sales-order-list-filter';

export const SALES_ORDER_EXPORT_MAX_ORDERS = 20_000;
export const SALES_ORDER_EXPORT_PAGE_SIZE = 500;
export const SALES_ORDER_EXPORT_RETENTION_DAYS = 30;
export const SALES_ORDER_EXPORT_LIST_LIMIT = 20;

export type SalesOrderExportFilter = Omit<
  SalesOrderListFilter,
  'keyword' | 'unshippedOnly' | 'missingWaybillOnly' | 'csExactOrderNoFirst'
>;

export type SalesOrderExportRequest =
  | { scope: 'selected'; salesOrderIds: string[]; salesOrderLineIds?: string[] }
  | { scope: 'filter'; filter: SalesOrderListFilter };

// 검색어에는 이름·전화번호가 들어올 수 있어 저장하지 않는다
export function storedExportFilter(filter: SalesOrderListFilter): SalesOrderExportFilter {
  return {
    startDate: filter.startDate,
    endDate: filter.endDate,
    channel: filter.channel,
    channels: filter.channels,
    manualVendorId: filter.manualVendorId,
    manualInputBatchId: filter.manualInputBatchId,
    preparationWarehouseId: filter.preparationWarehouseId,
    preparationRow: filter.preparationRow,
    preparationOrderedFrom: filter.preparationOrderedFrom,
    preparationOrderedTo: filter.preparationOrderedTo,
    preparationChannels: filter.preparationChannels,
    preparationHolders: filter.preparationHolders,
    preparationKind: filter.preparationKind,
    preparationShipmentIds: filter.preparationShipmentIds,
    status: filter.status,
    typeGroup: filter.typeGroup,
    excludeTerminal: filter.excludeTerminal,
    refundIssueOnly: filter.refundIssueOnly,
    directAwaitingInvoice: filter.directAwaitingInvoice,
    sort: filter.sort,
    keywordType: filter.keyword?.trim() ? (filter.keywordType ?? 'all') : undefined,
  };
}
