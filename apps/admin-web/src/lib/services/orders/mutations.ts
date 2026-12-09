// src/lib/services/orders/mutations.ts
'use client';

import { useMutation, useQueryClient, type Query } from '@tanstack/react-query';
import type {
  SellmateWaybillCorrectionRequest,
  SellmateWaybillUpload,
} from '@/lib/api/domains/orders/sellmate-waybills.client';
import { toast } from 'sonner';
import { orderQueryKeys } from './query-keys';
import {
  runOutboundPreparation,
  type PreparationDeps,
  type PreparationInput,
  type PreparationProgress,
} from './outbound-preparation-runner';
import { orders } from '@/lib/api/domains';
import { parseServerError } from '@/lib/api/server-error';
import { isConflict } from '@/lib/api/domains/orders/sales-order-amendments.shape';
import type {
  CancelSalesOrderDto,
  ResolveMatchingDto,
  SetMatchingPriorityDto,
  ChangeStrategyDto,
  StockPolicyDto,
  VariantMatchingDto,
} from '@/lib/types/dto/orders';
import type {
  SplitShipmentRequest,
  SplitUnreservedShipmentRequest,
  ChangeAllocationTierRequest,
  ReviseShipmentRecipientRequest,
  PlanShipmentRequest,
  RecallShipmentRequest,
  ReportShipmentShortPickRequest,
  CreateShipmentConsolidationRequest,
  ShipmentInspectionScanRequest,
  ForceShipmentDispatchRequest,
  CreateOutboundBatchV2Request,
  ClaimBatchWorkItemRequest,
  HandoffBatchWorkItemRequest,
  StartPickingV2Request,
  DiscretePickingScanRequest,
  PickingHandoffRequest,
  CompletePickingRequest,
  AggregateBulkCartScanRequest,
  AggregateSortScanRequest,
  AggregateCartHandoffRequest,
  RegisterToteRequest,
  AssignToteRequest,
  ToteScanRequest,
  ToteHandoffRequest,
  ReleaseToteRequest,
  IssueWaybillRequest,
  ReissueWaybillRequest,
  RegisterManualWaybillRequest,
  IssueBatchWaybillRequest,
  VoidWaybillRequest,
  AbandonWaybillRequest,
} from '@/lib/types/dto/fulfillment';
import type { PermissionRequirement } from '@/lib/auth/mutation-permission';
import type { IdempotentCommand } from './idempotency';

function commandKey(idempotencyKey?: string): string {
  return idempotencyKey ?? crypto.randomUUID();
}

// 주문 관련 뮤테이션
export const useCreateSalesOrder = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: orders.salesOrders.createSalesOrder,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: orderQueryKeys.orders });
    },
  });
};
useCreateSalesOrder.permission = [
  'order.order.write',
] as const satisfies PermissionRequirement;

export const useUpdateSalesOrder = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) =>
      orders.salesOrders.updateSalesOrder(id, data),
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: orderQueryKeys.orders });
      queryClient.invalidateQueries({ queryKey: orderQueryKeys.order(id) });
    },
  });
};
useUpdateSalesOrder.permission = [
  'order.order.write',
] as const satisfies PermissionRequirement;

const ORDER_HISTORY_LIST = ['sales-orders', 'list-view'] as const;

/** 주문 메모 저장. 저장한 글자는 서버에 그대로 들어가므로 주문내역 목록의 그 주문 메모만 바로 바꾸고, 목록은 뒤에서 다시 읽는다. */
export const useUpdateSalesOrderMemo = () => {
  const queryClient = useQueryClient();

  return useMutation({
    // expectedMemo 를 주면 그 사이 메모가 바뀐 저장을 서버가 거절한다
    mutationFn: ({
      id,
      memo,
      expectedMemo,
    }: {
      id: string;
      memo: string;
      expectedMemo?: string;
    }) =>
      orders.salesOrders.updateSalesOrder(
        id,
        expectedMemo === undefined ? { memo } : { memo, expectedMemo }
      ),
    onSuccess: async (_, { id, memo }) => {
      // 다른 페이지·검색에 남은 목록은 옛 메모라, 돌아갔을 때 새로 읽기 전에는 고칠 수 없게 지운다
      queryClient.removeQueries({
        queryKey: ORDER_HISTORY_LIST,
        type: 'inactive',
      });
      // 저장 전에 시작한 조회(첫 조회 포함)가 옛 메모로 덮지 않게 멈춘다 — 아래 무효화가 다시 읽는다
      await queryClient.cancelQueries({ queryKey: ORDER_HISTORY_LIST });
      queryClient.setQueriesData<{ data?: unknown[] }>(
        { queryKey: ORDER_HISTORY_LIST },
        (page) =>
          page?.data && {
            ...page,
            data: page.data.map((order) =>
              isOrderDetailOf(order, id) ? { ...order, memo } : order
            ),
          }
      );
      void queryClient.invalidateQueries({ queryKey: orderQueryKeys.orders });
      void queryClient.invalidateQueries({ queryKey: ORDER_HISTORY_LIST });
    },
  });
};
function isOrderDetailOf(
  detail: unknown,
  id: string
): detail is Record<string, unknown> {
  return (
    typeof detail === 'object' &&
    detail !== null &&
    'id' in detail &&
    detail.id === id
  );
}
// 메모는 개인정보 필드라 서버가 개인정보 보기 권한이 없는 저장을 거절한다
useUpdateSalesOrderMemo.permission = {
  allOf: [['order.order.write'], ['customer.pii.read']],
} as const satisfies PermissionRequirement;

export const useCancelSalesOrder = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, body }: { id: string; body?: CancelSalesOrderDto }) =>
      orders.salesOrders.cancelSalesOrder(id, body),
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: ['sales-orders'] });
      queryClient.invalidateQueries({ queryKey: orderQueryKeys.orders });
      queryClient.invalidateQueries({ queryKey: orderQueryKeys.order(id) });
      invalidatePreparation(queryClient);
    },
  });
};
useCancelSalesOrder.permission = [
  'order.order.cancel',
] as const satisfies PermissionRequirement;

