export const MANUAL_ORDER_VENDOR_SITES = [
  'smartstore',
  'coupang',
  'esm',
  '11st',
  'kakao',
  'domeggook',
  'cafe24',
  'godo',
  'phone',
  'etc',
] as const;
export type ManualOrderVendorSite = (typeof MANUAL_ORDER_VENDOR_SITES)[number];

export const REQUIRED_ORDER_COLUMNS = [
  'orderNo',
  'recipientName',
  'recipientPhone',
  'postalCode',
  'roadAddress',
  'productName',
  'quantity',
] as const;

export const OPTIONAL_ORDER_COLUMNS = [
  'detailAddress',
  'deliveryNote',
  'optionName',
  'amount',
  'buyerName',
  'buyerPhone',
  'orderDate',
] as const;

export const ORDER_COLUMNS = [...REQUIRED_ORDER_COLUMNS, ...OPTIONAL_ORDER_COLUMNS];

export interface ManualOrderColumnMapping {
  headerRow: number;
  columns: Record<(typeof REQUIRED_ORDER_COLUMNS)[number], string> &
    Partial<Record<(typeof OPTIONAL_ORDER_COLUMNS)[number], string>>;
}
