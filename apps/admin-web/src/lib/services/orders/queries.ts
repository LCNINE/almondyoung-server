// src/lib/services/orders/queries.ts
'use client';

import {
  useQuery,
  useMutation,
  useInfiniteQuery,
  useQueries,
  useQueryClient,
  keepPreviousData,
} from '@tanstack/react-query';
import { isUnfilteredPreparation, orderQueryKeys } from './query-keys';
import { orders } from '@/lib/api/domains';
import { normalizeDailyOrderStatus } from '@/lib/api/domains/orders/daily-status.shape';
import type {
  MatchingsQuery,
  VariantSkuLookupDto,
  OrderLinesQuery,
} from '@/lib/types/dto/orders';
import type {
  QualityMetricsQuery,
  ListFulfillmentsQuery,
  FulfillmentOrdersQuery,
  ShipmentConsolidationCandidateQuery,
  OutboundBatchV2,
  OutboundBatchV2ListQuery,
  SupplierQueueStage,
  OutboundPreparationSummary,
  OutboundPreparationCounts,
  OutboundPreparationSearch,
  ConsolidationBoardCount,
  PreparationBucket,
  AllocationTierTarget,
} from '@/lib/types/dto/fulfillment';
import type { DeliveryMessageQuery } from '@/lib/api/domains/orders/delivery-messages.client';
import type { OrderStepCountKey } from '@/lib/api/domains/orders/order-steps.client';
import type { PermissionRequirement } from '@/lib/auth/mutation-permission';

// 주문 관련 쿼리
export const useSalesOrders = (params?: any) => {
  return useQuery({
    queryKey: orderQueryKeys.ordersList(params),
    queryFn: () => orders.salesOrders.getSalesOrders(params),
  });
};

export const useSalesOrder = (id: string) => {
  return useQuery({
    queryKey: orderQueryKeys.order(id),
    queryFn: () => orders.salesOrders.getSalesOrder(id),
    enabled: !!id,
  });
};

export const useSalesOrderShipmentOperations = (
  orderId: string,
  options: { enabled?: boolean } = {}
) => {
  return useQuery({
    queryKey: orderQueryKeys.orderShipmentOperations(orderId),
    queryFn: () => orders.salesOrders.getSalesOrderShipmentOperations(orderId),
    enabled: !!orderId && (options.enabled ?? true),
  });
};

export const useSalesOrderItems = (orderId: string) => {
  return useQuery({
    queryKey: orderQueryKeys.orderItems(orderId),
    queryFn: () => Promise.resolve([]), // TODO: API 클라이언트에 메서드 추가 필요
    enabled: !!orderId,
  });
};

// ===== 출고 배치 관련 쿼리 (D2) =====

// 출고 준비 화면은 숫자를 보고 일하므로 들어올 때마다 다시 읽는다.
// 조건 없이 읽은 내역은 메뉴 배지 숫자도 그 값으로 맞춘다
export const useOutboundPreparationSummary = (
  warehouseId: string,
  enabled = true,
  refetchOnMount: boolean | 'always' = true,
  search: OutboundPreparationSearch = {}
) => {
  const queryClient = useQueryClient();

  return useQuery({
    queryKey: orderQueryKeys.outboundPreparationSummary(warehouseId, search),
    queryFn: async () => {
      const summary = await orders.outboundPreparation.summary(
        warehouseId,
        undefined,
        search
      );

      if (isUnfilteredPreparation(search)) {
        const countsKey = orderQueryKeys.outboundPreparationCounts(warehouseId);

        // 먼저 떠난 숫자 조회가 늦게 와서 이 값을 덮지 않게 한다
        await queryClient.cancelQueries({ queryKey: countsKey, exact: true });
        queryClient.setQueryData<OutboundPreparationCounts>(countsKey, {
          warehouseId,
          buckets: summary.buckets.map(({ bucket, count }) => ({
            bucket,
            count,
          })),
        });
      }

      return summary;
    },
    enabled: !!warehouseId && enabled,
    refetchOnMount,
  });
};