export const useAdminCancelSalesOrder = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      id,
      body,
      idempotencyKey,
    }: {
      id: string;
      body?: CancelSalesOrderDto;
      idempotencyKey?: string;
    }) => orders.salesOrders.adminCancelSalesOrder(id, body, idempotencyKey),
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: ['sales-orders'] });
      queryClient.invalidateQueries({ queryKey: orderQueryKeys.orders });
      queryClient.invalidateQueries({ queryKey: orderQueryKeys.order(id) });
      invalidatePreparation(queryClient);
    },
  });
};
useAdminCancelSalesOrder.permission = [
  'order.order.cancel',
] as const satisfies PermissionRequirement;

export const useAdminRetryRefund = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => orders.salesOrders.adminRetryRefund(id),
    onSuccess: (_, id) => {
      // ['sales-orders'] prefix covers useSalesOrderRows(['sales-orders', 'list-view', ...])
      queryClient.invalidateQueries({ queryKey: ['sales-orders'] });
      queryClient.invalidateQueries({ queryKey: orderQueryKeys.orders });
      queryClient.invalidateQueries({ queryKey: orderQueryKeys.order(id) });
    },
  });
};
useAdminRetryRefund.permission = [
  'payment.refund.execute',
] as const satisfies PermissionRequirement;

export const useAdminManualRefundComplete = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      id,
      adminNote,
      refundLinkId,
    }: {
      id: string;
      adminNote?: string;
      refundLinkId?: string;
    }) =>
      orders.salesOrders.adminManualRefundComplete(id, adminNote, refundLinkId),
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: ['sales-orders'] });
      queryClient.invalidateQueries({ queryKey: orderQueryKeys.orders });
      queryClient.invalidateQueries({ queryKey: orderQueryKeys.order(id) });
    },
  });
};
useAdminManualRefundComplete.permission = [
  'payment.refund.execute',
] as const satisfies PermissionRequirement;

export const useAdminWaiveRefund = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      id,
      adminNote,
      refundLinkId,
    }: {
      id: string;
      adminNote?: string;
      refundLinkId?: string;
    }) => orders.salesOrders.adminWaiveRefund(id, adminNote, refundLinkId),
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: ['sales-orders'] });
      queryClient.invalidateQueries({ queryKey: orderQueryKeys.orders });
      queryClient.invalidateQueries({ queryKey: orderQueryKeys.order(id) });
    },
  });
};
useAdminWaiveRefund.permission = [
  'payment.refund.execute',
] as const satisfies PermissionRequirement;

// ===== 매칭 관련 뮤테이션 (WMS API 스펙 기반) =====

/**
 * 전략 미결정 해소 (SKU 구성 매칭 또는 재고상품 비매칭)
 */
export const useResolveMatching = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: ResolveMatchingDto }) =>
      orders.matching.resolveMatching(id, data),
    onSuccess: (data, variables) => {
      // 매칭 목록 쿼리 무효화
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.matchingLists(),
      });

      // 개별 매칭 쿼리 무효화
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.matchingDetail(variables.id),
      });

      // Variant별 매칭 쿼리 무효화
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.variantMatchings(),
      });

      // 주문 라인 매칭 현황 전체 무효화
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.matchings,
      });
    },
  });
};
useResolveMatching.permission = [
  'order.matching.write',
] as const satisfies PermissionRequirement;

/**
 * 전략 미결정 우선순위 설정
 */
export const useSetMatchingPriority = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: SetMatchingPriorityDto }) =>
      orders.matching.setMatchingPriority(id, data),
    onSuccess: (data, variables) => {
      // 매칭 목록 쿼리 무효화
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.matchingLists(),
      });

      // 개별 매칭 쿼리 무효화
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.matchingDetail(variables.id),
      });
    },
  });
};
useSetMatchingPriority.permission = [
  'order.matching.write',
] as const satisfies PermissionRequirement;

/**
 * 매칭 전략 변경
 */
export const useChangeMatchingStrategy = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: ChangeStrategyDto }) =>
      orders.matching.changeMatchingStrategy(id, data),
    onSuccess: (data, variables) => {
      // 매칭 목록 쿼리 무효화
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.matchingLists(),
      });

      // 개별 매칭 쿼리 무효화
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.matchingDetail(variables.id),
      });
    },
  });
};
useChangeMatchingStrategy.permission = [
  'order.matching.write',
] as const satisfies PermissionRequirement;

/**
 * 매칭의 재고 정책 업데이트
 */
export const useUpdateMatchingStockPolicy = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: StockPolicyDto }) =>
      orders.matching.updateMatchingStockPolicy(id, data),
    onSuccess: (data, variables) => {
      // 매칭 목록 쿼리 무효화
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.matchingLists(),
      });

      // 개별 매칭 쿼리 무효화
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.matchingDetail(variables.id),
      });

      // 재고 정책 쿼리 무효화
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.stockPolicies(),
      });
    },
  });
};
useUpdateMatchingStockPolicy.permission = [
  'order.matching.write',
] as const satisfies PermissionRequirement;

/**
 * Variant별 매칭 업데이트
 */
export const useUpdateVariantMatching = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      variantId,
      data,
    }: {
      variantId: string;
      data: Partial<VariantMatchingDto>;
    }) => orders.matching.updateVariantMatching(variantId, data),
    onSuccess: (data, variables) => {
      // Variant별 매칭 쿼리 무효화
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.variantMatching(variables.variantId),
      });

      // 매칭 목록 쿼리 무효화
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.matchingLists(),
      });
    },
  });
};
useUpdateVariantMatching.permission = [
  'order.matching.write',
] as const satisfies PermissionRequirement;

