// src/lib/types/dto/inventory.ts
// 재고 관련 DTO 타입 정의

/** 서버가 required 로 요구하는 요청 멱등 키를 부착한 wire 타입 (P2-4) */
export type WithIdempotencyKey<T> = T & { idempotencyKey: string };

// ===== 재고 기본 정보 =====
export interface StockDto {
  skuId: string;
  warehouseId: string;
  locationId: string;
  stockType: 'physical' | 'infinite' | 'drop_shipped' | 'consignment';
  quantity: number;
  lastUpdated: string;
}

export interface StockSummaryDto {
  skuId: string;
  skuName: string;
  warehouseId: string;
  warehouseName: string;
  currentQuantity: number;
  availableQuantity: number;
  reservedQuantity: number;
  inboundPendingQuantity: number;
  outboundPendingQuantity: number;
  lastUpdated: string;
}

export interface SkuTotalStockDto {
  skuId: string;
  totalRealQuantity: number;
  totalReservedQuantity: number;
  totalAvailableQuantity: number;
}

export interface StockDetailDto {
  locationId: string;
  locationCode: string | null;
  locationName: string | null;
  stockState: string;
  quantity: number;
}

/** 창고를 정해 읽은 정해진 선반. 이 칸을 모르는 서버면 비어 온다 */
export interface UsualShelfDto {
  usualShelfId?: string | null;
  usualShelfCode?: string | null;
  canRememberUsual?: boolean;
}

export interface SkuWarehouseStockDto extends UsualShelfDto {
  summary: {
    skuId: string;
    skuName: string;
    warehouseId: string;
    warehouseName: string;
    currentQuantity: number;
    availableQuantity: number;
    reservedQuantity: number;
    inboundPendingQuantity: number;
    outboundPendingQuantity: number;
    lastUpdated: string;
  } | null;
  details: StockDetailDto[];
}

// ===== SKU 및 마스터 =====
export interface BarcodeDto {
  id: string;
  barcode: string;
  isPrimary: boolean;
  packingUnit?: number | null;
}

export interface SupplierInfoDto {
  id: string;
  name: string;
}

export interface SkuImageDto {
  id: string;
  url: string;
  sortOrder: number;
}