// 메뉴 배지 — 받는 분이 든 내역 대신 숫자만 받는다
export const useOutboundPreparationCounts = (
  warehouseId: string,
  options: { refetchInterval?: number } = {}
) =>
  useQuery({
    queryKey: orderQueryKeys.outboundPreparationCounts(warehouseId),
    meta: { menuCount: true },
    queryFn: () => orders.outboundPreparation.counts(warehouseId),
    enabled: !!warehouseId,
    refetchInterval: options.refetchInterval,
  });

export const useLoadMoreOutboundPreparation = (
  warehouseId: string,
  search: OutboundPreparationSearch = {}
) => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (bucket: PreparationBucket) => {
      const queryKey = orderQueryKeys.outboundPreparationSummary(
        warehouseId,
        search
      );
      const summary =
        queryClient.getQueryData<OutboundPreparationSummary>(queryKey);
      const current = summary?.buckets.find((entry) => entry.bucket === bucket);

      if (!current || current.shipments.length >= current.count) {
        return;
      }

      const page = await orders.outboundPreparation.summary(
        warehouseId,
        { bucket, offset: current.shipments.length },
        search
      );
      const next = page.buckets.find((entry) => entry.bucket === bucket);

      if (!next) {
        return;
      }

      const existingIds = new Set(
        current.shipments.map((shipment) => shipment.shipmentId)
      );

      queryClient.setQueryData<OutboundPreparationSummary>(
        queryKey,
        (latest) => {
          if (!latest || latest !== summary) {
            return latest;
          }

          return {
            ...latest,
            buckets: latest.buckets.map((entry) =>
              entry.bucket === bucket
                ? {
                    ...next,
                    shipments: [
                      ...current.shipments,
                      ...next.shipments.filter(
                        (shipment) => !existingIds.has(shipment.shipmentId)
                      ),
                    ],
                  }
                : entry
            ),
          };
        }
      );
    },
  });
};
useLoadMoreOutboundPreparation.permission = [
  'fulfillment.shipment.read',
] satisfies PermissionRequirement;

/** 송장에 찍힐 보내는 분 — 서버의 송장 조립 판정. 화면은 화주 이름이나 프로필 목록으로 추측하지 않는다 */
export const useWaybillSenderPreview = (
  shipmentIds: readonly string[],
  options: { enabled?: boolean } = {}
) => {
  return useQuery({
    queryKey: orderQueryKeys.waybillSenderPreview(shipmentIds),
    queryFn: () => orders.waybills.senderPreview(shipmentIds),
    enabled: shipmentIds.length > 0 && (options.enabled ?? true),
    staleTime: 0,
  });
};
useWaybillSenderPreview.permission = [
  'fulfillment.shipment.read',
] satisfies PermissionRequirement;

export const useOutboundBatchesV2 = (query: OutboundBatchV2ListQuery = {}) => {
  return useQuery({
    queryKey: orderQueryKeys.outboundBatchesV2(query),
    queryFn: () => orders.outboundBatches.listV2(query),
    placeholderData: keepPreviousData,
  });
};

/** 물류앱에서 막힌 상자가 보이는 동안 다시 읽는 간격 — 작업자가 다시 찍어 풀리면 화면에서도 곧 사라지게 */
export const SCAN_REJECTION_REFRESH_MS = 15_000;

// 막힌 작업 항목만 id 순으로 — 막힘과 무관한 항목 추가·순서 변화는 다르다고 보지 않는다
const scanRejectionsOf = (batch: OutboundBatchV2) =>
  JSON.stringify(
    batch.workItems
      .filter((item) => item.scanRejection)
      .map((item) => [item.id, item.scanRejection])
      .sort(([a], [b]) => String(a).localeCompare(String(b)))
  );

/**
 * 배치에 물류앱에서 막힌 상자가 있는 동안 배치를 따로 다시 읽어, 막힘 표시가 달라졌을 때만 배치 데이터를 바꾼다.
 * 배치 데이터를 바꿀 때마다 후보 조회(useOutboundBatchEligibleShipments, 키가 배치 조회 시각)가 다시 돌므로
 * 배치 쿼리 자체를 주기로 다시 읽지 않는다.
 */