/**
 * 재고상품 비매칭 처리 (하위 호환 편의 함수)
 */
export const useIgnoreMatching = () => {
  const resolveMatching = useResolveMatching();

  return useMutation({
    mutationFn: ({
      id,
      stockPolicy,
    }: {
      id: string;
      stockPolicy?: StockPolicyDto;
    }) =>
      resolveMatching.mutateAsync({
        id,
        data: {
          ignore: false,
          resolveAsVoid: true,
          strategy: 'void',
          stockPolicy: stockPolicy || {
            preStockSellable: true,
            alwaysSellableZeroStock: false,
          },
          isGift: false,
        },
      }),
  });
};
useIgnoreMatching.permission = [
  'order.matching.write',
] as const satisfies PermissionRequirement;

/**
 * SKU 구성 매칭 처리 (편의 함수)
 */
export const useCompleteMatching = () => {
  const resolveMatching = useResolveMatching();

  return useMutation({
    mutationFn: ({
      id,
      skuIds,
      skuMappings,
      stockPolicy,
      isGift = false,
    }: {
      id: string;
      skuIds?: string[];
      skuMappings?: Array<{ skuId: string; quantity: number }>;
      stockPolicy?: StockPolicyDto;
      isGift?: boolean;
    }) =>
      resolveMatching.mutateAsync({
        id,
        data: {
          skuIds,
          skuMappings,
          ignore: false,
          strategy: 'variant',
          stockPolicy: stockPolicy || {
            preStockSellable: true,
            alwaysSellableZeroStock: false,
          },
          isGift,
        },
      }),
  });
};
useCompleteMatching.permission = [
  'order.matching.write',
] as const satisfies PermissionRequirement;

// ===== 직배 운영 — 입점사 상자 (K3) =====
// 넘김·적용·알림 완료가 성공하면 ['direct-ship'] 를 통째로 무효화한다 — 요약 칩·대기·넘긴 것·묶음이 같이 바뀐다

/** 넘김 — 넘기지 않은 상자에 묶음을 찍고 시트를 받는다. 쓰기라 실패해도 다시 부르지 않는다. */
export const useHandOffToSupplier = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      supplierId,
      reason,
    }: {
      supplierId: string;
      reason: string;
    }) => orders.directShip.handOff(supplierId, reason),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['direct-ship'] });
    },
  });
};
useHandOffToSupplier.permission = [
  'order.order.export',
] as const satisfies PermissionRequirement;

/** 시트 다시 받기 — 읽기지만 사유를 싣는 내보내기라 뮤테이션으로 부른다(캐시하지 않는다) */
export const useRedownloadHandoffSheet = () => {
  return useMutation({
    mutationFn: ({
      handoffId,
      reason,
    }: {
      handoffId: string;
      reason: string;
    }) => orders.directShip.getHandoffSheet(handoffId, reason),
  });
};
useRedownloadHandoffSheet.permission = [
  'order.order.export',
] as const satisfies PermissionRequirement;

/** 올리기 미리보기 — 아무것도 쓰지 않는다 */
export const usePreviewSupplierUpload = () => {
  return useMutation({
    mutationFn: ({ supplierId, file }: { supplierId: string; file: File }) =>
      orders.directShip.previewUpload(supplierId, file),
  });
};
usePreviewSupplierUpload.permission = [
  'fulfillment.order.write',
] as const satisfies PermissionRequirement;

export const useApplySupplierUpload = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      supplierId,
      file,
      previewToken,
    }: {
      supplierId: string;
      file: File;
      previewToken: string;
    }) => orders.directShip.applyUpload(supplierId, file, previewToken),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['direct-ship'] });
      queryClient.invalidateQueries({ queryKey: ['shipments'] });
    },
  });
};
useApplySupplierUpload.permission = [
  'fulfillment.order.write',
] as const satisfies PermissionRequirement;

export const useMarkDirectShipCancelNoticesNotified = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: { supplierId: string; noticeIds: string[] }) =>
      orders.directShip.markCancelNoticesNotified(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['direct-ship'] });
    },
  });
};
useMarkDirectShipCancelNoticesNotified.permission = [
  'fulfillment.order.write',
] as const satisfies PermissionRequirement;

export const useExportDirectShipCancelNoticesFile = () => {
  return useMutation({
    mutationFn: (data: { supplierId: string; noticeIds: string[] }) =>
      orders.directShip.exportCancelNoticesFile(data),
  });
};
useExportDirectShipCancelNoticesFile.permission = [
  'order.order.export',
] as const satisfies PermissionRequirement;

// ===== FO 액션 뮤테이션 (Core /fulfillments canonical API) =====

function invalidateFulfillment(
  queryClient: ReturnType<typeof useQueryClient>,
  id: string
) {
  queryClient.invalidateQueries({ queryKey: orderQueryKeys.fulfillments });
  queryClient.invalidateQueries({ queryKey: orderQueryKeys.fulfillment(id) });
  queryClient.invalidateQueries({ queryKey: orderQueryKeys.outboundBatches });
  queryClient.invalidateQueries({ queryKey: ['inventory', 'reservations'] });
  queryClient.invalidateQueries({ queryKey: ['direct-ship'] });
}

// ===== Shipment planning / durable operations =====

// 상자가 생기거나 합쳐지거나 배치에서 빠지면 출고 준비 목록과 메뉴 배지 숫자가 바뀐다
function invalidatePreparation(queryClient: ReturnType<typeof useQueryClient>) {
  queryClient.invalidateQueries({
    queryKey: orderQueryKeys.outboundPreparation,
  });
}

function invalidateShipment(
  queryClient: ReturnType<typeof useQueryClient>,
  shipmentId: string
) {
  queryClient.invalidateQueries({
    queryKey: orderQueryKeys.shipment(shipmentId),
  });
  queryClient.invalidateQueries({ queryKey: orderQueryKeys.fulfillments });
  queryClient.invalidateQueries({ queryKey: orderQueryKeys.outboundBatches });
  queryClient.invalidateQueries({
    queryKey: orderQueryKeys.outboundPreparation,
  });
}

