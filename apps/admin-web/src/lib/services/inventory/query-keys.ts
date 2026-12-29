// src/lib/services/inventory/query-keys.ts
// 재고 관련 쿼리 키 팩토리

import type {
  StockSummaryQuery,
  StockSummaryByGroupQuery,
  StockHistoryQuery,
  StockEventsQuery,
  StockEventEditsQuery,
  StocktakingSessionQuery,
  SupplierFiltersDto,
  HolderFiltersDto,
  LocationFiltersDto,
  PurchaseOrderListFilters,
  InboundReceiptsQuery,
  InboundWorkLogsQuery,
  InboundStatusQuery,
  MovementHistoryQuery,
} from '../../types/dto/inventory';
import type { InboundShipmentListFilter } from '../../types/dto/inbound-shipment';

/** 모든 SKU 의 재고 요약. 키 가운데에 SKU id 가 있어 앞부분만으로는 고를 수 없다 */
export const skuStockSummaries = {
  predicate: ({ queryKey }: { queryKey: readonly unknown[] }) =>
    queryKey[0] === 'skus' && queryKey[2] === 'stock-summary',
};

export const inventoryQueryKeys = {
  // 재고 관련
  stocks: ['stocks'] as const,
  stockSummary: (query?: StockSummaryQuery) =>
    ['stocks', 'summary', query] as const,
  stockSummarySuppliers: ['stocks', 'summary', 'suppliers'] as const,
  stockSummaryByGroup: (query?: StockSummaryByGroupQuery) =>
    ['stocks', 'summary', 'by-group', query] as const,
  unshippedOrders: (skuId: string, warehouseId: string) =>
    [
      'stocks',
      'sku',
      skuId,
      'warehouse',
      warehouseId,
      'unshipped-orders',
    ] as const,
  skuTotalStock: (sku: string) => ['stocks', 'sku', sku, 'total'] as const,
  skuWarehouseStock: (sku: string, warehouseId: string) =>
    ['stocks', 'sku', sku, 'warehouse', warehouseId] as const,
  stockHistory: (query: StockHistoryQuery) =>
    ['stocks', 'history', query] as const,
  stockEvents: (query: StockEventsQuery) =>
    ['stocks', 'events', query] as const,
  stockEvent: (eventId: string) =>
    ['stocks', 'events', 'detail', eventId] as const,
  stockEventEdits: (query: StockEventEditsQuery) =>
    ['stocks', 'event-edits', query] as const,
  stockValuationSummary: ['stocks', 'valuation', 'summary'] as const,
  stockValuationProducts: (query?: unknown) =>
    ['stocks', 'valuation', 'products', query] as const,

  // SKU 관련
  /** 무효화 전용 루트 — `skus()` 는 `['skus', undefined]` 라 목록·검색·상세 어느 키에도 안 맞는다. */
  skusRoot: ['skus'] as const,
  skus: (query?: any) => ['skus', query] as const,
  sku: (id: string) => ['skus', id] as const,
  skuList: (query: object) => ['skus', 'list', query] as const,
  skuSearch: (query: string, page: number, limit: number) =>
    ['skus', 'search', query, page, limit] as const,
  skuStockSummary: (sku: string) => ['skus', sku, 'stock-summary'] as const,

  // 창고 관련
  warehouses: ['warehouses'] as const,
  warehouse: (id: string) => ['warehouses', id] as const,
  warehouseStockSummary: (warehouseId: string) =>
    ['warehouses', warehouseId, 'stock-summary'] as const,

  // 배송 프로필 관련
  // 인자 없는 팩토리로 만들면 invalidate 가 undefined 키를 받아 조용히 무효가 된다 — 상수 배열로 둔다
  deliveryProfiles: ['delivery-profiles'] as const,

  // 입고 관련
  inbounds: ['inbounds'] as const,
  inboundLineState: (lineId: string, warehouseId: string) =>
    ['inbounds', 'line-state', lineId, warehouseId] as const,
  inbound: (id: string) => ['inbounds', id] as const,
  inboundItems: (inboundId: string) =>
    ['inbounds', inboundId, 'items'] as const,
  expectedArrivalsRoot: ['expected-arrivals'] as const,
  expectedArrivals: (warehouseId: string) =>
    ['expected-arrivals', warehouseId] as const,
  inboundReceipts: (query?: InboundReceiptsQuery) =>
    ['inbounds', 'receipts', query] as const,
  inboundWorkLogs: (query?: InboundWorkLogsQuery) =>
    ['inbounds', 'work-logs', query] as const,
  putawayPending: (warehouseId: string) =>
    ['inbounds', 'putaway-pending', warehouseId] as const,
  inboundStatus: (query?: InboundStatusQuery) =>
    ['inbounds', 'status', query] as const,

  // 검수 관련
  inspections: ['inspections'] as const,
  inspection: (id: string) => ['inspections', id] as const,

  // 이동 관련
  movements: ['movements'] as const,
  movement: (id: string) => ['movements', id] as const,

  // 통합 관련
  consolidations: ['consolidations'] as const,
  consolidation: (id: string) => ['consolidations', id] as const,

  // 공급처 관련
  /** 무효화 전용 루트(`skusRoot` 와 같은 이유). */
  suppliersRoot: ['suppliers'] as const,
  suppliers: (filters?: SupplierFiltersDto) => ['suppliers', filters] as const,
  supplierFilterOptions: () => ['suppliers', 'filter-options'] as const,
  supplier: (id: string) => ['suppliers', id] as const,

  // 공급처 분류 관련
  supplierCategories: () => ['supplier-categories'] as const,
  supplierCategory: (id: string) => ['supplier-categories', id] as const,

  // 재고소유 관련
  /** 무효화 전용 루트(`skusRoot` 와 같은 이유). */
  holdersRoot: ['holders'] as const,
  holders: (filters?: HolderFiltersDto) => ['holders', filters] as const,
  holderSearch: (
    query: string,
    isOurAsset?: boolean,
    page: number = 1,
    limit: number = 10
  ) => ['holders', 'search', query, isOurAsset, page, limit] as const,
  holder: (id: string) => ['holders', id] as const,

  // 로케이션 관련
  locations: (warehouseId: string, filters?: LocationFiltersDto) =>
    ['locations', warehouseId, filters] as const,
  labelQueue: ['label-queue'] as const,
  shelfExact: (warehouseId: string, code: string) =>
    ['locations', warehouseId, 'exact', code] as const,
  location: (id: string) => ['locations', 'detail', id] as const,
  locationColumns: (warehouseId: string, isActive?: boolean) =>
    ['locations', warehouseId, 'columns', isActive] as const,
  locationRacks: (
    warehouseId: string,
    columnName?: string,
    isActive?: boolean
  ) => ['locations', warehouseId, 'racks', columnName, isActive] as const,

  // SKU 그룹 관련
  skuGroups: ['inventory', 'sku-groups'] as const,
  skuGroup: (id: string) => ['inventory', 'sku-groups', id] as const,
  skuGroupMembers: (id: string) =>
    ['inventory', 'sku-groups', id, 'members'] as const,
  ungroupedSkus: (params?: { limit?: number; offset?: number }) =>
    ['inventory', 'sku-groups', 'ungrouped', params] as const,

  // 재고 예약 관련
  reservationsBySku: (skuId: string, warehouseId?: string) =>
    ['inventory', 'reservations', 'by-sku', skuId, warehouseId] as const,
  reservationOrderCandidates: (
    orderNo: string,
    limit: number,
    offset: number,
    sequence: number
  ) =>
    [
      'inventory',
      'reservations',
      'order-candidates',
      orderNo,
      limit,
      offset,
      sequence,
    ] as const,
  reservationsByFulfillmentOrder: (
    foId: string,
    limit: number,
    offset: number
  ) =>
    [
      'inventory',
      'reservations',
      'by-fulfillment-order',
      foId,
      limit,
      offset,
    ] as const,
  reservationSummary: (warehouseId: string) =>
    ['inventory', 'reservations', 'summary', warehouseId] as const,

  // 재고 실사 관련
  stocktakingSessions: (query?: StocktakingSessionQuery) =>
    ['inventory', 'stocktaking', 'sessions', query] as const,
  stocktakingSession: (id: string) =>
    ['inventory', 'stocktaking', 'sessions', id] as const,
  stocktakingVariances: (sessionId: string) =>
    ['inventory', 'stocktaking', 'sessions', sessionId, 'variances'] as const,

  // 발주 관련
  /**
   * 발주 쿼리 서브트리 전체. 무효화에 쓴다.
   *
   * `purchaseOrders()` 를 무효화 필터로 쓰면 안 된다 — 인자 없이 부르면
   * ['purchase-orders', undefined] 가 되고, TanStack Query 의 partialMatchKey 는
   * 접두사 일치가 아니라 위치별 비교라 typeof {} !== typeof undefined 에서 걸려
   * 필터가 실린 목록 쿼리를 하나도 못 잡는다(query-core 5.90.5 실측).
   */
  purchaseOrdersRoot: ['purchase-orders'] as const,
  purchaseOrders: (filters?: PurchaseOrderListFilters) =>
    ['purchase-orders', filters] as const,
  purchaseOrder: (id: string) => ['purchase-orders', id] as const,
  purchaseOrderInspections: (id: string) =>
    ['purchase-orders', id, 'inspections'] as const,
  purchaseOrderCart: () => ['purchase-orders', 'cart'] as const,

  // 보충 제안(replenishment) 관련
  replenishmentSuggestions: (action: string, limit?: number) =>
    ['replenishment', 'suggestions', action, limit ?? null] as const,
  replenishmentSku: (skuId: string) => ['replenishment', 'sku', skuId] as const,

  // 보충 규칙(#743 B) — 별도 루트. 카트 담기의 ['replenishment'] 무효화에 휩쓸리지 않게.
  replenishmentRulesRoot: ['replenishment-rules'] as const,
  replenishmentSettings: () => ['replenishment-rules', 'settings'] as const,
  replenishmentGrades: () => ['replenishment-rules', 'grades'] as const,
  replenishmentSupplierRules: () =>
    ['replenishment-rules', 'suppliers'] as const,
  replenishmentRouteRules: () => ['replenishment-rules', 'routes'] as const,
  replenishmentSkuOverrides: (q: string) =>
    ['replenishment-rules', 'skus', q] as const,

  // 즉시 이동(Movement) 관련
  movementJob: (jobId: string) =>
    ['inventory', 'movement', 'jobs', jobId] as const,
  movementHistory: (query?: MovementHistoryQuery) =>
    ['inventory', 'movement', 'history', query] as const,

  // 선적 입고
  inboundShipmentsRoot: ['inbound-shipments'] as const,
  inboundShipments: (filter?: InboundShipmentListFilter) =>
    ['inbound-shipments', 'list', filter] as const,
  inboundShipment: (id: string) => ['inbound-shipments', 'detail', id] as const,
  inboundShipmentBox: (id: string, boxId: string) =>
    ['inbound-shipments', 'detail', id, 'box', boxId] as const,
} as const;