export const useFollowBatchScanRejections = (
  id: string,
  batch: OutboundBatchV2 | undefined,
  batchUpdatedAt: number
) => {
  const queryClient = useQueryClient();
  const watching = !!batch?.workItems.some((item) => item.scanRejection);
  useQuery({
    // 배치를 새로 받을 때마다 새로 시작한다 — 첫 재조회는 받은 때로부터 한 간격 뒤
    queryKey: ['scan-rejection-follow', 'outbound-batch', id, batchUpdatedAt],
    queryFn: async () => {
      const startedAt = Date.now();
      const next = await orders.outboundBatches.getV2(id);
      const batchKey = orderQueryKeys.outboundBatchV2(id);
      const current = queryClient.getQueryState<OutboundBatchV2>(batchKey);
      // 읽는 사이 배치를 새로 받았으면 그쪽이 더 새롭다
      if (!current?.data || current.dataUpdatedAt >= startedAt)
        return startedAt;
      if (scanRejectionsOf(next) !== scanRejectionsOf(current.data))
        queryClient.setQueryData(batchKey, next);
      return startedAt;
    },
    enabled: !!id && watching && batchUpdatedAt > 0,
    initialData: batchUpdatedAt,
    initialDataUpdatedAt: batchUpdatedAt,
    refetchInterval: SCAN_REJECTION_REFRESH_MS,
    staleTime: SCAN_REJECTION_REFRESH_MS,
    gcTime: 0,
  });
};

export const useOutboundBatchV2 = (id: string) => {
  return useQuery({
    queryKey: orderQueryKeys.outboundBatchV2(id),
    queryFn: () => orders.outboundBatches.getV2(id),
    enabled: !!id,
  });
};

/** 쓰기 직후 배치를 확인할 때 — 진행 중이던 조회를 끊고 서버에서 새로 받는다 */
export const useLoadOutboundBatchV2 = () => {
  const queryClient = useQueryClient();

  return async (id: string) => {
    const queryKey = orderQueryKeys.outboundBatchV2(id);

    await queryClient.cancelQueries({ queryKey });

    return queryClient.fetchQuery({
      queryKey,
      queryFn: () => orders.outboundBatches.getV2(id),
      staleTime: 0,
    });
  };
};

/**
 * 배치에 넣을 수 있는 상자 후보. snapshotAt(그 배치를 받은 시각)을 키에 넣어 배치가 새로 들어올 때만 묻는다 —
 * 같은 시점의 후보는 다시 받지 않고, 그 전에 보낸 요청의 응답은 옛 키에만 남는다.
 * 새 응답이 오기 전까지는 같은 배치의 앞 후보를 보여 준다.
 */
export const useOutboundBatchEligibleShipments = (
  id: string,
  options?: { enabled?: boolean; snapshotAt?: number }
) => {
  return useQuery({
    queryKey: [
      ...orderQueryKeys.outboundBatchEligibleShipments(id),
      options?.snapshotAt ?? 0,
    ],
    queryFn: () => orders.outboundBatches.getEligibleShipments(id),
    enabled: !!id && (options?.enabled ?? true),
    staleTime: Infinity,
    refetchOnMount: false,
    refetchOnReconnect: false,
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2] === id ? previous : undefined,
  });
};

export const useOutboundBatchWorkItems = (id: string) => {
  return useQuery({
    queryKey: orderQueryKeys.outboundBatchWorkItems(id),
    queryFn: () => orders.outboundBatches.getWorkItems(id),
    enabled: !!id,
  });
};

// ===== 직배 운영 — 입점사 상자 (K3) =====

export const useSupplierQueue = (
  options: { enabled?: boolean; refetchInterval?: number } = {}
) => {
  return useQuery({
    queryKey: orderQueryKeys.directShipSupplierQueue,
    meta: { menuCount: true },
    queryFn: () => orders.directShip.getSupplierQueue(),
    enabled: options.enabled,
    refetchInterval: options.refetchInterval,
  });
};

/** 입점사를 고르지 않았으면(null) 부르지 않는다 — 키에 undefined 가 들어가지 않게 */
export const useSupplierShipments = (
  supplierId: string | null,
  stage: SupplierQueueStage
) => {
  return useQuery({
    queryKey: orderQueryKeys.directShipSupplierShipments(
      supplierId ?? '',
      stage
    ),
    queryFn: () =>
      orders.directShip.getSupplierShipments(supplierId ?? '', stage),
    enabled: !!supplierId,
  });
};