export const useSplitShipment = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      shipmentId,
      data,
      idempotencyKey,
    }: {
      shipmentId: string;
      data: SplitShipmentRequest;
      idempotencyKey?: string;
    }) =>
      orders.fulfillmentOrder.splitShipment(
        shipmentId,
        data,
        commandKey(idempotencyKey)
      ),
    onSuccess: (_, { shipmentId }) =>
      invalidateShipment(queryClient, shipmentId),
  });
};
useSplitShipment.permission = [
  'fulfillment.warehouse.operate',
] as const satisfies PermissionRequirement;

/**
 * 정체 보드 예약 줄의 «있는 것 먼저». 409(이미 다 예약됨·합포장·상자가 바뀜)는 행이 낡았다는 뜻이라
 * 성공이든 실패든 보드 목록·요약을 다시 읽는다 — 안 그러면 같은 행이 같은 버튼을 계속 보여준다.
 */
export const useSplitUnreservedShipment = () => {
  const queryClient = useQueryClient();
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['order-progress'] });
    queryClient.invalidateQueries({ queryKey: orderQueryKeys.fulfillments });
    // 메인·통계·주문내역의 «출고 불가» 카드가 같은 집합을 센다 — 나누면 숫자가 줄어야 한다
    queryClient.invalidateQueries({ queryKey: orderQueryKeys.orderStats });
  };
  return useMutation({
    mutationFn: ({
      shipmentId,
      data,
      idempotencyKey,
    }: {
      shipmentId: string;
      data: SplitUnreservedShipmentRequest;
      idempotencyKey?: string;
    }) =>
      orders.fulfillmentOrder.splitUnreservedShipment(
        shipmentId,
        data,
        commandKey(idempotencyKey)
      ),
    onSuccess: (_, { shipmentId }) => {
      refresh();
      invalidateShipment(queryClient, shipmentId);
    },
    onError: (error) => {
      if (isConflict(error)) refresh();
    },
  });
};
useSplitUnreservedShipment.permission = [
  'fulfillment.warehouse.operate',
] as const satisfies PermissionRequirement;

// 순위 변경은 다른 주문의 상자도 바꾼다. 상자·출고주문·출고 준비·정체 보드·재고를 모두 다시 읽는다
function invalidateAllocationViews(
  queryClient: ReturnType<typeof useQueryClient>
) {
  for (const queryKey of [
    ['shipments'],
    ['order-progress'],
    ['inventory'],
    orderQueryKeys.fulfillments,
    orderQueryKeys.outboundPreparation,
    orderQueryKeys.orderStats,
  ]) {
    void queryClient.invalidateQueries({ queryKey });
  }
}

export const useChangeAllocationTier = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      data,
      idempotencyKey,
    }: {
      data: ChangeAllocationTierRequest;
      idempotencyKey: string;
    }) => orders.fulfillmentOrder.changeAllocationTier(data, idempotencyKey),
    onSettled: () => invalidateAllocationViews(queryClient),
  });
};
// 미리보기 라우트(fulfillment.shipment.read)와 적용 라우트(transfer)를 둘 다 지난다 — 하나만 있으면 창이 403 으로 떨어진다
useChangeAllocationTier.permission = {
  allOf: [['fulfillment.reservation.transfer'], ['fulfillment.shipment.read']],
} as const satisfies PermissionRequirement;

export const useSplitUnreservedMany = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (cmd: IdempotentCommand<{ shipmentIds: string[] }>) =>
      orders.outboundPreparation.splitManyUnreserved(cmd),
    onSettled: () => {
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.outboundPreparation,
      });
      queryClient.invalidateQueries({ queryKey: ['shipments'] });
      queryClient.invalidateQueries({ queryKey: orderQueryKeys.fulfillments });
      queryClient.invalidateQueries({ queryKey: ['order-progress'] });
      queryClient.invalidateQueries({ queryKey: orderQueryKeys.orderStats });
    },
  });
};
useSplitUnreservedMany.permission = [
  'fulfillment.warehouse.operate',
] as const satisfies PermissionRequirement;

const PENDING_BATCH_STORAGE_KEY = 'outbound-preparation-pending-batch';

type PendingBatch = Parameters<PreparationDeps['createBatch']>[0] & {
  key: string;
  shipmentIds: string[];
};

function readStored<T>(storageKey: string, fallback: T): T {
  try {
    const stored = localStorage.getItem(storageKey);

    return stored === null ? fallback : JSON.parse(stored);
  } catch {
    return fallback;
  }
}

function writeStored(storageKey: string, value: unknown) {
  try {
    if (value === null) {
      localStorage.removeItem(storageKey);
    } else {
      localStorage.setItem(storageKey, JSON.stringify(value));
    }
  } catch {
    return;
  }
}

