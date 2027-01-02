// src/lib/services/inventory/queries.ts
'use client';

import {
  keepPreviousData,
  useQuery,
  type NetworkMode,
} from '@tanstack/react-query';
import { inventoryQueryKeys } from './query-keys';
import {
  stockValuationClient,
  type StockValuationProductsQuery,
} from '../../api/domains/inventory/stock-valuation.client';
import { stocksClient } from '../../api/domains/inventory/stocks.client';
import { skusClient } from '../../api/domains/inventory/skus.client';
import { skuGroupsClient } from '../../api/domains/inventory/sku-groups.client';
import { warehousesClient } from '../../api/domains/inventory/warehouses.client';
import { deliveryProfilesClient } from '../../api/domains/inventory/delivery-profiles.client';
import { reservationsClient } from '../../api/domains/inventory/reservations.client';
import { stocktakingClient } from '../../api/domains/inventory/stocktaking.client';
import { suppliersClient } from '../../api/domains/inventory/suppliers.client';
import { supplierCategoriesClient } from '../../api/domains/inventory/supplier-categories.client';
import { holdersClient } from '../../api/domains/inventory/holders.client';
import { locationsClient } from '../../api/domains/inventory/locations.client';
import { purchaseOrdersClient } from '../../api/domains/inventory/purchase-orders.client';
import { inboundClient } from '../../api/domains/inventory/inbound.client';
import { expectedArrivalsClient } from '../../api/domains/inventory/expected-arrivals.client';
import { movementClient } from '../../api/domains/inventory/movement.client';
import { replenishmentClient } from '../../api/domains/inventory/replenishment.client';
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
  PutawayPendingItemDto,
  SuggestionActionFilter,
} from '../../types/dto/inventory';

type ReadOptions = {
  refetchOnMount?: 'always';
  networkMode?: NetworkMode;
  retry?: false;
};

export const useStockValuationSummary = () => {
  return useQuery({
    queryKey: inventoryQueryKeys.stockValuationSummary,
    queryFn: () => stockValuationClient.getSummary(),
    staleTime: 60_000,
  });
};

export const useStockValuationProducts = (
  query: StockValuationProductsQuery = {},
  options?: { enabled?: boolean }
) => {
  return useQuery({
    queryKey: inventoryQueryKeys.stockValuationProducts(query),
    queryFn: () => stockValuationClient.getProducts(query),
    staleTime: 60_000,
    placeholderData: keepPreviousData,
    enabled: options?.enabled ?? true,
  });
};

export const useStocks = (query = {}) => {
  return useQuery({
    queryKey: [inventoryQueryKeys.stocks, query],
    queryFn: () => stocksClient.getStocks(query),
  });
};

export const useStockSummary = (query: StockSummaryQuery = {}) => {
  return useQuery({
    queryKey: inventoryQueryKeys.stockSummary(query),
    queryFn: () => stocksClient.getStockSummary(query),
  });
};

export const useStockSummaryByGroup = (
  query: StockSummaryByGroupQuery = {},
  options?: { enabled?: boolean }
) => {
  return useQuery({
    queryKey: inventoryQueryKeys.stockSummaryByGroup(query),
    queryFn: () => stocksClient.getStockSummaryByGroup(query),
    placeholderData: keepPreviousData,
    enabled: options?.enabled ?? true,
  });
};

export const useStockSummarySuppliers = (options?: { enabled?: boolean }) => {
  return useQuery({
    ...options,
    queryKey: inventoryQueryKeys.stockSummarySuppliers,
    queryFn: () => stocksClient.getStockSummarySuppliers(),
  });
};

export const useUnshippedOrders = (
  skuId: string,
  warehouseId: string,
  options?: ReadOptions
) => {
  return useQuery({
    ...options,
    queryKey: inventoryQueryKeys.unshippedOrders(skuId, warehouseId),
    queryFn: () => stocksClient.getUnshippedOrders(skuId, warehouseId),
    enabled: !!skuId && !!warehouseId,
  });
};