export const useSupplierHandoffs = (supplierId: string | null) => {
  return useQuery({
    queryKey: orderQueryKeys.directShipSupplierHandoffs(supplierId ?? ''),
    queryFn: () => orders.directShip.getSupplierHandoffs(supplierId ?? ''),
    enabled: !!supplierId,
  });
};

export const useDirectShipCancelNotices = () => {
  return useQuery({
    queryKey: orderQueryKeys.directShipCancelNotices,
    queryFn: () => orders.directShip.getCancelNotices(),
    // 화면의 행이 «알림 완료»·CSV 의 기준이다 — 오래된 목록으로 고르면 새로 생긴 취소를 놓친다
    staleTime: 0,
  });
};

// ===== 합포장 관련 쿼리 (D2) =====

export const useConsolidationCandidates = (warehouseId: string) => {
  return useQuery({
    queryKey: orderQueryKeys.consolidationCandidates(warehouseId),
    queryFn: () => orders.consolidation.getCandidates(warehouseId),
    enabled: !!warehouseId,
  });
};

export const useShipmentConsolidationCandidates = (
  query: ShipmentConsolidationCandidateQuery
) =>
  useQuery({
    queryKey: orderQueryKeys.shipmentConsolidationCandidates(query),
    queryFn: () => orders.consolidation.getShipmentCandidates(query),
    enabled: !!query.warehouseId,
  });

export const useConsolidationCandidatesV2 = useShipmentConsolidationCandidates;

// 보드를 읽으면 메뉴 배지 숫자도 그 값으로 맞춘다
export const useConsolidationBoard = (warehouseId: string) => {
  const queryClient = useQueryClient();

  return useQuery({
    queryKey: orderQueryKeys.consolidationBoard(warehouseId),
    queryFn: async () => {
      const board = await orders.consolidation.getBoard(warehouseId);
      const countKey = orderQueryKeys.consolidationBoardCount(warehouseId);

      await queryClient.cancelQueries({ queryKey: countKey, exact: true });
      queryClient.setQueryData<ConsolidationBoardCount>(countKey, {
        groupCount: board.groups.length,
      });

      return board;
    },
    enabled: !!warehouseId,
  });
};

export const useConsolidationBoardCount = (
  warehouseId: string,
  options: { refetchInterval?: number } = {}
) =>
  useQuery({
    queryKey: orderQueryKeys.consolidationBoardCount(warehouseId),
    meta: { menuCount: true },
    queryFn: () => orders.consolidation.getBoardCount(warehouseId),
    enabled: !!warehouseId,
    refetchInterval: options.refetchInterval,
  });

export const useDeliveryMessages = (query: DeliveryMessageQuery) =>
  useQuery({
    queryKey: orderQueryKeys.deliveryMessages(query),
    queryFn: () => orders.deliveryMessages.list(query),
  });

export const useHighlightPhrases = () =>
  useQuery({
    queryKey: orderQueryKeys.highlightPhrases,
    queryFn: () => orders.deliveryMessages.listPhrases(),
  });

export const useSellmateWaybillUploads = () =>
  useQuery({
    queryKey: orderQueryKeys.sellmateWaybillUploads,
    queryFn: () => orders.sellmateWaybills.uploads(),
  });

/** 주문의 업로드 송장(무효 포함)과 정정 이력 — 정정 창이 열려 있을 때만 읽는다 */
export const useSellmateOrderWaybills = (salesOrderId: string, enabled: boolean) =>
  useQuery({
    queryKey: ['sales-orders', 'sellmate-waybills', salesOrderId] as const,
    queryFn: () => orders.sellmateWaybills.orderWaybills(salesOrderId),
    enabled: enabled && !!salesOrderId,
  });

export const usePlannedShipments = (warehouseId: string) =>
  useQuery({
    queryKey: orderQueryKeys.plannedShipments(warehouseId),
    queryFn: () => orders.consolidation.getPlanned(warehouseId),
    enabled: !!warehouseId,
  });

export const useConsolidationOptions = (
  shipmentId: string,
  enabled: boolean
) => {
  return useQuery({
    queryKey: orderQueryKeys.consolidationOptions(shipmentId),
    queryFn: () => orders.consolidation.getOptions(shipmentId),
    enabled: enabled && !!shipmentId,
  });
};