export const useRunOutboundPreparation = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      onProgress,
      assertActive,
      ...input
    }: PreparationInput & {
      onProgress: (progress: PreparationProgress) => void;
      assertActive?: () => void;
    }) => {
      const batchKey = commandKey();

      return runOutboundPreparation(
        {
          planMany: (shipmentIds, idempotencyKey) => {
            assertActive?.();

            return orders.outboundPreparation.planMany({
              data: { shipmentIds },
              idempotencyKey,
            });
          },
          issueWaybills: (shipmentIds, idempotencyKey) => {
            assertActive?.();

            return orders.outboundPreparation.issueWaybills({
              data: { shipmentIds },
              idempotencyKey,
            });
          },
          createBatch: async (data, shipmentIds) => {
            assertActive?.();

            const stored = readStored<PendingBatch | null>(
              PENDING_BATCH_STORAGE_KEY,
              null
            );
            const pending =
              stored?.warehouseId === data.warehouseId &&
              stored.pickingMethod === data.pickingMethod &&
              stored.cartCapacity === data.cartCapacity &&
              stored.shipmentIds.some((id) => shipmentIds.includes(id))
                ? {
                    ...stored,
                    shipmentIds: [
                      ...new Set([...stored.shipmentIds, ...shipmentIds]),
                    ],
                  }
                : { ...data, key: batchKey, shipmentIds };
            const { key, shipmentIds: _, ...request } = pending;

            writeStored(PENDING_BATCH_STORAGE_KEY, pending);

            try {
              const { batchId } = await orders.outboundBatches.createV2(
                request,
                key
              );

              writeStored(PENDING_BATCH_STORAGE_KEY, null);

              return { id: batchId, name: request.name };
            } catch (error) {
              const { status } = parseServerError(error, '');

              if (status !== null && status < 500) {
                writeStored(PENDING_BATCH_STORAGE_KEY, null);
              }

              throw error;
            }
          },
          addManyToBatch: (batchId, shipmentIds, idempotencyKey) => {
            assertActive?.();

            return orders.outboundPreparation.addManyToBatch(batchId, {
              data: { shipmentIds },
              idempotencyKey,
            });
          },
          sleep: async (ms) => {
            assertActive?.();

            await new Promise((resolve) => setTimeout(resolve, ms));

            assertActive?.();
          },
          newKey: commandKey,
          now: () => new Date(),
        },
        input,
        onProgress
      );
    },
    onSettled: (_, __, { warehouseId }) => {
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.outboundPreparationSummary(warehouseId),
      });
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.outboundBatches,
      });
      queryClient.invalidateQueries({ queryKey: ['shipments'] });
      queryClient.invalidateQueries({ queryKey: orderQueryKeys.fulfillments });
    },
  });
};
useRunOutboundPreparation.permission = [
  'fulfillment.warehouse.operate',
] as const satisfies PermissionRequirement;

export const useReviseShipmentRecipient = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      shipmentId,
      data,
      idempotencyKey,
    }: {
      shipmentId: string;
      data: ReviseShipmentRecipientRequest;
      idempotencyKey?: string;
    }) =>
      orders.fulfillmentOrder.reviseShipmentRecipient(
        shipmentId,
        data,
        commandKey(idempotencyKey)
      ),
    onSuccess: (_, { shipmentId }) =>
      invalidateShipment(queryClient, shipmentId),
  });
};
useReviseShipmentRecipient.permission = [
  'fulfillment.shipment.override_recipient',
] as const satisfies PermissionRequirement;

export const usePlanShipment = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      shipmentId,
      data,
      idempotencyKey,
    }: {
      shipmentId: string;
      data: PlanShipmentRequest;
      idempotencyKey?: string;
    }) =>
      orders.fulfillmentOrder.planShipment(
        shipmentId,
        data,
        commandKey(idempotencyKey)
      ),
    onSuccess: (_, { shipmentId }) =>
      invalidateShipment(queryClient, shipmentId),
  });
};
usePlanShipment.permission = [
  'fulfillment.warehouse.operate',
] as const satisfies PermissionRequirement;

export const useRecallShipment = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      shipmentId,
      data,
      idempotencyKey,
    }: {
      shipmentId: string;
      data: RecallShipmentRequest;
      idempotencyKey?: string;
    }) =>
      orders.fulfillmentOrder.recallShipment(
        shipmentId,
        data,
        commandKey(idempotencyKey)
      ),
    onSuccess: (_, { shipmentId }) =>
      invalidateShipment(queryClient, shipmentId),
  });
};
useRecallShipment.permission = [
  'fulfillment.dispatch.recall',
] as const satisfies PermissionRequirement;

export const useReportShipmentShortPick = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      shipmentId,
      data,
      idempotencyKey,
    }: {
      shipmentId: string;
      data: ReportShipmentShortPickRequest;
      idempotencyKey?: string;
    }) =>
      orders.fulfillmentOrder.reportShortPick(
        shipmentId,
        data,
        commandKey(idempotencyKey)
      ),
    onSuccess: (_, { shipmentId }) =>
      invalidateShipment(queryClient, shipmentId),
  });
};
useReportShipmentShortPick.permission = [
  'fulfillment.shipment.reopen',
  'fulfillment.shipment.short_pick',
] as const satisfies PermissionRequirement;

export const useCreateShipmentConsolidation = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      data,
      idempotencyKey,
    }: {
      data: CreateShipmentConsolidationRequest;
      idempotencyKey?: string;
    }) =>
      orders.consolidation.createShipmentConsolidation(
        data,
        commandKey(idempotencyKey)
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['shipments'] });
      queryClient.invalidateQueries({ queryKey: orderQueryKeys.fulfillments });
      invalidatePreparation(queryClient);
    },
  });
};
useCreateShipmentConsolidation.permission = [
  'fulfillment.shipment.consolidate',
] as const satisfies PermissionRequirement;

export const useCreateConsolidation = useCreateShipmentConsolidation;

export const useShipmentInspectionScan = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      shipmentId,
      data,
      idempotencyKey,
    }: {
      shipmentId: string;
      data: ShipmentInspectionScanRequest;
      idempotencyKey?: string;
    }) =>
      orders.inspection.scanShipment(
        shipmentId,
        data,
        commandKey(idempotencyKey)
      ),
    onSuccess: (_, { shipmentId }) =>
      invalidateShipment(queryClient, shipmentId),
  });
};
useShipmentInspectionScan.permission = [
  'fulfillment.warehouse.operate',
] as const satisfies PermissionRequirement;

export const useForceShipmentDispatch = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      shipmentId,
      data,
      idempotencyKey,
    }: {
      shipmentId: string;
      data: ForceShipmentDispatchRequest;
      idempotencyKey?: string;
    }) =>
      orders.inspection.forceShipmentDispatch(
        shipmentId,
        data,
        commandKey(idempotencyKey)
      ),
    onSuccess: (_, { shipmentId }) =>
      invalidateShipment(queryClient, shipmentId),
  });
};
useForceShipmentDispatch.permission = [
  'fulfillment.dispatch.force',
] as const satisfies PermissionRequirement;