export interface SkuGroupDto {
  id: string;
  name: string;
  code: string;
  description: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SkuGroupResponseDto extends SkuGroupDto {
  memberCount: number;
}

export interface SkuGroupMemberDto {
  id: string;
  name: string;
  code: string;
  primaryLocationId?: string | null;
}

export interface SkuGroupMembersResponseDto {
  groupId: string;
  groupName: string;
  totalMembers: number;
  members: SkuGroupMemberDto[];
}

export interface BulkAddResultItemDto {
  skuId: string;
  success: boolean;
  error?: string;
}

export interface BulkAddSkusResponseDto {
  success: boolean;
  totalCount: number;
  successCount: number;
  failedCount: number;
  results: BulkAddResultItemDto[];
}

export interface CreateSkuGroupDto {
  name: string;
  code?: string;
  description?: string;
}

export interface UpdateSkuGroupDto {
  name?: string;
  description?: string;
}

export interface AddSkuToGroupDto {
  skuId: string;
}

export interface BulkAddSkusToGroupDto {
  skuIds: string[];
}

export interface InventoryMasterDto {
  id: string;
  name: string;
}

export interface CreateSkuDto {
  skuGroupId?: string;
  holderId?: string;
  name: string;
  optionKey?: string;
  source?: 'auto_matching' | 'manual_matching' | 'manual_entry';
  deliveryProfileId?: string | null;
  stockType?: 'physical' | 'infinite' | 'drop_shipped' | 'consignment';
  sale1m?: number;
  sale3m?: number;
  supplierIds?: string[];
  categoryIds?: string[];
  businessProductName?: string;
  importDeclarationNumber?: string;
  logisticsPartnerId?: string;
  discount?: string;
  manufacturerStar?: string;
  productWeight?: number;
  dimensionWidth?: number;
  dimensionHeight?: number;
  dimensionDepth?: number;
  productMaterial?: string;
  koreanName?: string;
  maxDiscountQuantity?: number;
  packagingImporterName?: string;
  productDescription?: string;
  moq?: number;
  memo2?: string;
  memo3?: string;
  mainImageUrl?: string;
  imageUploadIds?: string[];
  currentStock?: number;
  expiryDateManagement?: boolean;
  expiryStartDate?: string;
  expiryEndDate?: string;
  manufacturingDateManagement?: boolean;
  isGeneralInventory?: boolean;
  validityStartDate?: string;
  validityEndDate?: string;
  primaryLocationId?: string;
  secondaryLocationId?: string;
  variantGroupCode?: string;
}

export type UpdateSkuDto = Partial<Omit<CreateSkuDto, 'source'>>;

export interface SkuDto {
  id: string;
  name: string;
  code: string;
  defaultBarcode?: string;
  deliveryProfileId?: string;
  sale1m?: number;
  sale3m?: number;
  barcodes: BarcodeDto[];
  supplierNames?: string[];
  categoryNames?: string[];
  createdAt: string;
  updatedAt: string;
}

// ===== 창고 및 위치 =====
export interface WarehouseDto {
  id: string;
  name: string;
  type: 'domestic' | 'overseas' | 'bonded' | 'return';
  location: string;
  /** false 면 이 창고 재고가 storefront 판매가능수량에서 빠진다. */
  isSellable: boolean;
  acceptsReturns: boolean;
  isActive?: boolean; // 스웨거에 없지만 기존 코드 호환성을 위해 유지
  supportedPickingStrategies?: Array<
    'discrete' | 'aggregate_then_sort' | 'pick_to_tote'
  >;
  createdAt?: string;
  updatedAt?: string;
}

export type LocationType = 'standard' | 'zone';

export interface BaseLocationDto {
  id: string;
  warehouseId: string;
  code: string;
  locationType: LocationType;
  displayName: string;
  capacityLimit: number | null;
  fifoRank: number | null;
  isExpirySeparated: boolean;
  isActive: boolean;
  isSystem: boolean;
  systemRole: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StandardLocationDto extends BaseLocationDto {
  locationType: 'standard';
  rackId: string;
  binIdentifier: string;
  columnName?: string;
  rackNumber?: number;
}

export interface ZoneLocationDto extends BaseLocationDto {
  locationType: 'zone';
  rackId: string | null;
  binIdentifier: string | null;
}

export type LocationDto = StandardLocationDto | ZoneLocationDto;

export interface LocationColumnDto {
  id: string;
  warehouseId: string;
  columnName: string;
  displayOrder: number | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface LocationRackDto {
  id: string;
  columnId: string;
  column: LocationColumnDto;
  rackNumber: number;
  defaultBinStart: number;
  defaultBinEnd: number;
  autoGenerateBins: boolean;
  physicalWidth: number | null;
  physicalHeight: number | null;
  notes: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  /** 랙 수정 응답에만 — 끝 번호를 따라 칸을 맞춘 결과 (로케이션 코드) */
  binChanges?: { created: string[]; deleted: string[]; keptInUse: string[] };
}

export interface BinRangeRequest {
  start: number;
  end: number;
}

export interface BinSettingsRequest {
  autoGenerate: boolean;
  standardBins?: BinRangeRequest;
  customBins?: string[];
}

export interface CreateColumnRequest {
  columnName: string;
  displayOrder?: number;
}

export interface UpdateColumnRequest {
  columnName?: string;
  displayOrder?: number;
  isActive?: boolean;
}

export interface CreateRackRequest {
  columnName: string;
  rackNumber: number;
  binSettings: BinSettingsRequest;
  physicalWidth?: number;
  physicalHeight?: number;
  notes?: string;
}

export interface UpdateRackRequest {
  defaultBinStart?: number;
  defaultBinEnd?: number;
  autoGenerateBins?: boolean;
  physicalWidth?: number;
  physicalHeight?: number;
  notes?: string;
  isActive?: boolean;
}

export interface CreateZoneLocationRequest {
  code: string;
  displayName?: string;
  capacityLimit?: number;
  fifoRank?: number;
  isExpirySeparated?: boolean;
  notes?: string;
}

export interface UpdateLocationRequest {
  displayName?: string;
  capacityLimit?: number;
  fifoRank?: number;
  isExpirySeparated?: boolean;
  isActive?: boolean;
  notes?: string;
}

export interface AddCustomBinRequest {
  columnName: string;
  rackNumber: number;
  customBinName: string;
  displayName?: string;
  capacityLimit?: number;
  notes?: string;
}

export interface LocationFiltersDto {
  type?: LocationType;
  columnName?: string;
  rackNumber?: number;
  isActive?: boolean;
  isSystem?: boolean;
  search?: string;
  page?: number;
  limit?: number;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

export interface LocationListResponseDto {
  items: LocationDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
}

export interface ShelfDto {
  id: string;
  code: string;
}

export interface LocationCreateResultDto {
  success: boolean;
  createdCount: number;
  errors?: string[];
  createdLocationCodes?: string[];
}

// ===== 입고 =====

export type InboundMethod =
  | 'individual'
  | 'simple'
  | 'simple_fullscan'
  | 'planned';
export type InboundWorkLogType = 'INBOUND' | 'PUTAWAY' | 'RETURN' | 'CANCEL';
export type InboundReceiptStatus = 'posted' | 'draft' | 'cancelled' | 'voided';

/** 보내면 서버가 최근 같은 입고·출고를 찾아 409 로 거절한다. */
export interface RepeatCheckDto {
  knownEventIds: string[];
}

// 요청 DTOs
export interface SimpleInboundDto {
  repeatCheck?: RepeatCheckDto;
  warehouseId: string;
  items: Array<{
    skuId: string;
    quantity: number;
    locationId?: string;
    rememberAsUsual?: true;
    memo?: string;
  }>;
}

export interface IndividualInboundDto {
  warehouseId: string;
  skuId: string;
  quantity: number;
  locationId?: string;
  memo?: string;
}

export interface ReturnInboundDto {
  lineId: string;
  quantity: number;
  reason?: string;
  /** 창을 열 때 본 창고. 그 사이 다른 창고로 옮겨졌으면 거절된다 */
  expectedWarehouseId?: string;
}

export interface CancelInboundDto {
  lineId: string;
  quantity: number;
  /** 보내면 그 뒤에 누가 고친 기록은 취소하지 않는다 */
  lastEditId?: string | null;
  /** 창을 열 때 본 창고. 그 사이 다른 창고로 옮겨졌으면 거절된다 */
  expectedWarehouseId?: string;
}

export interface UpdateInboundLineMemoDto {
  memo: string;
}

export interface VerifyBarcodeRequest {
  barcode: string;
  expectedSkuId?: string;
}

// 쿼리 DTOs
export interface InboundReceiptsQuery {
  skuId?: string;
  warehouseId?: string;
  receiptId?: string;
  method?: InboundMethod;
  status?: 'posted' | 'voided' | 'all';
  startDate?: string;
  endDate?: string;
  limit?: number;
  offset?: number;
}

export interface InboundWorkLogsQuery {
  receiptId?: string;
  warehouseId?: string;
  skuId?: string;
  type?: InboundWorkLogType;
  method?: InboundMethod;
  startDate?: string;
  endDate?: string;
  limit?: number;
  offset?: number;
}

export interface InboundStatusQuery {
  skuId?: string;
  warehouseId?: string;
  startDate?: string;
  endDate?: string;
  limit?: number;
  offset?: number;
}

// 응답 DTOs
export interface InboundReceiptLineDto {
  id: string;
  receiptId: string;
  skuId: string;
  quantity: number;
  originLocationId: string | null;
  eventId: string | null;
  memo: string | null;
  returnedQty: number;
  canceledQty: number;
  putawayFromOriginQty: number;
  source: 'direct' | 'purchase_order' | 'inbound_shipment';
  skuName?: string;
  groupName?: string | null;
  canCancel?: boolean;
  cancelBlockReason?:
    | 'ALREADY_CANCELED'
    | 'NOT_TODAY'
    | 'PUTAWAY_EXISTS'
    | 'RETURN_EXISTS'
    | 'INSUFFICIENT_ORIGIN_STOCK'
    | 'MISSING_ORIGIN_OR_EVENT'
    | null;
  createdAt: string;
  updatedAt: string;
}

export interface InboundReceiptHistoryLineDto extends InboundReceiptLineDto {
  pendingQty: number;
  originLocationCode: string | null;
  isStagingOrigin: boolean;
}

/** 작업 중이라 재고를 놓지 못하는 주문 */
export interface StockHolderDto {
  orderNo: string | null;
  quantity: number;
}

/** 입고 줄 하나의 지금 상태. 주문이 잡은 수량을 뺀 한도는 여기에만 있다 */
export interface InboundLineStateDto {
  lineId: string;
  source: InboundReceiptLineDto['source'];
  quantity: number;
  putawayFromOriginQty: number;
  returnedQty: number;
  canceledQty: number;
  canCancel: boolean;
  cancelBlockReason:
    | 'CANCELED'
    | 'ALREADY_PUTAWAY'
    | 'RETURN_EXISTS'
    | 'NOT_TODAY'
    | 'NOT_STAGING_ORIGIN'
    | 'ORIGIN_STOCK_INCONSISTENT'
    | 'MISSING_ORIGIN_OR_EVENT'
    | 'NOTHING_PENDING'
    | null;
  cancelableQty: number;
  returnableQty: number;
  cancelReservations?: { heldBy: StockHolderDto[] } | null;
}

export interface InboundReceiptDto {
  id: string;
  method: InboundMethod;
  warehouseId: string;
  locationId: string | null;
  occurredAt: string;
  status: InboundReceiptStatus;
  totalQuantity: number;
  journalId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface IndividualInboundResponseDto extends InboundReceiptDto {
  line: InboundReceiptLineDto;
}

export interface SimpleInboundResponseDto extends InboundReceiptDto {
  lines: InboundReceiptLineDto[];
}

export interface InboundReceiptHistoryDto extends InboundReceiptDto {
  status: 'posted' | 'voided';
  actorId: string | null;
  lines: InboundReceiptHistoryLineDto[];
}

export interface InboundReceiptsResponse {
  total: number;
  items: InboundReceiptHistoryDto[];
}

export interface InboundWorkLogDto {
  id: string;
  type: InboundWorkLogType;
  timestamp: string;
  receiptId: string | null;
  lineId: string | null;
  skuId: string | null;
  skuName: string | null;
  warehouseId: string | null;
  fromLocationId: string | null;
  fromLocationName: string | null;
  toLocationId: string | null;
  toLocationName: string | null;
  quantity: number | null;
  method: InboundMethod | null;
  reason: string | null;
  eventId: string | null;
  canceledAt: string | null;
}

export interface InboundWorkLogsResponse {
  total: number;
  items: InboundWorkLogDto[];
}

export interface PutawayPendingQuery {
  warehouseId: string;
  cursor?: string;
}

export type PutawayPendingItemDto = {
  lineId: string;
  receiptId: string;
  skuId: string;
  productName: string;
  skuName: string;
  skuCode: string;
  source: InboundReceiptLineDto['source'];
  receivedQty: number;
  pendingQty: number;
  receivedAt: string;
  usualLocationCode?: string | null;
};

export interface PutawayPendingResponse {
  total: number;
  truncated: boolean;
  nextCursor: string | null;
  items: PutawayPendingItemDto[];
}

export interface VerifyBarcodeResponseDto {
  skuId: string;
  skuCode: string;
  skuName: string;
  isMatch: boolean;
  message?: string;
}

export interface ExpectedArrivalLineDto {
  skuId: string;
  skuName: string;
  skuCode: string;
  orderedQty: number;
  receivedQty: number;
  outstandingQty: number;
  expectedArrival: string | null;
}

export interface ExpectedArrivalDto {
  source: 'purchase_order';
  documentId: string;
  type: PurchaseOrderType;
  supplier: { id: string; name: string } | null;
  expectedDate: string | null;
  totalOutstandingQuantity: number;
  lines: ExpectedArrivalLineDto[];
}

export interface ExpectedArrivalsResponseDto {
  warehouseId: string;
  totalDocuments: number;
  totalOutstandingQuantity: number;
  arrivals: ExpectedArrivalDto[];
}

export interface InboundLineMemoResponse {
  success: boolean;
}

export interface InboundActionResponse {
  success: boolean;
}

// ===== 피킹 =====
export interface BatchPickOperationDto {
  skuId: string;
  locationCode: string;
  requiredQty: number;
  pickedQty: number;
}

export interface BatchPickOperationsResponseDto {
  batchId: string;
  operations: BatchPickOperationDto[];
}

export interface BatchPickProgressResponseDto {
  batchId: string;
  totalItems: number;
  pickedItems: number;
  progressRate: number;
}

export interface BatchPickDto {
  batchId: string;
  operations: Array<{
    skuId: string;
    locationCode: string;
    pickedQty: number;
  }>;
}

export interface BatchPickResponseDto {
  status: 'success' | 'failed';
  message: string;
  jobId: string;
}

// ===== 재고 이동 =====
export interface MoveLineDto {
  skuId: string;
  fromLocationId: string;
  toLocationId: string;
  quantity: number;
  memo?: string;
}

export interface MoveBatchDto {
  warehouseId: string;
  occurredAt: string;
  actorId: string;
  memo?: string;
  lines: MoveLineDto[];
}

export interface MoveResponseDto {
  status: 'success' | 'failed';
  message: string;
  jobId: string;
}

// ===== 응답 타입들 =====
export interface StocksResponseDto {
  data: StockDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface StockSummariesResponseDto {
  data: StockSummaryDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface SkusResponseDto {
  data: SkuDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

// ===== 누락된 타입들 추가 =====
export interface AdjustStockDto {
  skuId: string;
  warehouseId: string;
  locationId?: string;
  delta: number; // 변경할 수량(양수=가산, 음수=감산)
  reason: string;
  expectedQuantity?: number;
  repeatCheck?: RepeatCheckDto;
  idempotencyKey?: string;
}

export interface AdjustStockResponseDto {
  eventId: string | null;
}

// core stock_events raw row (GET /inventory/stocks/history)
export type StockTransitionType =
  | 'RECEIVE'
  | 'SHIP'
  | 'MOVE'
  | 'MARK_DEFECT'
  | 'REWORK_GOOD'
  | 'SCRAP'
  | 'ADJUST_UP'
  | 'ADJUST_DOWN'
  | 'RETURN_RECEIVE'
  | 'RETURN_ACCEPT'
  | 'RETURN_REJECT';

export interface StockHistoryDto {
  id: string;
  skuId: string;
  journalId?: string | null;
  fromWarehouseId?: string | null;
  fromLocationId?: string | null;
  toWarehouseId?: string | null;
  toLocationId?: string | null;
  fromState?: string | null;
  toState?: string | null;
  transitionType: StockTransitionType;
  quantity: number;
  occurredAt: string;
  recordedAt: string;
  eventStatus: 'PENDING' | 'POSTED' | 'VOIDED';
  reversalOfEventId?: string | null;
  voidedByEventId?: string | null;
  reason?: string | null;
  idempotencyKey?: string | null;
}

export interface SkuResponseDto {
  id: string;
  name: string;
  code: string;
  deliveryProfileId?: string | null;
  stockType: 'physical' | 'infinite' | 'drop_shipped' | 'consignment';
  sale1m?: number | null;
  sale3m?: number | null;
  groupId?: string | null;
  optionKey?: string | null;
  skuGroup?: SkuGroupDto | null;
  barcodes: BarcodeDto[];
  suppliers: SupplierInfoDto[];
  categoryNames: string[];
  businessProductName?: string | null;
  importDeclarationNumber?: string | null;
  logisticsPartnerId?: string | null;
  discount?: string | null;
  manufacturerStar?: string | null;
  productWeight?: number | null;
  dimensionWidth?: number | null;
  dimensionHeight?: number | null;
  dimensionDepth?: number | null;
  productMaterial?: string | null;
  koreanName?: string | null;
  maxDiscountQuantity?: number | null;
  packagingImporterName?: string | null;
  productDescription?: string | null;
  moq?: number | null;
  memo2?: string | null;
  memo3?: string | null;
  mainImageUrl?: string | null;
  images?: SkuImageDto[];
  currentStock?: number | null;
  expiryDateManagement: boolean;
  expiryStartDate?: string | null;
  expiryEndDate?: string | null;
  manufacturingDateManagement: boolean;
  isGeneralInventory: boolean;
  validityStartDate?: string | null;
  validityEndDate?: string | null;
  primaryLocationId?: string | null;
  secondaryLocationId?: string | null;
  variantGroupCode?: string | null;
  isDeleted: boolean;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AddBarcodeDto {
  barcode: string;
  packingUnit?: number;
}

export interface SkuStockSummaryDto {
  skuId: string;
  skuName: string;
  skuCode: string;
  totalRealQuantity: number;
  totalReservedQuantity: number;
  totalAvailableQuantity: number;
  warehouseStocks: string[];
}

export interface CreateWarehouseDto {
  name: string;
  type?: 'domestic' | 'overseas' | 'bonded' | 'return';
  location?: string;
}

export interface UpdateWarehouseDto {
  name?: string;
  type?: 'domestic' | 'overseas' | 'bonded' | 'return';
  location?: string;
  isSellable?: boolean;
  acceptsReturns?: boolean;
  supportedPickingStrategies?: Array<
    'discrete' | 'aggregate_then_sort' | 'pick_to_tote'
  >;
}

export interface WarehouseStockSummaryDto {
  warehouseId: string;
  warehouseName: string;
  totalSkus: number;
  totalQuantity: number;
  totalAvailableQuantity: number;
  totalReservedQuantity: number;
}

// ===== 쿼리 타입들 =====
export interface StockQuery {
  skuId?: string;
  warehouseId?: string;
  locationId?: string;
  stockType?: 'physical' | 'infinite' | 'drop_shipped' | 'consignment';
  asOfTimestamp?: string; // ISO 8601 형식
}

export type StockQueue =
  | 'unshipped'
  | 'shortage'
  | 'below_safety_stock'
  | 'out_of_stock'
  | 'in_stock'
  | 'has_safety_stock'
  | 'negative'
  | 'no_unshipped';

export type StockSearchBy =
  | 'all'
  | 'name'
  | 'barcode'
  | 'location'
  | 'supplier';

export type StockSaleStatus = 'on_sale' | 'not_on_sale';

export type StockSoldOut = 'none' | 'partial' | 'all';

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

export interface StockSummaryByGroupQuery {
  warehouseId?: string;
  supplierId?: string;
  search?: string;
  searchBy?: StockSearchBy;
  search2?: string;
  searchBy2?: StockSearchBy;
  optionSearch?: string;
  optionSearch2?: string;
  queue?: StockQueue[];
  saleStatus?: StockSaleStatus;
  soldOut?: StockSoldOut;
  registeredFrom?: string;
  registeredTo?: string;
  restockFrom?: string;
  restockTo?: string;
  sort?: StockSort;
  optionSort?: StockOptionSort;
  page?: number;
  limit?: number;
}

export interface StockSummaryGroupSkuDto extends UsualShelfDto {
  skuId: string;
  skuName: string;
  skuCode: string;
  warehouseId: string;
  warehouseName: string;
  shelfPosition: string | null;
  variantIds: string[];
  stockType: NonNullable<StockQuery['stockType']>;
  barcodes: string[];
  currentQuantity: number;
  /** 정상 재고 — 부족·가용 계산의 기준 */
  onHandQuantity: number;
  /** 정상 재고 − 미발송 (셀메이트와 같은 식, 음수 가능) */
  availableQuantity: number;
  unshippedQuantity: number;
  shortageQuantity: number;
  safetyStock: number | null;
  belowSafetyStock: boolean;
  unitPrice: number | null;
  unitCost: number | null;
  incomingDate: string | null;
  incomingApproximate: boolean;
  incomingQuantity: number;
}

export interface StockSummaryGroupDto {
  groupId: string | null;
  groupName: string;
  groupCode: string | null;
  /** 쇼핑몰 상품 대표 이미지 fileId — resolvePublicFileUrl 로 그린다 */
  imageFileId: string | null;
  masterId: string | null;
  registeredAt: string;
  supplierName: string | null;
  skus: StockSummaryGroupSkuDto[];
}

export interface StockSummaryCountsDto {
  unshippedProducts: number;
  shortageQuantity: number;
  shortageOptions: number;
  belowSafetyOptions: number;
  emptyOptions: number;
  totalQuantity: number;
  totalCostAmount: number | null;
}

export interface StockSummaryByGroupResponseDto {
  data: StockSummaryGroupDto[];
  total: number;
  page: number;
  limit: number;
  summary: StockSummaryCountsDto;
}

export interface StockSummarySupplierDto {
  id: string;
  name: string;
}

export interface StockSummarySuppliersResponseDto {
  data: StockSummarySupplierDto[];
}

export type UnshippedOrderProgress =
  | 'not_boxed'
  | 'waiting'
  | 'inspecting'
  | 'inspected'
  | 'recovery_required';

export interface UnshippedOrderDto {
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
  progress: UnshippedOrderProgress;
}

export interface UnshippedOrdersResponseDto {
  items: UnshippedOrderDto[];
}

export interface StockSummaryQuery {
  skuId?: string;
  warehouseId?: string;
  search?: string;
  quantityState?:
    | 'out_of_stock'
    | 'reserved'
    | 'inbound_pending'
    | 'outbound_pending';
  page?: number;
  limit?: number;
}

export type StockEventType = 'in' | 'out' | 'adjust' | 'move';

export type StockEventSearchBy =
  | 'all'
  | 'supplier'
  | 'product'
  | 'option'
  | 'barcode';

export type StockEventNoteStatus = 'none' | 'in_progress' | 'done';

export interface StockEventsQuery {
  warehouseId?: string;
  /** 입출고일. 기록 하나를 고르지 않으면 입출고일이나 입력일시가 있어야 한다 */
  from?: string;
  to?: string;
  /** 입력일시 */
  recordedFrom?: string;
  recordedTo?: string;
  type?: StockEventType;
  searchBy?: StockEventSearchBy;
  search?: string;
  supplierId?: string;
  actorId?: string;
  noteStatus?: StockEventNoteStatus;
  /** 기록 하나만 볼 때 */
  eventId?: string;
  page: number;
  limit?: number;
}

export type StockEventRowDto = {
  id: string;
  occurredAt: string;
  recordedAt: string;
  type: StockEventType;
  transitionType: StockTransitionType;
  skuId: string;
  skuName: string;
  groupName: string | null;
  barcode: string | null;
  supplierId: string | null;
  supplierName: string | null;
  warehouseId: string;
  warehouseName: string;
  locationCode: string | null;
  locationName: string | null;
  /** 고른 창고 기준. move 는 늘지도 줄지도 않는 이동 */
  direction: 'in' | 'out' | 'move';
  /** 취소하고 남은 수량. 나간 기록은 음수 */
  quantity: number;
  /** 원가 권한이 없으면 키가 없다 */
  unitCost?: number | null;
  /** 부호는 수량과 같다. 창고 안 이동이거나 원가를 모르면 null, 원가 권한이 없으면 키가 없다 */
  amount?: number | null;
  reason: string | null;
  actorId: string | null;
  receiptId: string | null;
  lineId: string | null;
  /** 입고가 아니면 null */
  source: InboundReceiptLineDto['source'] | null;
  memo: string | null;
  noteStatus: StockEventNoteStatus;
  /** 지금 메모나 완료한 메모가 있다 */
  hasNote: boolean;
  editable: boolean;
  /** 고치거나 취소할 때 그대로 돌려보낸다. 그 사이 누가 고쳤으면 409. 옛 서버는 보내지 않는다 */
  lastEditId?: string | null;
};

/** 모두 부호 없는 수 */
export interface StockEventTotalsDto {
  inQty: number;
  outQty: number;
  moveQty: number;
  /** 원가 권한이 없으면 금액 키가 없다 */
  inAmount?: number;
  outAmount?: number;
}

export interface StockEventsResponseDto {
  data: StockEventRowDto[];
  total: number;
  totals: StockEventTotalsDto;
}

export type StockEventDetailDto = StockEventRowDto & {
  lastEditId: string | null;
  lastEditedAt: string | null;
  /** 부호 없는 수 */
  minQuantity: number;
  /** 부호 없는 수. 제한이 없으면 null */
  maxQuantity: number | null;
  /** 못 고치거나 못 지우는 까닭 */
  quantityLock: string | null;
  warehouseLock: string | null;
  deleteLock: string | null;
  /** 입고가 아니면 null */
  cancelableQty: number | null;
  returnableQty: number | null;
  heldBy: StockHolderDto[];
  putawayQty: number;
  returnedQty: number;
  /** 완료한 작업메모, 최근 것부터 */
  notes: { memo: string; actorId: string | null; createdAt: string }[];
};

export interface CancelStockEventRequest {
  eventId: string;
  /** 고르거나 연 때의 값. 고친 적이 없으면 null, 목록에 없던 값이면 보내지 않는다 */
  lastEditId?: string | null;
}

/** 안 보낸 값은 바뀌지 않는다 */
export interface UpdateStockEventRequest {
  eventId: string;
  lastEditId: string | null;
  /** 뺀 기록도 부호 없이 적는다 */
  quantity?: number;
  warehouseId?: string;
  supplierId?: string;
  unitCost?: number;
  /** 빈 글자를 보내면 지운다 */
  memo?: string;
  noteStatus?: StockEventNoteStatus;
  /** 화면에서 본 값. 그 사이 바뀐 작업메모를 덮거나 완료하지 않게 한다 */
  seenMemo: string | null;
  seenNoteStatus: StockEventNoteStatus;
}

export interface StockEventEditsQuery {
  kind: 'edit' | 'delete';
  /** 고친 날. 없으면 전체 기간 */
  from?: string;
  to?: string;
  search?: string;
  page: number;
  limit?: number;
}

export interface StockEventEditSideDto {
  warehouseId: string | null;
  warehouseName: string | null;
  supplierId: string | null;
  supplierName: string | null;
  quantity: number;
  /** 고치기 전 창고의 재고. 모르면 null */
  stockQty: number | null;
  /** 원가 권한이 없으면 키가 없다 */
  unitCost?: number | null;
}

export type StockEventEditRowDto = {
  id: string;
  eventId: string;
  work: string;
  actorId: string | null;
  createdAt: string;
  occurredAt: string;
  /** 구분에 없는 옛 기록은 null */
  type: StockEventType | null;
  groupName: string | null;
  skuName: string;
  before: StockEventEditSideDto;
  after: StockEventEditSideDto;
};

export interface StockEventEditsResponseDto {
  data: StockEventEditRowDto[];
  total: number;
}

export interface StockHistoryQuery {
  skuId: string;
  warehouseId?: string;
  startDate?: string;
  endDate?: string;
  page?: number;
  limit?: number;
}

export interface SkuQuery {
  id?: string;
  /** SKU명 일부·SKU 코드·바코드(기본·보조) 중 하나와 맞으면 찾는 검색어 */
  q?: string;
  code?: string;
  barcode?: string;
  name?: string;
  supplierName?: string;
  groupId?: string;
  holderId?: string;
  limit?: number;
  offset?: number;
}

export interface WarehousesResponseDto {
  data: WarehouseDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface LocationsResponseDto {
  data: LocationDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface InboundsResponseDto {
  data: InboundReceiptDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

// ===== 자동재고매칭 관련 타입들 =====
// 상품구분 타입
export type ProductType = '일반상품' | '세트상품';

// 재고소유 타입
export type StockOwnerType = '자사' | '위탁' | '직송';

// 공급처 정보
export interface SupplierContactDto {
  phone: string | null;
  fax: string | null;
  email: string | null;
}

export interface SupplierAddressDto {
  zipcode: string | null;
  address1: string | null;
  address2: string | null;
}

export interface SupplierBusinessInfoDto {
  businessRegNo: string | null;
  businessType: string | null;
  ceoName: string | null;
}

export interface SupplierPurchaseSettingsDto {
  isDirectDelivery: boolean | null;
  orderCutoffTime: string | null;
}

export interface SupplierPaymentInfoDto {
  bankName: string | null;
  bankAccountNo: string | null;
  bankAccountHolder: string | null;
  paymentMethod: string | null;
}

export interface SupplierCategoryInfoDto {
  id: string;
  name: string;
  description: string | null;
}

export interface SupplierDto {
  id: string;
  name: string;
  contact: SupplierContactDto | null;
  address: SupplierAddressDto | null;
  businessInfo: SupplierBusinessInfoDto | null;
  purchaseSettings: SupplierPurchaseSettingsDto | null;
  paymentInfo: SupplierPaymentInfoDto | null;
  description: string | null;
  memo: string | null;
  purchaseManagerId: string | null;
  defaultWarehouseId: string | null;
  categories: SupplierCategoryInfoDto[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateSupplierRequest {
  name: string;
  phone?: string;
  fax?: string;
  email?: string;
  zipcode?: string;
  address1?: string;
  address2?: string;
  businessRegNo?: string;
  businessType?: string;
  ceoName?: string;
  isDirectDelivery?: boolean;
  orderCutoffTime?: string;
  bankName?: string;
  bankAccountNo?: string;
  bankAccountHolder?: string;
  paymentMethod?: string;
  description?: string;
  memo?: string;
  purchaseManagerId?: string;
  defaultWarehouseId?: string;
  categoryIds?: string[];
}

export type UpdateSupplierRequest = Partial<CreateSupplierRequest>;

export interface SupplierFiltersDto {
  search?: string;
  categoryId?: string;
  purchaseManagerId?: string;
  isDirectDelivery?: boolean;
  page?: number;
  limit?: number;
  offset?: number;
}

export interface SupplierListResponseDto {
  data: SupplierDto[];
  total: number;
  page: number;
  limit: number;
}

export interface FilterOptionDto {
  value: string;
  label: string;
}

export interface SupplierFilterOptionsResponseDto {
  categories: FilterOptionDto[];
  managers: FilterOptionDto[];
  searchTypes: FilterOptionDto[];
}

// 공급처 분류
export interface SupplierCategoryDto {
  id: string;
  name: string;
  description: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateSupplierCategoryRequest {
  name: string;
  description?: string;
}

export type UpdateSupplierCategoryRequest =
  Partial<CreateSupplierCategoryRequest>;

// 재고소유 정보
export interface HolderDto {
  id: string;
  name: string;
  isOurAsset: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface HolderSearchQuery {
  search?: string;
  isOurAsset?: boolean;
  page?: number;
  limit?: number;
}

export type HolderFiltersDto = HolderSearchQuery;

// 검색 응답 DTO
export interface HolderSearchResponseDto {
  data: HolderDto[];
  total: number;
  page: number;
  limit: number;
}

export type HolderListResponseDto = HolderSearchResponseDto;

export interface CreateHolderRequest {
  name: string;
  isOurAsset: boolean;
}

export type UpdateHolderRequest = Partial<CreateHolderRequest>;

// ===== 재고 예약 (Reservations) =====
export type ReservationTargetType = 'SHIPMENT_LINE';
export type ReservationStatus = 'confirmed' | 'released';

export interface ReservationDto {
  id: string;
  targetType: ReservationTargetType;
  targetId: string;
  skuId: string;
  warehouseId: string;
  quantity: number;
  status: ReservationStatus;
  /** 상자 줄 예약이면 그 줄의 출고주문 — 순위 창을 여는 대상. 줄이나 항목을 못 찾으면 null */
  fulfillmentOrderId: string | null;
  reason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReservationOrderCandidateDto {
  salesOrderId: string;
  displayOrderNo: string | null;
  channelOrderId: string;
  salesChannel: string;
  fulfillmentOrderId: string | null;
  fulfillmentStatus: string | null;
}

export interface ReservationOrderCandidatesResponseDto {
  items: ReservationOrderCandidateDto[];
  total: number;
  limit: number;
  offset: number;
}

export interface FulfillmentOrderReservationDto {
  reservationId: string;
  shipmentLineId: string;
  boxId: string;
  boxStatus: string;
  warehouseId: string;
  skuId: string;
  quantity: number;
  status: 'confirmed';
  countsTowardAvailability: true;
  attentionReasons: string[];
}

export interface FulfillmentOrderReservationsResponseDto {
  fulfillmentOrderId: string;
  fulfillmentStatus: string;
  items: FulfillmentOrderReservationDto[];
  total: number;
  limit: number;
  offset: number;
}

export interface ReservationSummaryTargetDto {
  targetType: string;
  targetId: string;
  quantity: number;
}

export interface ReservationSummaryDto {
  skuId: string;
  warehouseId: string;
  totalReserved: number;
  byTarget: ReservationSummaryTargetDto[];
}

// ===== 재고 실사 (Stocktaking) =====
export type StocktakingSessionStatus = 'draft' | 'in_progress' | 'completed';

export interface StocktakingSessionDto {
  id: string;
  warehouseId: string;
  sessionName: string;
  notes?: string | null;
  status: StocktakingSessionStatus;
  startedAt?: string | null;
  completedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StocktakingVarianceDto {
  lineId: string;
  locationCode: string | null;
  skuName: string;
  skuCode: string;
  expectedQuantity: number;
  countedQuantity: number | null;
  variance: number | null;
  discrepancyPercent: number;
}

export interface CreateStocktakingSessionRequest {
  warehouseId: string;
  sessionName: string;
  notes?: string;
}

export interface StartStocktakingSessionResponse {
  sessionId: string;
  status: 'in_progress';
  message: string;
}

export interface ScanLocationRequest {
  idempotencyKey: string;
  sessionId: string;
  locationBarcode: string;
}

export interface ScanLocationExpectedItem {
  lineId: string;
  lineRevision: number;
  countBaselineVersion: number | null;
  countedQuantity: number | null;
  skuId: string;
  skuName: string;
  skuCode: string;
  barcode: string | null;
  expectedQuantity: number;
}

export interface ScanLocationResponse {
  sessionRevision: number;
  locationId: string;
  locationCode: string;
  expectedItems: ScanLocationExpectedItem[];
}

export interface ScanProductRequest {
  idempotencyKey: string;
  sessionId: string;
  locationId: string;
  productBarcode: string;
  quantity?: number;
}

export interface ScanProductResponse {
  lineRevision: number;
  sessionRevision: number;
  countBaselineVersion: number;
  lineId: string;
  skuId: string;
  countedQuantity: number;
  expectedQuantity: number;
  variance: number;
}

export interface UpdateLineCountRequest {
  idempotencyKey: string;
  expectedRevision: number;
  countedQuantity: number;
  notes?: string;
}

export interface UpdateLineCountResponse {
  lineRevision: number;
  sessionRevision: number;
  countBaselineVersion: number;
  lineId: string;
  countedQuantity: number;
  expectedQuantity: number;
  variance: number;
}

export interface GenerateAdjustmentsRequest {
  lineIds?: string[];
}

export interface GenerateAdjustmentsResponse {
  sessionRevision: number;
  previewToken: string;
  preview: Array<{
    lineId: string;
    skuId: string;
    skuName?: string;
    skuCode?: string;
    locationCode?: string;
    locationId: string | null;
    countedQuantity: number;
    currentOnHand: number;
    delta: number;
    adjustmentType: 'INCREASE' | 'DECREASE';
  }>;
  adjustmentsCreated: number;
  eventsPosted: number;
  message: string;
  /** 완료하면 줄어드는 재고를 잡은 주문 예약을 놓는다 — 옛 서버는 보내지 않는다 */
  reservationImpact?: StocktakingReservationImpact[];
}

export interface StocktakingReservationImpact {
  skuId: string;
  /** 예약을 놓고 다시 재고를 기다리게 되는 주문 수와 수량 */
  orderCount: number;
  quantity: number;
  /** 출고 준비에 들어가 놓지 못하는 수량과 그 주문 */
  missingQty: number;
  heldBy: { orderNo: string | null; quantity: number }[];
}

export interface CompleteStocktakingSessionResponse {
  sessionId: string;
  status: 'completed';
  completedAt: string;
  summary: {
    totalLines: number;
    discrepanciesFound: number;
    adjustmentsApplied: number;
  };
  reservationImpact?: StocktakingReservationImpact[];
}

export interface CompleteStocktakingSessionRequest {
  idempotencyKey: string;
  previewToken: string;
}

export interface ResetStocktakingCountRequest {
  idempotencyKey: string;
  expectedRevision: number;
}

export interface ResetStocktakingCountResponse {
  lineId: string;
  countedQuantity: null;
  expectedQuantity: number;
  lineRevision: number;
  sessionRevision: number;
  countBaselineVersion: number;
}

export interface StocktakingSessionQuery {
  warehouseId?: string;
  status?: StocktakingSessionStatus;
  limit?: number;
  offset?: number;
}

export interface StocktakingSessionListResponse {
  sessions: StocktakingSessionDto[];
  total: number;
}

// ─── 발주 (Purchase Orders) ───────────────────────────────────────────────────

export type PurchaseOrderType = 'domestic' | 'foreign';
export type PurchaseOrderStatus =
  | 'created'
  | 'confirmed'
  | 'received'
  | 'cancelled';

export type PurchaseOrderLineStatus = 'requested' | 'ordered' | 'unavailable';

export interface PurchaseOrderLineDto {
  skuId: string;
  /** 요청 수량 — 실행이 덮어쓰지 않는다. 실제로 발주한 양은 orderedQty. */
  quantity: number;
  status: PurchaseOrderLineStatus;
  /** 실제로 발주한 수량. 아직 실행 전이거나 불가로 종결된 라인은 null. */
  orderedQty: number | null;
  unitPrice: number | null;
  /** 이 품목의 도착예정일. core 가 date 컬럼을 그대로 내보내므로 'YYYY-MM-DD' 다. */
  expectedArrival: string | null;
  /** 라인 실행(발주 또는 불가 종결)이 끝난 시각. ISO 문자열. */
  orderedAt: string | null;
  orderedBy: string | null;
  unavailableReason: string | null;
  receivedQty: number;
  outstandingQty: number;
  receivingProgress: ReceivingProgress | null;
  closedReason: string | null;
  closedAt: string | null;
  sku?: {
    name: string;
    barcode: string | null;
  };
}

export interface PurchaseOrderDto {
  id: string;
  type: PurchaseOrderType;
  supplierId: string | null;
  expectedArrival: string | null;
  status: PurchaseOrderStatus;
  createdAt: string;
  updatedAt: string;
  lines: PurchaseOrderLineDto[];
  supplier?: {
    id: string;
    name: string;
  };
  /** 검수 차이 요약. 차이가 없거나 옛 서버면 null·없음. */
  discrepancySummary?: PurchaseOrderDiscrepancySummaryDto | null;
}

export interface PurchaseOrderDiscrepancySummaryDto {
  inspectionCount: number;
  discrepancyCount: number;
  shortQty: number;
  overQty: number;
  /** 발주처에 전달 표시가 안 된, 차이 있는 검수 수 */
  unnotifiedCount: number;
  lastInspectedAt: string;
  /** 품목마다 그 품목을 마지막으로 센 검수의 차이. 부족·초과 수량과 건수도 이것으로 셌다 */
  current: PurchaseOrderCurrentDiscrepancyDto[];
}

export interface PurchaseOrderCurrentDiscrepancyDto {
  skuId: string;
  kind: DiscrepancyKind;
  reason: InspectionReason;
  quantity: number;
}

export type DiscrepancyKind = 'short' | 'over';

export type InspectionReason =
  | 'not_arrived'
  | 'later'
  | 'damaged'
  | 'extra'
  | 'wrong_item';

export interface PurchaseOrderInspectionDiscrepancyDto {
  skuId: string;
  skuName: string;
  kind: DiscrepancyKind;
  reason: InspectionReason;
  quantity: number;
}

export interface PurchaseOrderInspectionDto {
  id: string;
  inspectedAt: string;
  inspectedBy: string | null;
  supplierNotifiedAt: string | null;
  supplierNotifiedBy: string | null;
  discrepancies: PurchaseOrderInspectionDiscrepancyDto[];
}

export interface PurchaseOrderListResponseDto {
  data: PurchaseOrderDto[];
  total: number;
}

export interface PurchaseOrderListFilters {
  status?: PurchaseOrderStatus;
  type?: PurchaseOrderType;
  /** 'true' 면 검수 차이가 있는 발주만 */
  hasDiscrepancy?: 'true';
  limit?: number;
  offset?: number;
}

export interface CreatePurchaseOrderLineRequest {
  skuId: string;
  quantity: number;
  unitPrice?: number;
}

export interface UpdatePurchaseOrderLineRequest extends CreatePurchaseOrderLineRequest {
  expectedArrival?: string;
}

export interface CreatePurchaseOrderRequest {
  type: PurchaseOrderType;
  supplierId: string;
  expectedArrival?: string;
  destinationWarehouseId: string;
  lines: CreatePurchaseOrderLineRequest[];
}

export interface UpdatePurchaseOrderLinesRequest {
  lines: UpdatePurchaseOrderLineRequest[];
}

export interface OrderPurchaseOrderLineRequest {
  orderedQty: number;
  unitPrice?: number;
  /** 'YYYY-MM-DD'. core 가 @Validate(IsCalendarDateConstraint) 로 형식을 강제한다. */
  expectedArrival?: string;
}

export interface MarkLineUnavailableRequest {
  /** 품절·단종 등. 최대 500자. */
  reason?: string;
}

export interface CancelPurchaseOrderRequest {
  /** 취소 사유. 필수, 최대 500자. */
  reason: string;
}

export type ReceivingProgress = 'awaiting' | 'received' | 'short_closed';

export interface ReceivePurchaseOrderLineRequest {
  skuId: string;
  quantity: number;
  memo?: string;
}

export interface ReceivePurchaseOrderRequest {
  warehouseId: string;
  locationId?: string;
  lines: ReceivePurchaseOrderLineRequest[];
}

export interface PurchaseOrderReceiptLineResultDto {
  receiptLineId: string;
  skuId: string;
  quantity: number;
}

export interface PurchaseOrderReceiptResponseDto {
  receiptId: string;
  poId: string;
  lines: PurchaseOrderReceiptLineResultDto[];
}

export interface CancelPurchaseOrderReceiptLineRequest {
  receiptLineId: string;
  /** 비우면 손대지 않은 줄 전체를 취소한다 */
  quantity?: number;
  /** 보내면 그 뒤에 누가 고친 기록은 취소하지 않는다 */
  lastEditId?: string | null;
  /** 창을 열 때 본 창고. 그 사이 다른 창고로 옮겨졌으면 거절된다 */
  expectedWarehouseId?: string;
}

export interface PurchaseOrderReceiptCancelResponseDto {
  poId: string;
  skuId: string;
  quantity: number;
  receiptLineId: string;
}

export interface ShortClosePurchaseOrderLineRequest {
  reason: string;
}

export interface UpdatePurchaseOrderLineExpectedArrivalRequest {
  expectedArrival: string | null;
}

export interface AddToCartRequest {
  skuId: string;
  quantity: number;
  type: PurchaseOrderType;
  supplierId?: string;
}

export interface UpdateCartItemRequest {
  quantity: number;
  supplierId?: string;
}

export interface CreatePurchaseOrderFromCartRequest {
  cartItemIds: string[];
  supplierId: string;
  expectedArrival?: string;
  destinationWarehouseId: string;
}

export interface CartItemDto {
  id: string;
  skuId: string;
  quantity: number;
  type: PurchaseOrderType;
  supplier: {
    id: string;
    name: string;
  } | null;
  createdAt: string;
  updatedAt: string;
  sku: {
    name: string;
    barcode: string | null;
  };
}

// ===== 보충 제안 (replenishment, #743) =====

export type SuggestionActionFilter = 'purchase' | 'transfer' | 'all';
export type SuggestionFlag =
  | 'default_lead_time'
  | 'supplier_unknown'
  | 'low_confidence';

export interface SuggestionSupplierDto {
  id: string;
  name: string;
}
export interface SuggestionDemandDto {
  dailyMean: number;
  dailyStd: number;
}

export interface CompanyAxisDto {
  onHand: number;
  inTransfer: number;
  onOrder: number;
  inboundShipment: number;
  reserved: number;
  position: number;
  safetyStock: number;
  reorderPoint: number;
  targetLevel: number;
  leadTimeDays: number;
}
export interface SellableAxisDto {
  warehouseId: string;
  onHand: number;
  reserved: number;
  inTransit: number;
  onOrderDirect: number;
  inboundShipment: number;
  position: number;
  safetyStock: number;
  reorderPoint: number;
  targetLevel: number;
  leadTimeDays: number;
  daysOfCover: number | null;
}
export interface TransferLineSuggestionDto {
  fromLocationId: string;
  quantity: number;
}
export type SuggestionActionDto =
  | {
      type: 'purchase';
      qty: number;
      supplierId: string | null;
      sourceWarehouseId: string | null;
    }
  | {
      type: 'transfer';
      qty: number;
      fromWarehouseId: string;
      toWarehouseId: string;
      lines: TransferLineSuggestionDto[];
    };

export interface ReplenishmentSuggestionRowDto {
  skuId: string;
  skuCode: string;
  skuName: string;
  supplier: SuggestionSupplierDto | null;
  pattern:
    | 'smooth'
    | 'intermittent'
    | 'erratic'
    | 'lumpy'
    | 'insufficient'
    | 'none';
  grade: 'A' | 'B' | 'C';
  confidence: 'normal' | 'low';
  demand: SuggestionDemandDto;
  company: CompanyAxisDto;
  sellable: SellableAxisDto;
  actions: SuggestionActionDto[];
  flags: SuggestionFlag[];
  legacyReorderPoint: number;
}
export interface ReplenishmentSuggestionListDto {
  items: ReplenishmentSuggestionRowDto[];
  evaluated: number;
  total: number;
}

export type DemandPattern =
  | 'smooth'
  | 'intermittent'
  | 'erratic'
  | 'lumpy'
  | 'insufficient'
  | 'none';
export type DemandGrade = 'A' | 'B' | 'C';
/** SourcedNumberDto.source 전체 값 집합(core `SourcedNumberDto` 실물). */
export type ParameterSource =
  | 'override'
  | 'grade'
  | 'observation'
  | 'supplier_rule'
  | 'route_rule'
  | 'global_default';
/**
 * ResolvedSegmentDto.source 값 집합(core 실물) — `ParameterSource` 의 부분집합이다.
 * `override` · `grade` 는 α(SourcedNumberDto) 전용이라 리드타임 세그먼트엔 도달 불가.
 */
export type SegmentSource =
  | 'observation'
  | 'supplier_rule'
  | 'route_rule'
  | 'global_default';

/**
 * core 응답의 손수 유지하는 미러. 서버는 `dailyMean90` 도 주지만 **일부러 뺐다** — 어느 화면도
 * 그리지 않는다. 「서버가 안 준다」로 오해하지 말 것. 필요해지면 그때 더한다.
 */
export interface SkuDemandProfileDto {
  pattern: DemandPattern;
  grade: DemandGrade;
  adi: number | null;
  cv2: number | null;
  dailyMean: number;
  dailyStd: number;
  sizeMean: number | null;
  sizeStd: number | null;
  intervalMean: number | null;
  historyDays: number;
  demandEvents: number;
  classificationFrom: string;
  classificationTo: string;
  paramFrom: string;
  paramTo: string;
  computedAt: string;
}
export interface SourcedNumberDto {
  value: number;
  source: ParameterSource;
}
export interface ResolvedSegmentDto {
  meanDays: number;
  stdDays: number;
  source: SegmentSource;
}
/**
 * core 응답의 손수 유지하는 미러. 서버는 `usesDefaultLeadTime` 도 주지만 **일부러 뺐다** —
 * 행의 `default_lead_time` 플래그와 같은 내용이라 드로어가 두 번 그릴 이유가 없다.
 * 「서버가 안 준다」로 오해하지 말 것.
 */
export interface EffectiveParametersDto {
  excluded: boolean;
  alpha: SourcedNumberDto;
  l1: ResolvedSegmentDto;
  /** R1(i): 경로 규칙·관측이 없어도 전역 이동 기본으로 떨어지므로 null 이 아니다(core 실물). */
  l2: ResolvedSegmentDto;
  coverDays: SourcedNumberDto;
  transferCoverDays: SourcedNumberDto;
  overrideSafetyStock: number | null;
}
export interface ReplenishmentSkuDetailDto extends ReplenishmentSuggestionRowDto {
  /** 야간 배치가 아직 안 돌았으면 null */
  profile: SkuDemandProfileDto | null;
  parameters: EffectiveParametersDto;
}

// ===== 보충 규칙 (#743 B) =====
export interface ReplenishmentSettingsDto {
  key: string;
  adiThreshold: number;
  cv2Threshold: number;
  classificationWindowDays: number;
  paramWindowDaysFrequent: number;
  paramWindowDaysSparse: number;
  minDemandEvents: number;
  minLeadTimeObservations: number;
  leadTimeWindowDays: number;
  gradeACut: number;
  gradeBCut: number;
  demandCoreSince: string | null;
  demandRecomputeDays: number;
  consolidationBufferDays: number;
  defaultLeadTimeDays: number;
  defaultLeadTimeStdDays: number | null;
  defaultTransferLeadTimeDays: number;
  defaultTransferLeadTimeStdDays: number | null;
  defaultLeadTimeCv: number;
  defaultCoverDays: number;
  defaultTransferCoverDays: number;
  updatedAt: string;
}
export type UpdateReplenishmentSettingsDto = Partial<
  Omit<ReplenishmentSettingsDto, 'key' | 'updatedAt'>
>;
export interface GradeRuleDto {
  grade: DemandGrade;
  alpha: number;
}
export interface GradeRulesDto {
  items: GradeRuleDto[];
}
export interface LeadTimeObservationDto {
  observations: number;
  meanDays: number;
  stdDays: number | null;
  windowFrom: string;
  windowTo: string;
}
export interface LeadTimeRuleDto {
  leadTimeDays: number;
  leadTimeStdDays: number | null;
  coverDays: number;
  updatedAt: string;
}
export interface UpsertLeadTimeRuleDto {
  leadTimeDays: number;
  leadTimeStdDays: number | null;
  coverDays: number;
}
export interface SupplierRuleRowDto {
  supplierId: string;
  supplierName: string;
  defaultWarehouseId: string | null;
  rule: LeadTimeRuleDto | null;
  observation: LeadTimeObservationDto | null;
}
export interface SupplierRulesListDto {
  items: SupplierRuleRowDto[];
}
export interface RouteRuleRowDto {
  fromWarehouseId: string;
  fromWarehouseName: string;
  toWarehouseId: string;
  toWarehouseName: string;
  rule: LeadTimeRuleDto | null;
  observation: LeadTimeObservationDto | null;
}
export interface RouteRulesListDto {
  items: RouteRuleRowDto[];
}
export type OverrideMode = 'auto' | 'excluded';
export interface SkuOverrideRowDto {
  skuId: string;
  skuCode: string;
  skuName: string;
  mode: OverrideMode;
  excludedUntil: string | null;
  safetyStock: number | null;
  alpha: number | null;
  memo: string | null;
  updatedAt: string;
}
export interface SkuOverridesListDto {
  items: SkuOverrideRowDto[];
}
export interface UpsertSkuOverrideDto {
  mode: OverrideMode;
  excludedUntil?: string | null;
  safetyStock?: number | null;
  alpha?: number | null;
  memo?: string | null;
}

// ===== 이동 지시서 생성 =====
export interface CreateTransferOrderLineRequest {
  skuId: string;
  fromLocationId: string;
  quantity: number;
}
export interface CreateTransferOrderRequest {
  fromWarehouseId: string;
  toWarehouseId: string;
  eta?: string;
  memo?: string;
  actorId?: string;
  lines: CreateTransferOrderLineRequest[];
}
export interface CreateTransferOrderResponseDto {
  transferOrderId: string;
}

// ===== 즉시 이동(Movement) =====

export interface MoveBatchLineDto {
  skuId: string;
  fromLocationId: string;
  toLocationId: string;
  quantity: number;
  memo?: string;
  rememberAsUsual?: boolean;
}

export interface MoveBatchRequestDto {
  warehouseId: string;
  occurredAt?: string;
  actorId?: string;
  memo?: string;
  lines: MoveBatchLineDto[];
}

export interface MovementJobLineDto {
  id: string;
  jobId: string;
  skuId: string;
  quantity: number;
  fromLocationId: string | null;
  toLocationId: string | null;
  eventId: string | null;
  memo: string | null;
  createdAt: string;
}

export interface MovementJobDto {
  id: string;
  warehouseId: string;
  occurredAt: string;
  totalQuantity: number;
  journalId: string | null;
  actorId: string | null;
  memo: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MovementJobWithLinesDto extends MovementJobDto {
  lines: MovementJobLineDto[];
}

export interface MovementWorkLogDto {
  id: string;
  type: string;
  timestamp: string;
  jobId: string | null;
  lineId: string | null;
  skuId: string | null;
  warehouseId: string | null;
  fromLocationId: string | null;
  toLocationId: string | null;
  quantity: number | null;
  eventId: string | null;
  reason: string | null;
}

export interface MovementHistoryResponseDto {
  logs: MovementWorkLogDto[];
  days: number;
  total: number;
}

export interface MovementHistoryQuery {
  skuId?: string;
  warehouseId?: string;
  days?: number;
}

// ===== 배송 프로필 (Delivery Profiles) =====

export type DeliveryProfileSourceType = 'direct' | 'in_house' | 'overseas';
export type FulfillmentMode = 'in_house' | '3pl';

export interface DeliveryProfileAddress {
  postalCode: string;
  roadAddress: string;
  detailAddress: string;
}

export interface DeliveryProfileDto {
  id: string;
  name: string;
  sourceType: DeliveryProfileSourceType;
  holderId: string | null;
  avgDeliveryDays: number | null;
  sender: { name: string; phone: string };
  originAddress: DeliveryProfileAddress;
  returnAddress: DeliveryProfileAddress & { phone?: string };
  carrierAccountRef: string | null;
  supportedFulfillmentModes: FulfillmentMode[];
  skuCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateDeliveryProfileDto {
  name: string;
  sourceType: DeliveryProfileSourceType;
  holderId?: string;
  avgDeliveryDays?: number;
  sender: { name: string; phone: string };
  originAddress: DeliveryProfileAddress;
  returnAddress: DeliveryProfileAddress & { phone?: string };
  carrierAccountRef: string;
  supportedFulfillmentModes: FulfillmentMode[];
}

// avgDeliveryDays 만 CreateDeliveryProfileDto 보다 넓다 — PATCH 는 null(지우기)을 허용한다.
export type UpdateDeliveryProfileDto = Partial<
  Omit<CreateDeliveryProfileDto, 'avgDeliveryDays' | 'holderId'>
> & {
  avgDeliveryDays?: number | null;
  /** null 이면 화주 연결을 푼다 */
  holderId?: string | null;
};

// ── SKU 실측 작업 (core inventory/sku-field-capture 응답/요청 미러) ──
export type FieldCaptureBarcodeStatus = 'scanned' | 'no_manufacturer' | 'none';

export interface FieldCaptureCompletionDto {
  barcodeStatus: FieldCaptureBarcodeStatus;
  lastWorkerLabel: string;
  lastCompletedAt: string;
}

export interface FieldCaptureSkuSummaryDto {
  skuId: string;
  code: string;
  name: string;
  imageUrl: string | null;
  completion: FieldCaptureCompletionDto | null;
}

export interface ShelfPositionDto {
  positionCode: string;
  skus: FieldCaptureSkuSummaryDto[];
}

export interface ReferencePhotoDto {
  id: string;
  fileId: string;
  sortOrder: number;
  takenByLabel: string;
  createdAt: string;
}

export interface BarcodeOwnerDto {
  skuId: string;
  code: string;
  name: string;
}

export interface FieldCaptureDetailCompletionDto extends FieldCaptureCompletionDto {
  scannedBarcode: string | null;
  barcodeConflict: BarcodeOwnerDto | null;
  allFacesConfirmed: boolean;
}

export interface FieldCaptureDetailDto {
  skuId: string;
  code: string;
  name: string;
  imageUrl: string | null;
  positionCode: string | null;
  packageWidthMm: number | null;
  packageLengthMm: number | null;
  packageHeightMm: number | null;
  packageWeightG: number | null;
  barcodes: string[];
  photos: ReferencePhotoDto[];
  completion: FieldCaptureDetailCompletionDto | null;
}

export interface WorkerProgressDto {
  workerId: string;
  workerLabel: string;
  today: number;
  total: number;
}

export interface MyTodayDto {
  today: number;
}

export interface MyCaptureItemDto {
  skuId: string;
  code: string;
  name: string;
  imageUrl: string | null;
  positionCode: string | null;
  completedAt: string;
  lastCompletedAt: string;
  lastWorkerLabel: string;
  packageWidthMm: number | null;
  packageLengthMm: number | null;
  packageHeightMm: number | null;
  barcodeStatus: FieldCaptureBarcodeStatus;
  canCancel: boolean;
  /** 이 상품의 실측 사진 파일 id, 찍은 순서대로 */
  photoFileIds: string[];
}

/** 작업 기록 조회 조건. from·to 는 KST 날짜(YYYY-MM-DD, 양끝 포함) */
export interface FieldCaptureListQuery {
  who: 'mine' | 'all';
  from?: string;
  to?: string;
  q?: string;
  offset?: number;
}

export interface MyCaptureItemsDto {
  items: MyCaptureItemDto[];
  total: number;
  nextOffset: number | null;
}

export interface FieldCapturePhotoDto {
  id: string;
  fileId: string;
  takenByLabel: string;
  createdAt: string;
  skuId: string;
  code: string;
  name: string;
  positionCode: string | null;
  packageWidthMm: number | null;
  packageLengthMm: number | null;
  packageHeightMm: number | null;
  packageWeightG: number | null;
}

/** 사진 모아보기 조건. from·to 는 찍은 날(KST, YYYY-MM-DD, 양끝 포함) */
export interface FieldCapturePhotoQuery {
  from?: string;
  to?: string;
  q?: string;
  /** 직전 응답의 nextCursor */
  before?: string;
}

export interface FieldCapturePhotosDto {
  photos: FieldCapturePhotoDto[];
  nextCursor: string | null;
}

export interface FieldCaptureProgressDto {
  remainingSkus: number;
  completedSkus: number;
  stickerNeededSkus: number;
  barcodeConflictSkus: number;
  workers: WorkerProgressDto[];
}

export interface RemainingRowDto {
  row: string;
  completed: number;
  remaining: number;
}

export interface RemainingItemDto {
  skuId: string;
  code: string;
  name: string;
  positionCode: string | null;
  /** 꼴이 다르거나 위치가 없으면 null */
  row: string | null;
  /** A-08 */
  shelf: string | null;
  qty: number;
}

export interface FieldCaptureRemainingDto {
  rows: RemainingRowDto[];
  items: RemainingItemDto[];
  excludedRows: string[];
}

export interface CompleteFieldCaptureRequest {
  packageWidthMm: number;
  packageLengthMm: number;
  packageHeightMm: number;
  packageWeightG: number;
  barcodeStatus: FieldCaptureBarcodeStatus;
  scannedBarcode?: string;
  allFacesConfirmed: true;
  /** 화면을 열 때 본 마지막 완료 시각(없었으면 null) — 그사이 다른 작업자가 저장했으면 409 */
  expectedLastCompletedAt?: string | null;
}

export type Sku3dModelDto = {
  id: string;
  skuId: string;
  version: number;
  glbFileId: string | null;
  status: Sku3dModelStatus;
  createdAt: string;
};

export type Sku3dModelStatus =
  | 'draft'
  | 'approved'
  | 'needs_revision'
  | 'needs_more_photos'
  | 'failed';

export type Sku3dModelVisibility = 'public' | 'private';

export type Sku3dModelUploadQuery = {
  q?: string;
  uploader?: string;
  visibility?: Sku3dModelVisibility;
  page?: number;
  limit?: number;
};

export type Sku3dModelUploadDto = {
  id: string;
  skuId: string;
  skuCode: string;
  skuName: string;
  version: number;
  status: Sku3dModelStatus;
  glbFileId: string | null;
  uploadedByLabel: string | null;
  createdAt: string;
};

export type Sku3dModelUploadListDto = {
  items: Sku3dModelUploadDto[];
  total: number;
};

export type Sku3dDimensionBasis = 'body' | 'package' | 'unknown';
export type Sku3dJobStatus =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled';
export type Sku3dReviewVerdict =
  | 'ready_for_review'
  | 'needs_revision'
  | 'needs_photos';

export type Sku3dWorkshopDto = {
  id: string;
  skuId: string;
  ownerId: string;
  ownerLabel: string;
  codexSessionId: string | null;
  dimensionBasis: Sku3dDimensionBasis;
  dimensionConfirmedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type MyWorkshopStatus =
  | 'making'
  | 'review'
  | 'failed'
  | 'public'
  | 'waiting';

/** 내 3D 작업실 목록 한 줄 */
export type MyWorkshopDto = {
  id: string;
  skuId: string;
  skuCode: string;
  skuName: string;
  photoFileId: string | null;
  status: MyWorkshopStatus;
  latestRevisionNumber: number | null;
  activeJobKind: 'create' | 'revise' | null;
  failedError: string | null;
  updatedAt: string;
};

export type Sku3dWorkshopJobDto = {
  id: string;
  workshopId: string;
  kind: 'create' | 'revise';
  status: Sku3dJobStatus;
  attempts: number;
  createdAt: string;
  startedAt: string | null;
};

export type Sku3dWorkshopReviewDto = {
  summary: string;
  verdict: Sku3dReviewVerdict;
  issues: {
    where: string;
    observed: string;
    expected: string;
    severity: 'error' | 'minor';
  }[];
  proposals: string[];
  autoFixes: string[];
  unseenFaces: string[];
  assumptions: string[];
  needsPhotos: string[];
  dimensionsUsed: {
    widthMm: number;
    lengthMm: number;
    heightMm: number;
    basis: string;
  };
};

export type Sku3dWorkshopRevisionDto = {
  id: string;
  number: number;
  glbSha256: string;
  glbBytes: number;
  files: {
    renders: string[];
    python: string | null;
    blend: string | null;
    plan: string | null;
  };
  review: Sku3dWorkshopReviewDto;
  createdAt: string;
  publishedAt: string | null;
};

export type Sku3dWorkshopDetailDto = {
  workshop: Sku3dWorkshopDto;
  sku: {
    id: string;
    code: string;
    name: string;
    packageWidthMm: number | null;
    packageLengthMm: number | null;
    packageHeightMm: number | null;
    packageWeightG: number | null;
    photos: { fileId: string; sortOrder: number }[];
  };
  activeJob: Sku3dWorkshopJobDto | null;
  /** 마지막 작업이 실패했으면 그 이유 */
  lastFailure: { error: string | null; finishedAt: string | null } | null;
  revisions: Sku3dWorkshopRevisionDto[];
  worker: { online: boolean; lastSeenAt: string | null };
  materialChanges: Sku3dMaterialChangesDto | null;
};

export type Sku3dMaterialChangesDto = {
  addedPhotos: string[];
  removedPhotos: string[];
  dimensions: {
    before: Sku3dMaterialDimensionsDto;
    after: Sku3dMaterialDimensionsDto;
  } | null;
};

export type Sku3dMaterialDimensionsDto = {
  packageWidthMm: number | null;
  packageLengthMm: number | null;
  packageHeightMm: number | null;
  packageWeightG: number | null;
  dimensionBasis: string;
};

export type Sku3dWorkshopEventDto = {
  seq: number;
  jobId: string | null;
  revisionId: string | null;
  type: 'user_message' | 'assistant_message' | 'progress' | 'status';
  authorLabel: string | null;
  body: string;
  createdAt: string;
};