export const useConsolidationProgress = (shipmentId: string) => {
  return useQuery({
    queryKey: orderQueryKeys.consolidationProgress(shipmentId),
    queryFn: () => orders.consolidation.getProgress(shipmentId),
    enabled: !!shipmentId,
    refetchInterval: (query) =>
      query.state.data?.status === 'pending' ? 15_000 : false,
  });
};

export const useConsolidationProgresses = (shipmentIds: string[]) => {
  const results = useQueries({
    queries: shipmentIds.map((id) => ({
      queryKey: orderQueryKeys.consolidationProgress(id),
      queryFn: () => orders.consolidation.getProgress(id),
    })),
  });

  return results.map((result) => result.data);
};

export const useConsolidationLive = (warehouseId: string) => {
  return useQuery({
    queryKey: orderQueryKeys.consolidationLive(warehouseId),
    queryFn: () => orders.consolidation.getLiveOpportunities(warehouseId),
    enabled: !!warehouseId,
  });
};

export const useConsolidationSavings = (
  warehouseId: string,
  days: number = 30
) => {
  return useQuery({
    queryKey: orderQueryKeys.consolidationSavings(warehouseId, days),
    queryFn: () => orders.consolidation.getSavingsProjection(warehouseId, days),
    enabled: !!warehouseId,
  });
};

export const useConsolidationRules = () => {
  return useQuery({
    queryKey: orderQueryKeys.consolidationRules,
    queryFn: () => orders.consolidation.getRules(),
  });
};

// ===== 위치 최적화 관련 쿼리 (D2) =====

export const useLocationOptimizationZones = () => {
  return useQuery({
    queryKey: orderQueryKeys.locationOptimizationZones,
    queryFn: () => orders.locationOptimization.getZones(),
  });
};

// 이행(출고주문) 관련 쿼리 — GET /fulfillments, GET /fulfillments/:id
export const useFulfillmentOrders = (
  query: FulfillmentOrdersQuery | ListFulfillmentsQuery = {}
) => {
  return useQuery({
    queryKey: orderQueryKeys.fulfillmentsList(query),
    queryFn: () =>
      orders.fulfillmentOrder.list(query as FulfillmentOrdersQuery),
    placeholderData: keepPreviousData,
  });
};

/** @deprecated useFulfillment 사용 권장 */
export const useFulfillmentOrder = (id: string) => {
  return useQuery({
    queryKey: orderQueryKeys.fulfillment(id),
    queryFn: () => orders.fulfillmentOrder.getOne(id),
    enabled: !!id,
  });
};

// 별칭 (호환성) — useFulfillmentOrders/useFulfillmentOrder 로 통합
export const useFulfillments = useFulfillmentOrders;
export const useFulfillment = useFulfillmentOrder;

export const useFulfillmentOutboxEvents = (id: string) => {
  return useQuery({
    queryKey: [...orderQueryKeys.fulfillment(id), 'outbox-events'],
    queryFn: () => orders.fulfillments.getOutboxEvents(id),
    enabled: !!id,
  });
};

export const useFulfillmentShipments = (
  id: string,
  options?: { enabled?: boolean }
) => {
  return useQuery({
    queryKey: orderQueryKeys.fulfillmentShipments(id),
    queryFn: () => orders.fulfillmentOrder.getShipments(id),
    enabled: !!id && (options?.enabled ?? true),
  });
};

/** 미리보기는 POST 지만 읽기다. 재고는 계속 바뀐다 — 열 때마다 새로 읽고 남기지 않는다 */
export const useAllocationTierPreview = (
  target: AllocationTierTarget | null
) => {
  return useQuery({
    queryKey: orderQueryKeys.allocationTierPreview(target),
    queryFn: () => {
      if (!target) throw new Error('배정 순위 미리보기 대상이 없습니다');
      return orders.fulfillmentOrder.previewAllocationTier(target);
    },
    enabled: target !== null,
    staleTime: 0,
    gcTime: 0,
  });
};