// ===== Outbound batch V2 / strategy picking =====

const ELIGIBLE_SHIPMENTS = orderQueryKeys.outboundBatchEligibleShipments('')[3];
// 추가할 상자 후보는 여기서 다시 묻지 않는다 — 배치 시점이 키라서, 배치가 새로 들어오면 화면이 아직 상자를 받는
// 배치인지 보고 묻는다(그사이 끝난 배치에 묻지 않게)
const notEligible = (query: Query) => query.queryKey[3] !== ELIGIBLE_SHIPMENTS;

function invalidateBatchV2(
  queryClient: ReturnType<typeof useQueryClient>,
  batchId: string
) {
  queryClient.invalidateQueries({
    queryKey: orderQueryKeys.outboundBatchV2(batchId),
    predicate: notEligible,
  });
  queryClient.invalidateQueries({
    queryKey: orderQueryKeys.outboundBatchesV2Root,
    predicate: notEligible,
  });
}

export const useCreateOutboundBatchV2 = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      data,
      idempotencyKey,
    }: {
      data: CreateOutboundBatchV2Request;
      idempotencyKey?: string;
    }) => orders.outboundBatches.createV2(data, commandKey(idempotencyKey)),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.outboundBatchesV2Root,
      }),
  });
};
useCreateOutboundBatchV2.permission = [
  'fulfillment.warehouse.operate',
] as const satisfies PermissionRequirement;

export const useAddShipmentToBatch = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      batchId,
      shipmentId,
      idempotencyKey,
    }: {
      batchId: string;
      shipmentId: string;
      idempotencyKey?: string;
    }) =>
      orders.outboundBatches.addShipment(
        batchId,
        shipmentId,
        commandKey(idempotencyKey)
      ),
    onSuccess: (_, { batchId }) => {
      invalidateBatchV2(queryClient, batchId);
      invalidatePreparation(queryClient);
    },
  });
};
useAddShipmentToBatch.permission = [
  'fulfillment.warehouse.operate',
] as const satisfies PermissionRequirement;

export const useExcludeShipmentFromBatch = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      batchId,
      shipmentId,
      reason,
      voidWaybill,
      idempotencyKey,
    }: {
      batchId: string;
      shipmentId: string;
      reason: string;
      voidWaybill?: boolean;
      idempotencyKey?: string;
    }) =>
      orders.outboundBatches.excludeShipment(
        batchId,
        shipmentId,
        reason,
        commandKey(idempotencyKey),
        voidWaybill
      ),
    onSuccess: (_, { batchId }) => {
      invalidateBatchV2(queryClient, batchId);
      invalidatePreparation(queryClient);
    },
  });
};
useExcludeShipmentFromBatch.permission = [
  'fulfillment.warehouse.operate',
] as const satisfies PermissionRequirement;

function workItemClaimMutation(kind: 'picker' | 'packer') {
  return () => {
    const queryClient = useQueryClient();
    return useMutation({
      mutationFn: ({
        workItemId,
        data,
        idempotencyKey,
      }: {
        batchId: string;
        workItemId: string;
        data: ClaimBatchWorkItemRequest;
        idempotencyKey?: string;
      }) =>
        kind === 'picker'
          ? orders.outboundBatches.claimPicker(
              workItemId,
              data,
              commandKey(idempotencyKey)
            )
          : orders.outboundBatches.claimPacker(
              workItemId,
              data,
              commandKey(idempotencyKey)
            ),
      onSuccess: (_, { batchId }) => invalidateBatchV2(queryClient, batchId),
    });
  };
}

export const useClaimBatchPicker = Object.assign(
  workItemClaimMutation('picker'),
  {
    permission: [
      'fulfillment.warehouse.operate',
    ] as const satisfies PermissionRequirement,
  }
);
export const useClaimBatchPacker = Object.assign(
  workItemClaimMutation('packer'),
  {
    permission: [
      'fulfillment.warehouse.operate',
    ] as const satisfies PermissionRequirement,
  }
);

export const useHandoffBatchWorkItem = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      workItemId,
      data,
      idempotencyKey,
    }: {
      batchId: string;
      workItemId: string;
      data: HandoffBatchWorkItemRequest;
      idempotencyKey?: string;
    }) =>
      orders.outboundBatches.handoffWorkItem(
        workItemId,
        data,
        commandKey(idempotencyKey)
      ),
    onSuccess: (_, { batchId }) => invalidateBatchV2(queryClient, batchId),
  });
};
// 넘기기는 남이 맡은 작업을 다른 사람에게 주는 일이라 서버가 현장 작업 감독 권한도 본다
useHandoffBatchWorkItem.permission = {
  allOf: [['fulfillment.warehouse.operate'], ['fulfillment.work.supervise']],
} as const satisfies PermissionRequirement;

function pickingMutation<T extends { batchId: string }>(
  mutationFn: (data: T, key: string) => Promise<unknown>
) {
  return () => {
    const queryClient = useQueryClient();
    return useMutation({
      mutationFn: ({
        data,
        idempotencyKey,
      }: {
        data: T;
        idempotencyKey?: string;
      }) => mutationFn(data, commandKey(idempotencyKey)),
      onSuccess: (_, { data }) => invalidateBatchV2(queryClient, data.batchId),
    });
  };
}