export const useSkuTotalStock = (skuId: string) => {
  return useQuery({
    queryKey: inventoryQueryKeys.skuTotalStock(skuId),
    queryFn: () => stocksClient.getSkuTotalStock(skuId),
    enabled: !!skuId,
  });
};

export const useSkuWarehouseStock = (skuId: string, warehouseId: string) => {
  return useQuery({
    queryKey: inventoryQueryKeys.skuWarehouseStock(skuId, warehouseId),
    queryFn: () => stocksClient.getSkuWarehouseStock(skuId, warehouseId),
    enabled: !!skuId && !!warehouseId,
  });
};

export const useStockHistory = (query: StockHistoryQuery) => {
  return useQuery({
    queryKey: inventoryQueryKeys.stockHistory(query),
    queryFn: () => stocksClient.getStockHistory(query),
    enabled: !!query.skuId,
  });
};

export const useStockEvents = (
  query: StockEventsQuery,
  options?: { enabled?: boolean }
) => {
  return useQuery({
    queryKey: inventoryQueryKeys.stockEvents(query),
    queryFn: () => stocksClient.getStockEvents(query),
    placeholderData: keepPreviousData,
    enabled: options?.enabled ?? true,
    staleTime: 0,
  });
};

export const useStockEvent = (eventId: string | null) => {
  return useQuery({
    queryKey: inventoryQueryKeys.stockEvent(eventId ?? ''),
    queryFn: () => stocksClient.getStockEvent(eventId ?? ''),
    enabled: !!eventId,
    staleTime: 0,
  });
};

export const useStockEventEdits = (
  query: StockEventEditsQuery,
  options?: { enabled?: boolean }
) => {
  return useQuery({
    queryKey: inventoryQueryKeys.stockEventEdits(query),
    queryFn: () => stocksClient.getStockEventEdits(query),
    placeholderData: keepPreviousData,
    enabled: options?.enabled ?? true,
    staleTime: 0,
  });
};

// SKU 관련 쿼리
export const useSkus = (query?: Parameters<typeof skusClient.getSkus>[0]) => {
  return useQuery({
    queryKey: inventoryQueryKeys.skus(query),
    queryFn: () => skusClient.getSkus(query),
    staleTime: 2 * 60 * 1000,
  });
};

/**
 * SKU 목록 화면용 — 서버 페이징과 total 이 있는 search/advanced 를 쓴다.
 * GET /inventory/skus 는 total 없이 한 쪽(최대 200건)만 준다.
 */
export const useSkuList = (
  query: Parameters<typeof skusClient.searchAdvanced>[0],
  options?: ReadOptions
) => {
  return useQuery({
    ...options,
    queryKey: inventoryQueryKeys.skuList(query),
    queryFn: () => skusClient.searchAdvanced(query),
    staleTime: 2 * 60 * 1000,
  });
};

/** SKU 이름/코드 통합 검색. 검색어가 비어 있으면 요청하지 않는다. */
export const useSkuSearch = (searchQuery: string, page = 1, limit = 10) => {
  return useQuery({
    queryKey: inventoryQueryKeys.skuSearch(searchQuery, page, limit),
    queryFn: () =>
      skusClient.searchAdvanced({
        search: searchQuery,
        limit,
        offset: (page - 1) * limit,
      }),
    enabled: !!searchQuery && searchQuery.length > 0,
    staleTime: 2 * 60 * 1000,
  });
};

export const useSku = (id: string, options?: ReadOptions) => {
  return useQuery({
    ...options,
    queryKey: inventoryQueryKeys.sku(id),
    queryFn: () => skusClient.getSku(id),
    enabled: !!id,
  });
};

export const useSkuStockSummary = (skuId: string) => {
  return useQuery({
    queryKey: inventoryQueryKeys.skuStockSummary(skuId),
    queryFn: () => skusClient.getSkuStockSummary(skuId),
    enabled: !!skuId,
  });
};