export const useShipmentDetail = (
  shipmentId: string,
  options?: { followScanRejection?: boolean }
) => {
  return useQuery({
    queryKey: orderQueryKeys.shipment(shipmentId),
    queryFn: () => orders.fulfillmentOrder.getShipment(shipmentId),
    enabled: !!shipmentId,
    // 물류앱에서 막힌 표시가 있는 동안만 다시 읽는다
    ...(options?.followScanRejection && {
      refetchInterval: (query: {
        state: { data?: { scanRejection?: unknown } };
      }) =>
        query.state.data?.scanRejection ? SCAN_REJECTION_REFRESH_MS : false,
    }),
  });
};

export const useFulfillmentOperation = (operationId: string) => {
  return useQuery({
    queryKey: orderQueryKeys.fulfillmentOperation(operationId),
    queryFn: () => orders.fulfillmentOrder.getOperation(operationId),
    enabled: !!operationId,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === 'pending' ||
        status === 'in_progress' ||
        status === 'recovery_required'
        ? 2_000
        : false;
    },
  });
};

/**
 * 응답을 받지 못한 요청의 처리 여부. 아직 서버에 늦게 닿을 수 있는 시간(settleMs) 안이면
 * «처리 안 됨»을 확정으로 보지 않고 그 시간이 지나면 한 번 더 묻는다.
 */
export const useFulfillmentRequestOutcome = (
  commandType: string,
  idempotencyKey: string,
  sentAt: number,
  settleMs: number
) => {
  return useQuery({
    queryKey: orderQueryKeys.fulfillmentRequestOutcome(
      commandType,
      idempotencyKey
    ),
    queryFn: () =>
      orders.fulfillmentOrder.getRequestOutcome(commandType, idempotencyKey),
    // 상자를 다시 열 때마다 새로 묻는다 — 앱 전역 캐시 시간(5분) 동안 옛 답에 머물지 않게
    staleTime: 0,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data) return false;
      if (!data.processed) {
        const wait = sentAt + settleMs - Date.now();
        return wait > 0 ? wait + 500 : false;
      }
      return data.status === 'pending' || data.status === 'in_progress'
        ? 2_000
        : false;
    },
  });
};

export const useShipmentRecallOperation = (operationId: string) => {
  return useQuery({
    queryKey: orderQueryKeys.shipmentRecallOperation(operationId),
    queryFn: () => orders.fulfillmentOrder.getRecallOperation(operationId),
    enabled: !!operationId,
    refetchInterval: (query) =>
      query.state.data?.operationStatus === 'pending' ||
      query.state.data?.operationStatus === 'recovery_required'
        ? 2_000
        : false,
  });
};

// 검수 관련 쿼리
export const useInspectionSession = (sessionId: string) => {
  return useQuery({
    queryKey: orderQueryKeys.inspectionSession(sessionId),
    queryFn: () => orders.inspection.getSession(sessionId),
    enabled: !!sessionId,
  });
};

export const useInspectionSummary = (foId: string) => {
  return useQuery({
    queryKey: orderQueryKeys.inspectionSummary(foId),
    queryFn: () => orders.inspection.getSummary(foId),
    enabled: !!foId,
  });
};

export const useInspectionHistory = (foiId: string) => {
  return useQuery({
    queryKey: orderQueryKeys.inspectionHistory(foiId),
    queryFn: () => orders.inspection.getHistory(foiId),
    enabled: !!foiId,
  });
};

export const useQualityMetrics = (query: QualityMetricsQuery = {}) => {
  return useQuery({
    queryKey: orderQueryKeys.qualityMetrics(query),
    queryFn: () => orders.inspection.getQualityMetrics(query),
  });
};

// 기존 매칭 관련 쿼리 (호환성)
export const useProductMatchings = () => {
  return useQuery({
    queryKey: orderQueryKeys.productMatchings,
    queryFn: () => Promise.resolve([]),
  });
};

export const useProductMatching = (id: string) => {
  return useQuery({
    queryKey: orderQueryKeys.productMatching(id),
    queryFn: () => Promise.resolve({ id }),
    enabled: !!id,
  });
};

export const useProductSkuMappings = () => {
  return useQuery({
    queryKey: orderQueryKeys.productSkuMappings,
    queryFn: () => Promise.resolve([]),
  });
};

export const useProductSkuMapping = (id: string) => {
  return useQuery({
    queryKey: orderQueryKeys.productSkuMapping(id),
    queryFn: () => Promise.resolve({ id }),
    enabled: !!id,
  });
};