export const useStartPickingV2 = Object.assign(
  pickingMutation<StartPickingV2Request>(orders.picking.startV2),
  {
    permission: [
      'fulfillment.warehouse.operate',
    ] as const satisfies PermissionRequirement,
  }
);
export const useDiscretePickingScan = Object.assign(
  pickingMutation<DiscretePickingScanRequest>(orders.picking.scanV2),
  {
    permission: [
      'fulfillment.warehouse.operate',
    ] as const satisfies PermissionRequirement,
  }
);
export const usePickingHandoff = Object.assign(
  pickingMutation<PickingHandoffRequest>(orders.picking.handoffV2),
  {
    permission: {
      allOf: [
        ['fulfillment.warehouse.operate'],
        ['fulfillment.work.supervise'],
      ],
    } as const satisfies PermissionRequirement,
  }
);
export const useCompletePickingV2 = Object.assign(
  pickingMutation<CompletePickingRequest>(orders.picking.completeV2),
  {
    permission: [
      'fulfillment.warehouse.operate',
    ] as const satisfies PermissionRequirement,
  }
);
export const useAggregateBulkCartScan = Object.assign(
  pickingMutation<AggregateBulkCartScanRequest>(
    orders.picking.aggregateBulkCartScan
  ),
  {
    permission: [
      'fulfillment.warehouse.operate',
    ] as const satisfies PermissionRequirement,
  }
);
export const useAggregateSortScan = Object.assign(
  pickingMutation<AggregateSortScanRequest>(orders.picking.aggregateSortScan),
  {
    permission: [
      'fulfillment.warehouse.operate',
    ] as const satisfies PermissionRequirement,
  }
);
export const useAggregateCartHandoff = Object.assign(
  pickingMutation<AggregateCartHandoffRequest>(
    orders.picking.aggregateCartHandoff
  ),
  {
    permission: [
      'fulfillment.warehouse.operate',
    ] as const satisfies PermissionRequirement,
  }
);
export const useRegisterTote = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      data,
      idempotencyKey,
    }: {
      data: RegisterToteRequest;
      idempotencyKey?: string;
    }) => orders.picking.registerTote(data, commandKey(idempotencyKey)),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.outboundBatchesV2Root,
      }),
  });
};
useRegisterTote.permission = [
  'fulfillment.warehouse.operate',
] as const satisfies PermissionRequirement;
export const useAssignTote = Object.assign(
  pickingMutation<AssignToteRequest>(orders.picking.assignTote),
  {
    permission: [
      'fulfillment.warehouse.operate',
    ] as const satisfies PermissionRequirement,
  }
);
export const useToteScan = Object.assign(
  pickingMutation<ToteScanRequest>(orders.picking.scanTote),
  {
    permission: [
      'fulfillment.warehouse.operate',
    ] as const satisfies PermissionRequirement,
  }
);
export const useToteHandoff = Object.assign(
  pickingMutation<ToteHandoffRequest>(orders.picking.handoffTote),
  {
    permission: [
      'fulfillment.warehouse.operate',
    ] as const satisfies PermissionRequirement,
  }
);
export const useReleaseTote = Object.assign(
  pickingMutation<ReleaseToteRequest>(orders.picking.releaseTote),
  {
    permission: [
      'fulfillment.warehouse.operate',
    ] as const satisfies PermissionRequirement,
  }
);

// ===== Waybill (운송장) 발급 =====

export const useIssueWaybill = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      shipmentId,
      data,
      idempotencyKey,
    }: {
      shipmentId: string;
      data: IssueWaybillRequest;
      idempotencyKey?: string;
    }) => orders.waybills.issue(shipmentId, data, commandKey(idempotencyKey)),
    onSuccess: (_, { shipmentId }) =>
      invalidateShipment(queryClient, shipmentId),
  });
};
useIssueWaybill.permission = [
  'fulfillment.warehouse.operate',
] as const satisfies PermissionRequirement;

export const useRegisterManualWaybill = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      shipmentId,
      data,
      idempotencyKey,
    }: {
      shipmentId: string;
      data: RegisterManualWaybillRequest;
      idempotencyKey?: string;
    }) => orders.waybills.manual(shipmentId, data, commandKey(idempotencyKey)),
    onSuccess: (_, { shipmentId }) =>
      invalidateShipment(queryClient, shipmentId),
  });
};
useRegisterManualWaybill.permission = [
  'fulfillment.warehouse.operate',
] as const satisfies PermissionRequirement;

export const useReissueWaybill = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      shipmentId,
      data,
      idempotencyKey,
    }: {
      shipmentId: string;
      data: ReissueWaybillRequest;
      idempotencyKey?: string;
    }) => orders.waybills.reissue(shipmentId, data, commandKey(idempotencyKey)),
    // 서버가 기존 송장을 먼저 무효로 한 뒤 발급하므로 실패해도 송장 목록이 바뀌었을 수 있다
    onSettled: (_, __, { shipmentId }) =>
      invalidateShipment(queryClient, shipmentId),
  });
};
useReissueWaybill.permission = [
  'fulfillment.warehouse.operate',
] as const satisfies PermissionRequirement;

export const useVoidWaybill = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      waybillId,
      data,
      idempotencyKey,
    }: {
      waybillId: string;
      shipmentId?: string;
      data: VoidWaybillRequest;
      idempotencyKey?: string;
    }) => orders.waybills.void(waybillId, data, commandKey(idempotencyKey)),
    onSuccess: (_, vars) => {
      if (vars.shipmentId) invalidateShipment(queryClient, vars.shipmentId);
    },
  });
};
useVoidWaybill.permission = [
  'fulfillment.shipment.reopen',
] as const satisfies PermissionRequirement;

// 멈춘 발급을 운영자가 끊는다. 서버 스코프가 void(shipment.reopen)보다 넓은 warehouse.operate 인 것은 의도다(#914) —
// 현장에서 막혔을 때 관리자를 기다리지 않고 풀어야 한다.
export const useAbandonWaybill = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      waybillId,
      data,
      idempotencyKey,
    }: {
      waybillId: string;
      shipmentId: string;
      data: AbandonWaybillRequest;
      idempotencyKey?: string;
    }) => orders.waybills.abandon(waybillId, data, commandKey(idempotencyKey)),
    // 실패(409 — 그 사이 등록됐거나 이미 끝남)여도 지금 상태가 답이라 다시 읽는다.
    onSettled: (_, __, vars) =>
      invalidateShipment(queryClient, vars.shipmentId),
  });
};
useAbandonWaybill.permission = [
  'fulfillment.warehouse.operate',
] as const satisfies PermissionRequirement;