export const useSkusByIds = (ids: string[]) => {
  return useQuery({
    queryKey: ['skus', 'by-ids', ids],
    queryFn: () => Promise.resolve([]),
    enabled: ids.length > 0,
  });
};

// SKU 그룹 관련 쿼리
export const useSkuGroups = () => {
  return useQuery({
    queryKey: inventoryQueryKeys.skuGroups,
    queryFn: () => skuGroupsClient.getSkuGroups(),
    staleTime: 5 * 60 * 1000,
  });
};

export const useSkuGroup = (id: string) => {
  return useQuery({
    queryKey: inventoryQueryKeys.skuGroup(id),
    queryFn: () => skuGroupsClient.getSkuGroup(id),
    enabled: !!id,
  });
};

export const useSkuGroupMembers = (id: string) => {
  return useQuery({
    queryKey: inventoryQueryKeys.skuGroupMembers(id),
    queryFn: () => skuGroupsClient.getSkuGroupMembers(id),
    enabled: !!id,
    staleTime: 0,
    refetchOnMount: 'always',
  });
};

export const useUngroupedSkus = (params?: {
  limit?: number;
  offset?: number;
}) => {
  return useQuery({
    queryKey: inventoryQueryKeys.ungroupedSkus(params),
    queryFn: () => skuGroupsClient.getUngroupedSkus(params),
  });
};

// 창고 관련 쿼리
export const useWarehouses = () => {
  return useQuery({
    queryKey: inventoryQueryKeys.warehouses,
    queryFn: () => warehousesClient.getWarehouses(),
    staleTime: 5 * 60 * 1000,
  });
};

export const useWarehouse = (id: string) => {
  return useQuery({
    queryKey: inventoryQueryKeys.warehouse(id),
    queryFn: () => warehousesClient.getWarehouse(id),
    enabled: !!id,
  });
};

export const useWarehouseStockSummary = (warehouseId: string) => {
  return useQuery({
    queryKey: inventoryQueryKeys.warehouseStockSummary(warehouseId),
    queryFn: () => warehousesClient.getWarehouseStockSummary(warehouseId),
    enabled: !!warehouseId,
  });
};

// 배송 프로필 관련 쿼리
export const useDeliveryProfiles = (options?: { enabled?: boolean }) => {
  return useQuery({
    queryKey: inventoryQueryKeys.deliveryProfiles,
    queryFn: () => deliveryProfilesClient.list(),
    enabled: options?.enabled ?? true,
    staleTime: 60 * 1000,
    // 다른 탭(배송 프로필 관리 화면)에서 새로 만든 프로필을 이 창이 즉시 보게 한다.
    // 전역 refetchOnWindowFocus:false 위에 이 훅만 되돌린다 — 목록이 작고 자주 안 바뀌어 비용이 싸다.
    refetchOnWindowFocus: true,
  });
};

// 입고 관련 쿼리
export const useExpectedArrivals = (warehouseId: string | undefined) => {
  return useQuery({
    queryKey: inventoryQueryKeys.expectedArrivals(warehouseId ?? ''),
    queryFn: () => expectedArrivalsClient.list(warehouseId ?? ''),
    enabled: !!warehouseId,
  });
};

export const useInboundReceipts = (query?: InboundReceiptsQuery) => {
  return useQuery({
    queryKey: inventoryQueryKeys.inboundReceipts(query),
    queryFn: ({ signal }) => inboundClient.receipts(query, signal),
    staleTime: 0,
  });
};

export const useInboundLineState = (
  lineId: string | null,
  warehouseId: string
) => {
  return useQuery({
    queryKey: inventoryQueryKeys.inboundLineState(lineId ?? '', warehouseId),
    queryFn: () => inboundClient.lines.state(lineId ?? '', warehouseId),
    enabled: !!lineId,
    staleTime: 0,
  });
};

export const useInboundWorkLogs = (query?: InboundWorkLogsQuery) => {
  return useQuery({
    queryKey: inventoryQueryKeys.inboundWorkLogs(query),
    queryFn: ({ signal }) => inboundClient.workLogs(query, signal),
    staleTime: 0,
  });
};