// 구매 주문 관련 쿼리 (임시 구현 — 통합 서버 이전 전 stub. 신규는 inventory의 usePurchaseOrders 사용)
export const useLegacyPurchaseOrders = () => {
  return useQuery({
    queryKey: orderQueryKeys.purchaseOrders,
    queryFn: () => Promise.resolve([]),
  });
};

export const useLegacyPurchaseOrder = (id: string) => {
  return useQuery({
    queryKey: orderQueryKeys.purchaseOrder(id),
    queryFn: () => Promise.resolve({ id }),
    enabled: !!id,
  });
};

// 메트릭스 관련 쿼리 (임시 구현)
export const useOrderMetrics = () => {
  return useQuery({
    queryKey: orderQueryKeys.orderMetrics,
    queryFn: () => Promise.resolve({ total: 0, pending: 0, completed: 0 }),
  });
};

export const useFulfillmentMetrics = () => {
  return useQuery({
    queryKey: orderQueryKeys.fulfillmentMetrics,
    queryFn: () => Promise.resolve({ total: 0, pending: 0, completed: 0 }),
  });
};

export const useDailyOrderStatus = (
  from: string,
  to: string,
  options: { enabled?: boolean } = {}
) => {
  return useQuery({
    enabled: options.enabled ?? true,
    queryKey: orderQueryKeys.dailyOrderStatus(from, to),
    queryFn: () => orders.salesOrders.getDailyStatusStats(from, to),
    select: normalizeDailyOrderStatus,
    staleTime: 60 * 1000,
  });
};

export const useOrderStats = (options: { enabled?: boolean } = {}) => {
  return useQuery({
    queryKey: orderQueryKeys.orderStats,
    queryFn: () => orders.salesOrders.getStats(),
    staleTime: 60 * 1000,
    refetchInterval: 5 * 60 * 1000,
    enabled: options.enabled ?? true,
  });
};

// 누락된 함수들 추가 (임시 구현)
export const useConfirmSalesOrder = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => orders.salesOrders.confirmSalesOrder(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sales-orders'] });
      queryClient.invalidateQueries({ queryKey: orderQueryKeys.orderStats });
    },
  });
};
useConfirmSalesOrder.permission = [
  'order.order.write',
] as const satisfies PermissionRequirement;

// ===== 매칭 관련 쿼리 (WMS API 스펙 기반) =====

/**
 * 전략 미결정 목록 조회
 */
export const useMatchings = (query: MatchingsQuery = {}) => {
  return useQuery({
    queryKey: orderQueryKeys.matchingList(query),
    queryFn: () => orders.matching.getMatchings(query),
    staleTime: 30 * 1000, // 30초
    gcTime: 5 * 60 * 1000, // 5분
  });
};

/**
 * 개별 매칭 조회 (현재는 목록에서 가져오므로 별도 구현 불필요)
 */
export const useMatching = (id: string) => {
  return useQuery({
    queryKey: orderQueryKeys.matchingDetail(id),
    queryFn: async () => {
      // 개별 매칭 조회는 현재 API에 없으므로 목록에서 필터링
      const response = await orders.matching.getMatchings({});
      return response.data.find((m) => m.id === id);
    },
    enabled: !!id,
    staleTime: 30 * 1000,
    gcTime: 5 * 60 * 1000,
  });
};

/**
 * Variant별 매칭 조회
 */
export const useVariantMatching = (variantId: string) => {
  return useQuery({
    queryKey: orderQueryKeys.variantMatching(variantId),
    queryFn: () => orders.matching.getVariantMatching(variantId),
    enabled: !!variantId,
    staleTime: 30 * 1000,
    gcTime: 5 * 60 * 1000,
  });
};

/**
 * Variant의 재고 정책 조회
 */
export const useVariantStockPolicy = (variantId: string) => {
  return useQuery({
    queryKey: orderQueryKeys.stockPolicy(variantId),
    queryFn: () => orders.matching.getVariantStockPolicy(variantId),
    enabled: !!variantId,
    staleTime: 60 * 1000, // 1분
    gcTime: 10 * 60 * 1000, // 10분
  });
};