// 멈춘 발급(pending/allocated)을 같은 번호로 이어 간다. 출고 준비 «이어서 처리»와 같은 서버 경로다 —
// 활성 행이 있으면 그 행을 다시 몰고, 그 사이 없어졌으면 새로 발급한다.
export const useResumeWaybill = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      shipmentId,
      idempotencyKey,
    }: {
      shipmentId: string;
      idempotencyKey?: string;
    }) =>
      orders.outboundPreparation.issueWaybills({
        data: { shipmentIds: [shipmentId] },
        idempotencyKey: commandKey(idempotencyKey),
      }),
    onSettled: (_, __, { shipmentId }) =>
      invalidateShipment(queryClient, shipmentId),
  });
};
useResumeWaybill.permission = [
  'fulfillment.warehouse.operate',
] as const satisfies PermissionRequirement;

export const useBatchIssueWaybills = () =>
  useMutation({
    mutationFn: ({
      data,
      idempotencyKey,
    }: {
      data: IssueBatchWaybillRequest;
      idempotencyKey?: string;
    }) => orders.waybills.batch(data, commandKey(idempotencyKey)),
  });
useBatchIssueWaybills.permission = [
  'fulfillment.warehouse.operate',
] as const satisfies PermissionRequirement;

// ===== 반영 대기 채널 변경 닫기 (#1016 6번 행) =====
// 성공이든 409(그 사이 superseded·이미 닫힘)든 목록을 다시 불러온다 — 409 면 지금 상태가 답이다.

// 무시·다시 확인: 409(이미 닫힘·새 변경에 대체됨)는 다시 읽은 목록이 답이라 알리지 않고, 그 밖의 실패만 알린다.
// toast 를 mutate 호출별 콜백이 아니라 여기 두는 건, 호출별 콜백은 마지막 호출에만 불려 다른 행을 연달아 누르면 앞 실패가 묻히기 때문이다.
export const useDismissChannelChange = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, note }: { id: string; note?: string }) =>
      orders.amendments.dismiss(id, note),
    onError: (error) => {
      if (!isConflict(error)) toast.error('무시하지 못했습니다.');
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: orderQueryKeys.amendments });
    },
  });
};
useDismissChannelChange.permission = [
  'order.order.write',
] as const satisfies PermissionRequirement;

export const useResyncChannelChange = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => orders.amendments.resync(id),
    onError: (error) => {
      if (!isConflict(error)) toast.error('다시 확인을 요청하지 못했습니다.');
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: orderQueryKeys.amendments });
    },
  });
};
useResyncChannelChange.permission = [
  'order.order.write',
] as const satisfies PermissionRequirement;

/** 채널 취소 정산 [다시 시도] (#1016 36번 재설계) */
export const useRetryCancelSettlement = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: {
      salesOrderId: string;
      requestId: string;
      alreadyRefundedAmount?: number;
    }) =>
      orders.salesOrders.retryCancelSettlement(
        v.salesOrderId,
        v.requestId,
        v.alreadyRefundedAmount
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['order-progress'] });
      queryClient.invalidateQueries({ queryKey: ['sales-orders'] });
    },
  });
};
useRetryCancelSettlement.permission = [
  'payment.refund.execute',
] as const satisfies PermissionRequirement;

/** 채널 취소 정산 [계좌 송금으로 환불] */
export const useManualRefundCancelSettlement = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: { salesOrderId: string; requestId: string }) =>
      orders.salesOrders.manualRefundCancelSettlement(
        v.salesOrderId,
        v.requestId
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['order-progress'] });
      queryClient.invalidateQueries({ queryKey: ['sales-orders'] });
    },
  });
};
useManualRefundCancelSettlement.permission = [
  'payment.refund.execute',
] as const satisfies PermissionRequirement;

export const useAddHighlightPhrase = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (phrase: string) => orders.deliveryMessages.addPhrase(phrase),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.allDeliveryMessages,
      }),
  });
};
useAddHighlightPhrase.permission = [
  'order.delivery_message_phrase.write',
] as const satisfies PermissionRequirement;

export const usePreviewSellmateWaybills = () =>
  useMutation({
    mutationFn: (body: SellmateWaybillUpload) => orders.sellmateWaybills.preview(body),
  });
usePreviewSellmateWaybills.permission = [
  'order.sellmate_waybill.write',
] as const satisfies PermissionRequirement;

export const useApplySellmateWaybills = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (body: SellmateWaybillUpload) => orders.sellmateWaybills.apply(body),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.sellmateWaybillUploads,
      }),
  });
};
useApplySellmateWaybills.permission = [
  'order.sellmate_waybill.write',
] as const satisfies PermissionRequirement;

export const useCorrectSellmateWaybill = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      body,
      idempotencyKey,
    }: {
      body: SellmateWaybillCorrectionRequest;
      idempotencyKey: string;
    }) => orders.sellmateWaybills.correct(body, idempotencyKey),
    // 주문 목록·상자 정보·업로드 송장 이력이 모두 이 송장을 보여 준다
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ['sales-orders'] }),
  });
};
useCorrectSellmateWaybill.permission = [
  'order.sellmate_waybill.write',
] as const satisfies PermissionRequirement;

export const useRemoveHighlightPhrase = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => orders.deliveryMessages.removePhrase(id),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.allDeliveryMessages,
      }),
  });
};
useRemoveHighlightPhrase.permission = [
  'order.delivery_message_phrase.write',
] as const satisfies PermissionRequirement;