async function readPutawayPending(
  warehouseId: string,
  signal: AbortSignal
): Promise<PutawayPendingItemDto[]> {
  const items: PutawayPendingItemDto[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;

  do {
    const result = await inboundClient.putawayPending({ warehouseId, cursor });

    if (signal.aborted) throw new Error('읽기를 멈췄어요');

    items.push(...result.items);
    cursor = result.nextCursor ?? undefined;

    if (cursor && seen.has(cursor)) {
      throw new Error('목록이 끝나지 않아 다 읽지 못했어요');
    }

    if (cursor) seen.add(cursor);
  } while (cursor);

  return items;
}

export const usePutawayPending = (
  warehouseId: string,
  options?: { enabled?: boolean }
) => {
  return useQuery({
    queryKey: inventoryQueryKeys.putawayPending(warehouseId),
    queryFn: ({ signal }) => readPutawayPending(warehouseId, signal),
    enabled: !!warehouseId && (options?.enabled ?? true),
    staleTime: 0,
    retry: false,
  });
};

export const useInboundStatus = (query?: InboundStatusQuery) => {
  return useQuery({
    queryKey: inventoryQueryKeys.inboundStatus(query),
    queryFn: () => inboundClient.status(query),
  });
};

// 검수 관련 쿼리 (미구현 — Phase 4)
export const useInspections = () => {
  return useQuery({
    queryKey: inventoryQueryKeys.inspections,
    queryFn: () => Promise.resolve([]),
  });
};

export const useInspection = (id: string) => {
  return useQuery({
    queryKey: inventoryQueryKeys.inspection(id),
    queryFn: () => Promise.resolve({ id }),
    enabled: !!id,
  });
};

// 이동 관련 쿼리 (미구현 — Phase 4)
export const useMovements = () => {
  return useQuery({
    queryKey: inventoryQueryKeys.movements,
    queryFn: () => Promise.resolve([]),
  });
};

export const useMovement = (id: string) => {
  return useQuery({
    queryKey: inventoryQueryKeys.movement(id),
    queryFn: () => Promise.resolve({ id }),
    enabled: !!id,
  });
};

// 통합 관련 쿼리 (미구현 — Phase 4)
export const useConsolidations = () => {
  return useQuery({
    queryKey: inventoryQueryKeys.consolidations,
    queryFn: () => Promise.resolve([]),
  });
};

// 공급처 관련 쿼리
export const useSuppliers = (
  filters?: SupplierFiltersDto,
  options?: { enabled?: boolean }
) => {
  return useQuery({
    ...options,
    queryKey: inventoryQueryKeys.suppliers(filters),
    queryFn: () => suppliersClient.list(filters),
    staleTime: 5 * 60 * 1000,
  });
};

export const useSupplierFilterOptions = () => {
  return useQuery({
    queryKey: inventoryQueryKeys.supplierFilterOptions(),
    queryFn: () => suppliersClient.filterOptions(),
    staleTime: 10 * 60 * 1000,
  });
};

export const useSupplier = (id: string) => {
  return useQuery({
    queryKey: inventoryQueryKeys.supplier(id),
    queryFn: () => suppliersClient.get(id),
    enabled: !!id,
  });
};

// 공급처 분류 관련 쿼리
export const useSupplierCategories = () => {
  return useQuery({
    queryKey: inventoryQueryKeys.supplierCategories(),
    queryFn: () => supplierCategoriesClient.list(),
    staleTime: 10 * 60 * 1000,
  });
};

export const useSupplierCategory = (id: string) => {
  return useQuery({
    queryKey: inventoryQueryKeys.supplierCategory(id),
    queryFn: () => supplierCategoriesClient.get(id),
    enabled: !!id,
  });
};

// 재고소유 관련 쿼리
export const useHolders = (filters?: HolderFiltersDto) => {
  return useQuery({
    queryKey: inventoryQueryKeys.holders(filters),
    queryFn: () => holdersClient.list(filters),
    staleTime: 5 * 60 * 1000,
  });
};

export const useHolderSearch = (
  query: string,
  isOurAsset?: boolean,
  page = 1,
  limit = 10
) => {
  return useQuery({
    queryKey: inventoryQueryKeys.holderSearch(query, isOurAsset, page, limit),
    queryFn: () =>
      holdersClient.list({ search: query, isOurAsset, page, limit }),
    enabled: !!query && query.length > 0,
    staleTime: 2 * 60 * 1000,
  });
};

export const useHolder = (id: string) => {
  return useQuery({
    queryKey: inventoryQueryKeys.holder(id),
    queryFn: () => holdersClient.get(id),
    enabled: !!id,
  });
};

// 로케이션 관련 쿼리
export const useLocations = (
  warehouseId: string,
  filters?: LocationFiltersDto
) => {
  return useQuery({
    queryKey: inventoryQueryKeys.locations(warehouseId, filters),
    queryFn: () => locationsClient.list(warehouseId, filters),
    enabled: !!warehouseId,
  });
};

export const useLocation = (id: string) => {
  return useQuery({
    queryKey: inventoryQueryKeys.location(id),
    queryFn: () => locationsClient.get(id),
    enabled: !!id,
  });
};

export const useLocationColumns = (warehouseId: string, isActive?: boolean) => {
  return useQuery({
    queryKey: inventoryQueryKeys.locationColumns(warehouseId, isActive),
    queryFn: () => locationsClient.columns.list(warehouseId, isActive),
    enabled: !!warehouseId,
    staleTime: 2 * 60 * 1000,
  });
};

export const useLocationRacks = (
  warehouseId: string,
  columnName?: string,
  isActive?: boolean
) => {
  return useQuery({
    queryKey: inventoryQueryKeys.locationRacks(
      warehouseId,
      columnName,
      isActive
    ),
    queryFn: () =>
      locationsClient.racks.list(warehouseId, { columnName, isActive }),
    enabled: !!warehouseId,
    staleTime: 2 * 60 * 1000,
  });
};

// 재고 예약 관련 쿼리
export const useReservationsBySku = (skuId: string, warehouseId?: string) => {
  return useQuery({
    queryKey: inventoryQueryKeys.reservationsBySku(skuId, warehouseId),
    queryFn: () => reservationsClient.getReservationsBySku(skuId, warehouseId),
    enabled: !!skuId,
  });
};

export const useReservationOrderCandidates = (
  request: {
    orderNo: string;
    limit: number;
    offset: number;
    sequence: number;
  } | null,
  enabled: boolean
) => {
  return useQuery({
    queryKey: inventoryQueryKeys.reservationOrderCandidates(
      request?.orderNo ?? '',
      request?.limit ?? 10,
      request?.offset ?? 0,
      request?.sequence ?? 0
    ),
    queryFn: () =>
      reservationsClient.getOrderCandidates({
        orderNo: request!.orderNo,
        limit: request!.limit,
        offset: request!.offset,
      }),
    enabled: enabled && request !== null,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
};

export const useReservationsByFulfillmentOrder = (
  foId: string | null,
  page: { limit: number; offset: number },
  enabled: boolean
) => {
  return useQuery({
    queryKey: inventoryQueryKeys.reservationsByFulfillmentOrder(
      foId ?? '',
      page.limit,
      page.offset
    ),
    queryFn: () =>
      reservationsClient.getReservationsByFulfillmentOrder(foId!, page),
    enabled: enabled && !!foId,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
};

export const useReservationSummary = (warehouseId: string) => {
  return useQuery({
    queryKey: inventoryQueryKeys.reservationSummary(warehouseId),
    queryFn: () => reservationsClient.getReservationSummary(warehouseId),
    enabled: !!warehouseId,
  });
};

// 재고 실사 관련 쿼리
export const useStocktakingSessions = (query: StocktakingSessionQuery = {}) => {
  return useQuery({
    queryKey: inventoryQueryKeys.stocktakingSessions(query),
    queryFn: () => stocktakingClient.listSessions(query),
  });
};

export const useStocktakingVariances = (sessionId: string) => {
  return useQuery({
    queryKey: inventoryQueryKeys.stocktakingVariances(sessionId),
    queryFn: () => stocktakingClient.getVariances(sessionId),
    enabled: !!sessionId,
  });
};

// 발주 관련 쿼리
export const usePurchaseOrders = (filters?: PurchaseOrderListFilters) => {
  return useQuery({
    queryKey: inventoryQueryKeys.purchaseOrders(filters),
    queryFn: () => purchaseOrdersClient.list(filters),
    staleTime: 2 * 60 * 1000,
  });
};

export const usePurchaseOrder = (id: string) => {
  return useQuery({
    queryKey: inventoryQueryKeys.purchaseOrder(id),
    queryFn: () => purchaseOrdersClient.get(id),
    enabled: !!id,
  });
};

export const usePurchaseOrderInspections = (poId: string) => {
  return useQuery({
    queryKey: inventoryQueryKeys.purchaseOrderInspections(poId),
    queryFn: () => purchaseOrdersClient.inspections(poId),
    enabled: !!poId,
  });
};

export const usePurchaseOrderCart = () => {
  return useQuery({
    queryKey: inventoryQueryKeys.purchaseOrderCart(),
    queryFn: () => purchaseOrdersClient.cart.list(),
    staleTime: 30 * 1000,
  });
};

export const useReplenishmentSuggestions = (
  action: SuggestionActionFilter,
  limit?: number
) =>
  useQuery({
    queryKey: inventoryQueryKeys.replenishmentSuggestions(action, limit),
    queryFn: () => replenishmentClient.list(action, limit),
    staleTime: 60 * 1000,
  });

export const useReplenishmentSku = (skuId: string | null) =>
  useQuery({
    queryKey: inventoryQueryKeys.replenishmentSku(skuId ?? ''),
    queryFn: () => {
      if (!skuId) throw new Error('skuId is required');
      return replenishmentClient.getSku(skuId);
    },
    enabled: !!skuId,
  });

// ===== 보충 규칙(#743 B) =====

export const useReplenishmentSettings = () =>
  useQuery({
    queryKey: inventoryQueryKeys.replenishmentSettings(),
    queryFn: () => replenishmentClient.rules.getSettings(),
  });

export const useReplenishmentGrades = () =>
  useQuery({
    queryKey: inventoryQueryKeys.replenishmentGrades(),
    queryFn: () => replenishmentClient.rules.getGrades(),
  });

export const useReplenishmentSupplierRules = () =>
  useQuery({
    queryKey: inventoryQueryKeys.replenishmentSupplierRules(),
    queryFn: () => replenishmentClient.rules.getSuppliers(),
  });

export const useReplenishmentRouteRules = () =>
  useQuery({
    queryKey: inventoryQueryKeys.replenishmentRouteRules(),
    queryFn: () => replenishmentClient.rules.getRoutes(),
  });

export const useReplenishmentSkuOverrides = (q: string) =>
  useQuery({
    queryKey: inventoryQueryKeys.replenishmentSkuOverrides(q),
    queryFn: () => replenishmentClient.rules.getSkuOverrides(q || undefined),
    placeholderData: keepPreviousData,
  });

// ===== 즉시 이동(Movement) =====

export const useMovementJob = (jobId: string) => {
  return useQuery({
    queryKey: inventoryQueryKeys.movementJob(jobId),
    queryFn: () => movementClient.getMovementJob(jobId),
    enabled: !!jobId,
  });
};

export const useMovementHistory = (query: MovementHistoryQuery = {}) => {
  return useQuery({
    queryKey: inventoryQueryKeys.movementHistory(query),
    queryFn: () => movementClient.getMovementHistory(query),
    staleTime: 30 * 1000,
  });
};