/**
 * Variant의 SKU 조합 조회
 */
export const useVariantSkuLookup = (
  variantId: string,
  options: VariantSkuLookupDto,
  enabled: boolean = true
) => {
  return useQuery({
    queryKey: orderQueryKeys.skuLookup(variantId, options),
    queryFn: () => orders.matching.getVariantSkuLookup(variantId, options),
    enabled: !!variantId && enabled,
    staleTime: 30 * 1000,
    gcTime: 5 * 60 * 1000,
  });
};

/**
 * 전략 미결정 상태인 항목들만 조회 (기본 필터)
 */
export const usePendingMatchings = (
  query: Omit<MatchingsQuery, 'status'> = {}
) => {
  return useMatchings({
    ...query,
    status: 'pending',
  });
};

/**
 * 매칭된 항목들만 조회
 */
export const useMatchedMatchings = (
  query: Omit<MatchingsQuery, 'status'> = {}
) => {
  return useMatchings({
    ...query,
    status: 'matched',
  });
};

/**
 * 무시된 항목들만 조회
 */
export const useIgnoredMatchings = (
  query: Omit<MatchingsQuery, 'status'> = {}
) => {
  return useMatchings({
    ...query,
    status: 'ignored',
  });
};

/**
 * 주문 정보가 포함된 매칭 목록 조회
 */
export const useMatchingsWithOrders = (query: MatchingsQuery = {}) => {
  return useMatchings({
    ...query,
  });
};

/**
 * 주문 라인별 매칭 현황 조회
 * sales_order_lines 기반
 */
export const useOrderLines = (query: OrderLinesQuery = {}) => {
  return useQuery({
    queryKey: orderQueryKeys.orderLines(query),
    queryFn: () => orders.matching.getOrderLines(query),
    staleTime: 30 * 1000,
    gcTime: 5 * 60 * 1000,
  });
};

// 기존 호환성을 위한 별칭
export const useVariantSkuMapping = useVariantSkuLookup;

// ===== 정정(채널 변경 반영 대기, #1016 5번 행) =====

export const usePendingChannelChanges = () => {
  const params = { status: 'pending', origin: 'channel' };
  return useQuery({
    queryKey: orderQueryKeys.amendmentsList(params),
    queryFn: () => orders.amendments.list({ ...params, limit: 200 }),
  });
};

export const useSalesOrderAmendments = (salesOrderId: string) => {
  return useQuery({
    queryKey: orderQueryKeys.orderAmendments(salesOrderId),
    queryFn: () => orders.amendments.listForOrder(salesOrderId),
    enabled: !!salesOrderId,
  });
};

// ===== 정체 보드 =====

/** 정체 보드 요약 — 투영이 1분 주기라 60초마다 다시 부른다. */
export function useOrderProgressSummary(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: orderQueryKeys.progressSummary,
    meta: { menuCount: true },
    queryFn: () => orders.progress.summary(),
    refetchInterval: 60_000,
    enabled: options.enabled,
  });
}

export const useOrderStepRemaining = (
  step: OrderStepCountKey,
  options: { enabled?: boolean } = {}
) =>
  useQuery({
    queryKey: orderQueryKeys.stepRemaining(step),
    meta: { menuCount: true },
    queryFn: () => orders.steps.remaining(step),
    refetchInterval: 60_000,
    enabled: options.enabled,
  });

/** 정체 보드 단계별 목록. 키에 undefined 를 넣지 않는다 — 빈 문자열/false 로 고정(무효화가 조용히 빗나가지 않게). */
export function useOrderProgressOrders(params: {
  stage: string;
  state: string;
  stuck: boolean;
  followUpDue: boolean;
  channel: string;
  sort: 'dwell' | 'ordered';
}) {
  return useInfiniteQuery({
    queryKey: orderQueryKeys.progressOrders(params),
    queryFn: ({ pageParam }) =>
      orders.progress.list({
        stage: params.stage,
        state: params.state || undefined,
        stuck: params.stuck || undefined,
        followUpDue: params.followUpDue || undefined,
        channel: params.channel || undefined,
        sort: params.sort,
        limit: 50,
        cursor: pageParam ?? undefined,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: params.stage !== 'collect',
    refetchInterval: 60_000,
  });
}
