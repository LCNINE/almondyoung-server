// src/lib/services/inventory/mutations.ts
'use client';

import { useRef } from 'react';
import { useMutation, useQueryClient, type NetworkMode } from '@tanstack/react-query';
import { inventoryQueryKeys, skuStockSummaries } from './query-keys';
import {
  inboundOperationInvalidationKeys,
  lineExecutionInvalidationKeys,
} from './line-execution-invalidation';
import { isCustomError } from '../../api/customError';
import { parseServerError } from '../../api/server-error';
import { isSkuGroupMemberMoved } from './sku-group-errors';
import { stocksClient } from '../../api/domains/inventory/stocks.client';
import { skusClient } from '../../api/domains/inventory/skus.client';
import { skuGroupsClient } from '../../api/domains/inventory/sku-groups.client';
import { warehousesClient } from '../../api/domains/inventory/warehouses.client';
import { deliveryProfilesClient } from '../../api/domains/inventory/delivery-profiles.client';
import { stocktakingClient } from '../../api/domains/inventory/stocktaking.client';
import { suppliersClient } from '../../api/domains/inventory/suppliers.client';
import { supplierCategoriesClient } from '../../api/domains/inventory/supplier-categories.client';
import { holdersClient } from '../../api/domains/inventory/holders.client';
import { locationsClient } from '../../api/domains/inventory/locations.client';
import { purchaseOrdersClient } from '../../api/domains/inventory/purchase-orders.client';
import { inboundClient } from '../../api/domains/inventory/inbound.client';
import { movementClient } from '../../api/domains/inventory/movement.client';
import { warehouseTransfersClient } from '../../api/domains/inventory/warehouse-transfers.client';
import { replenishmentClient, SKU_OVERRIDES_MAX_LIMIT } from '../../api/domains/inventory/replenishment.client';
import { labelsClient, type LocationLabelsRequest, type SkuLabelsRequest } from '../../api/domains/inventory/labels.client';
import type {
  AdjustStockDto,
  UpdateStockEventRequest,
  CancelStockEventRequest,
  CreateSkuDto,
  UpdateSkuDto,
  AddBarcodeDto,
  CreateWarehouseDto,
  UpdateWarehouseDto,
  CreateDeliveryProfileDto,
  UpdateDeliveryProfileDto,
  CreateSkuGroupDto,
  UpdateSkuGroupDto,
  BulkAddSkusToGroupDto,
  CreateStocktakingSessionRequest,
  ScanLocationRequest,
  ScanProductRequest,
  UpdateLineCountRequest,
  GenerateAdjustmentsRequest,
  CreateSupplierRequest,
  UpdateSupplierRequest,
  CreateSupplierCategoryRequest,
  UpdateSupplierCategoryRequest,
  CreateHolderRequest,
  UpdateHolderRequest,
  CreateColumnRequest,
  UpdateColumnRequest,
  CreateRackRequest,
  UpdateRackRequest,
  CreateZoneLocationRequest,
  UpdateLocationRequest,
  AddCustomBinRequest,
  CreatePurchaseOrderRequest,
  UpdatePurchaseOrderLinesRequest,
  OrderPurchaseOrderLineRequest,
  MarkLineUnavailableRequest,
  CancelPurchaseOrderRequest,
  AddToCartRequest,
  UpdateCartItemRequest,
  CreatePurchaseOrderFromCartRequest,
  SimpleInboundDto,
  IndividualInboundDto,
  VerifyBarcodeRequest,
  ReturnInboundDto,
  CancelInboundDto,
  UpdateInboundLineMemoDto,
  ReceivePurchaseOrderRequest,
  CancelPurchaseOrderReceiptLineRequest,
  ShortClosePurchaseOrderLineRequest,
  UpdatePurchaseOrderLineExpectedArrivalRequest,
  MoveBatchRequestDto,
  CreateTransferOrderRequest,
  UpdateReplenishmentSettingsDto,
  GradeRuleDto,
  UpsertLeadTimeRuleDto,
  UpsertSkuOverrideDto,
} from '../../types/dto/inventory';
import type { PermissionRequirement } from '@/lib/auth/mutation-permission';

/**
 * 멱등 키 수명주기를 관리하는 mutation 래퍼 (P2-4, 스펙 §5).
 * - 키를 보낸 내용과 함께 ref 로 유지: 네트워크 오류 후 같은 내용의 재클릭이 같은 키 재사용 → 서버 replay
 *   (전역 mutation 기본값이 retry:false 라 자동 재시도는 없다 — #963)
 * - 내용이 바뀌면 새 키: 서버는 같은 키에 다른 내용이 오면 409 로 거절한다
 * - 성공 시 키 교체(다음 제출은 새 작업), 4xx 시 교체(서버 미커밋 확정)
 * - 네트워크/타임아웃/5xx 는 키 유지: 서버가 커밋했을 수 있으므로 재시도가 replay 돼야 함
 */
function useIdempotentMutation<TVars, TData>(opts: {
  mutationFn: (vars: TVars, idempotencyKey: string) => Promise<TData>;
  onSuccess?: (data: TData, vars: TVars) => void | Promise<void>;
  onSettled?: (data: TData | undefined, error: Error | null, vars: TVars) => void | Promise<void>;
  networkMode?: NetworkMode;
  /** 408 뒤에도 키를 지킨다. 다시 보내기를 안내하는 화면만 켠다 */
  keepKeyOnTimeout?: boolean;
}) {
  const sent = useRef<{ content: string; key: string } | null>(null);

  const keyFor = (vars: TVars) => {
    const content = JSON.stringify(vars);

    if (sent.current?.content !== content) {
      sent.current = { content, key: crypto.randomUUID() };
    }

    return sent.current.key;
  };

  const forget = (vars: TVars) => {
    if (sent.current?.content === JSON.stringify(vars)) sent.current = null;
  };

  return useMutation({
    ...(opts.networkMode && { networkMode: opts.networkMode }),
    mutationFn: (vars: TVars) => opts.mutationFn(vars, keyFor(vars)),
    onSuccess: (data, vars) => {
      forget(vars);

      return opts.onSuccess?.(data, vars);
    },
    onError: (error, vars) => {
      const unsure = opts.keepKeyOnTimeout && isCustomError(error) && error.statusCode === 408;

      if (isCustomError(error) && error.statusCode < 500 && !unsure) forget(vars);
    },
    onSettled: (data, error, vars) => opts.onSettled?.(data, error, vars),
  });
}

// 저장 전에 시작한 조회가 늦게 끝나 옛 값을 새 값처럼 남기지 않게, 무효화 전에 멈춘다
async function cancelReads(
  queryClient: ReturnType<typeof useQueryClient>,
  keys: readonly (readonly unknown[])[]
) {
  await Promise.all(keys.map((queryKey) => queryClient.cancelQueries({ queryKey })));
}

type StockWriteOptions = {
  networkMode?: NetworkMode;
  refreshStocks?: false;
};

export const useAdjustStock = ({ networkMode, refreshStocks }: StockWriteOptions = {}) => {
  const queryClient = useQueryClient();
  return useMutation({
    ...(networkMode && { networkMode }),
    mutationFn: (data: AdjustStockDto) => stocksClient.adjustStock(data),
    onSuccess: () => {
      if (refreshStocks === false) return;

      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.stocks });
      queryClient.invalidateQueries({ queryKey: ['stocks', 'summary'] });
    },
  });
};
useAdjustStock.permission = ['inventory.stock.adjust'] as const satisfies PermissionRequirement;

async function isStockEventGone(eventId: string): Promise<boolean> {
  try {
    await stocksClient.getStockEvent(eventId);

    return false;
  } catch (err) {
    const { status, code } = parseServerError(err);

    return status === 404 && code === 'NOT_FOUND';
  }
}

export const useCancelStockEvent = ({ networkMode, refreshStocks }: StockWriteOptions = {}) => {
  const queryClient = useQueryClient();
  const unsure = useRef(new Set<string>());

  return useMutation({
    ...(networkMode && { networkMode }),
    mutationFn: async (data: CancelStockEventRequest) => {
      const { eventId } = data;

      try {
        await stocksClient.cancelStockEvent(data);
      } catch (err) {
        const { status } = parseServerError(err);
        const lost = status === null || status === 408 || status >= 500;

        if (lost) unsure.current.add(eventId);

        // 멱등 키가 없어, 앞 요청이 이미 취소한 기록도 다시 보내면 거절된다
        const maybeDone = lost || (status === 409 && unsure.current.has(eventId));

        if (!maybeDone || !(await isStockEventGone(eventId))) throw err;
      }

      unsure.current.delete(eventId);
    },
    onSettled: () => {
      if (refreshStocks === false) return;

      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.stocks });
      queryClient.invalidateQueries({ queryKey: ['stocks', 'summary'] });
      queryClient.invalidateQueries({ queryKey: ['stocks', 'history'] });
      queryClient.invalidateQueries(skuStockSummaries);
    },
  });
};
useCancelStockEvent.permission = ['inventory.stock.adjust'] as const satisfies PermissionRequirement;

export const useUpdateStockEvent = () => {
  const queryClient = useQueryClient();
  return useIdempotentMutation({
    mutationFn: (data: UpdateStockEventRequest, idempotencyKey) =>
      stocksClient.updateStockEvent({ ...data, idempotencyKey }),
    onSettled: async (_res, _err, { eventId }) => {
      // 입고 기록은 입고 상세와 발주의 받은 수량도 함께 바뀐다
      const keys = [...lineExecutionInvalidationKeys(eventId), inventoryQueryKeys.stocks];

      await Promise.all([cancelReads(queryClient, keys), queryClient.cancelQueries(skuStockSummaries)]);

      for (const queryKey of keys) queryClient.invalidateQueries({ queryKey });

      queryClient.invalidateQueries(skuStockSummaries);
    },
  });
};
useUpdateStockEvent.permission = [
  'inventory.stock.operate',
  'inventory.stock.adjust',
] as const satisfies PermissionRequirement;

export const useCreateSku = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateSkuDto) => skusClient.createSku(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.skusRoot });
    },
  });
};
useCreateSku.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useUpdateSku = (options?: { networkMode?: NetworkMode }) => {
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: ({ id, data }: { id: string; data: UpdateSkuDto }) =>
      skusClient.updateSku(id, data),
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.skusRoot });
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.sku(id) });
    },
  });
};
useUpdateSku.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useDeleteSku = (options?: { networkMode?: NetworkMode }) => {
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: (id: string) => skusClient.deleteSku(id),
    onSuccess: (_, id) => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.skusRoot });
      queryClient.removeQueries({ queryKey: inventoryQueryKeys.sku(id) });
    },
  });
};
useDeleteSku.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useAddBarcode = (options?: { networkMode?: NetworkMode }) => {
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: ({ skuId, data }: { skuId: string; data: AddBarcodeDto }) =>
      skusClient.addBarcode(skuId, data),
    onSuccess: (_, { skuId }) => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.sku(skuId) });
    },
  });
};
useAddBarcode.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useRemoveBarcode = (options?: { networkMode?: NetworkMode }) => {
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: ({ skuId, barcodeId }: { skuId: string; barcodeId: string }) =>
      skusClient.removeBarcode(skuId, barcodeId),
    onSuccess: (_, { skuId }) => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.sku(skuId) });
    },
  });
};
useRemoveBarcode.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useCreateWarehouse = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateWarehouseDto) => warehousesClient.createWarehouse(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.warehouses });
    },
  });
};
useCreateWarehouse.permission = ['inventory.warehouse.write'] as const satisfies PermissionRequirement;

export const useUpdateWarehouse = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: UpdateWarehouseDto }) =>
      warehousesClient.updateWarehouse(id, data),
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.warehouses });
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.warehouse(id) });
    },
  });
};
useUpdateWarehouse.permission = ['inventory.warehouse.write'] as const satisfies PermissionRequirement;

export const useCreateDeliveryProfile = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateDeliveryProfileDto) => deliveryProfilesClient.create(data),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.deliveryProfiles }),
  });
};
useCreateDeliveryProfile.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useUpdateDeliveryProfile = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: UpdateDeliveryProfileDto }) =>
      deliveryProfilesClient.update(id, data),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.deliveryProfiles }),
  });
};
useUpdateDeliveryProfile.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useDeleteDeliveryProfile = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deliveryProfilesClient.remove(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.deliveryProfiles }),
  });
};
useDeleteDeliveryProfile.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useCreateSupplier = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateSupplierRequest) => suppliersClient.create(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.suppliersRoot });
    },
  });
};
useCreateSupplier.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useUpdateSupplier = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: UpdateSupplierRequest }) =>
      suppliersClient.update(id, data),
    onSuccess: (_result, { id }) => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.suppliersRoot });
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.supplier(id) });
    },
  });
};
useUpdateSupplier.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useDeleteSupplier = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => suppliersClient.delete(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.suppliersRoot });
    },
  });
};
useDeleteSupplier.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useCreateSupplierCategory = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateSupplierCategoryRequest) => supplierCategoriesClient.create(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.supplierCategories() });
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.supplierFilterOptions() });
    },
  });
};
useCreateSupplierCategory.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useUpdateSupplierCategory = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: UpdateSupplierCategoryRequest }) =>
      supplierCategoriesClient.update(id, data),
    onSuccess: (_result, { id }) => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.supplierCategories() });
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.supplierCategory(id) });
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.supplierFilterOptions() });
    },
  });
};
useUpdateSupplierCategory.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useDeleteSupplierCategory = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => supplierCategoriesClient.delete(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.supplierCategories() });
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.supplierFilterOptions() });
    },
  });
};
useDeleteSupplierCategory.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useCreateHolder = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateHolderRequest) => holdersClient.create(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.holdersRoot });
    },
  });
};
useCreateHolder.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useUpdateHolder = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: UpdateHolderRequest }) =>
      holdersClient.update(id, data),
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.holdersRoot });
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.holder(id) });
    },
  });
};
useUpdateHolder.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useDeleteHolder = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => holdersClient.delete(id),
    onSuccess: (_, id) => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.holdersRoot });
      queryClient.removeQueries({ queryKey: inventoryQueryKeys.holder(id) });
    },
  });
};
useDeleteHolder.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

// 로케이션 관련 mutations
export const useCreateColumn = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ warehouseId, data }: { warehouseId: string; data: CreateColumnRequest }) =>
      locationsClient.columns.create(warehouseId, data),
    onSuccess: (_, { warehouseId }) => {
      queryClient.invalidateQueries({ queryKey: ['locations', warehouseId] });
    },
  });
};
useCreateColumn.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useUpdateColumn = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ columnId, data }: { columnId: string; data: UpdateColumnRequest }) =>
      locationsClient.columns.update(columnId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['locations'] });
    },
  });
};
useUpdateColumn.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useCreateRack = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ warehouseId, data }: { warehouseId: string; data: CreateRackRequest }) =>
      locationsClient.racks.create(warehouseId, data),
    onSuccess: (_, { warehouseId }) => {
      queryClient.invalidateQueries({ queryKey: ['locations', warehouseId] });
    },
  });
};
useCreateRack.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useUpdateRack = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ rackId, data }: { rackId: string; data: UpdateRackRequest }) =>
      locationsClient.racks.update(rackId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['locations'] });
    },
  });
};
useUpdateRack.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useCreateZoneLocation = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ warehouseId, data }: { warehouseId: string; data: CreateZoneLocationRequest }) =>
      locationsClient.zones.create(warehouseId, data),
    onSuccess: (_, { warehouseId }) => {
      queryClient.invalidateQueries({ queryKey: ['locations', warehouseId] });
    },
  });
};
useCreateZoneLocation.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useUpdateLocation = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: UpdateLocationRequest }) =>
      locationsClient.update(id, data),
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: ['locations'] });
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.location(id) });
    },
  });
};
useUpdateLocation.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useCreateShelf = () => {
  const queryClient = useQueryClient();

  return useMutation({
    networkMode: 'always',
    mutationFn: ({ warehouseId, code }: { warehouseId: string; code: string }) =>
      locationsClient.createShelf(warehouseId, code),
    onSettled: (_data, _error, { warehouseId }) => {
      void queryClient.invalidateQueries({ queryKey: ['locations', warehouseId] });
      void queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.labelQueue });
    },
  });
};
useCreateShelf.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useAddCustomBin = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ warehouseId, data }: { warehouseId: string; data: AddCustomBinRequest }) =>
      locationsClient.customBins.add(warehouseId, data),
    onSuccess: (_, { warehouseId }) => {
      queryClient.invalidateQueries({ queryKey: ['locations', warehouseId] });
    },
  });
};
useAddCustomBin.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

// SKU 그룹 관련 mutations
export const useCreateSkuGroup = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateSkuGroupDto) => skuGroupsClient.createSkuGroup(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.skuGroups });
    },
  });
};
useCreateSkuGroup.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useUpdateSkuGroup = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: UpdateSkuGroupDto }) =>
      skuGroupsClient.updateSkuGroup(id, data),
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.skuGroups });
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.skuGroup(id) });
    },
  });
};
useUpdateSkuGroup.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useDeleteSkuGroup = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => skuGroupsClient.deleteSkuGroup(id),
    onSuccess: (_, id) => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.skuGroups });
      queryClient.removeQueries({ queryKey: inventoryQueryKeys.skuGroup(id) });
    },
  });
};
useDeleteSkuGroup.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useDeleteEmptySkuGroup = () => {
  const queryClient = useQueryClient();

  return useMutation({
    networkMode: 'always',
    mutationFn: (id: string) => skuGroupsClient.deleteEmptySkuGroup(id),
    onSuccess: (_, id) => {
      queryClient.removeQueries({ queryKey: inventoryQueryKeys.skuGroup(id) });
    },
  });
};
useDeleteEmptySkuGroup.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useAddSkuToGroup = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ groupId, skuId }: { groupId: string; skuId: string }) =>
      skuGroupsClient.addSkuToGroup(groupId, { skuId }),
    onSuccess: (_, { groupId }) => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.skuGroups });
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.skuGroupMembers(groupId) });
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.skusRoot });
    },
  });
};
useAddSkuToGroup.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useBulkAddSkusToGroup = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ groupId, data }: { groupId: string; data: BulkAddSkusToGroupDto }) =>
      skuGroupsClient.bulkAddSkusToGroup(groupId, data),
    onSuccess: (_, { groupId }) => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.skuGroups });
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.skuGroupMembers(groupId) });
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.skusRoot });
    },
  });
};
useBulkAddSkusToGroup.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useRemoveSkuFromGroup = () => {
  const queryClient = useQueryClient();
  const refresh = (groupId: string) => {
    queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.skuGroups });
    queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.skuGroupMembers(groupId) });
    queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.skusRoot });
  };

  return useMutation({
    mutationFn: ({ skuId, groupId }: { skuId: string; groupId: string }) =>
      skuGroupsClient.removeSkuFromGroup(skuId, groupId),
    onSuccess: (_, { groupId }) => refresh(groupId),
    onError: (error, { groupId }) => {
      if (isSkuGroupMemberMoved(error)) {
        refresh(groupId);
      }
    },
  });
};
useRemoveSkuFromGroup.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

/** 라벨 그림을 만든다(읽기만 한다 — 무엇도 바꾸지 않아 무효화할 쿼리가 없다). 인쇄는 브라우저가 한다(#1539). */
export const useSkuLabelImages = () =>
  useMutation({ mutationFn: (data: SkuLabelsRequest) => labelsClient.skuLabelImages(data) });
useSkuLabelImages.permission = ['inventory.stock.read'] as const satisfies PermissionRequirement;

export const useLocationLabelImages = () =>
  useMutation({ mutationFn: (data: LocationLabelsRequest) => labelsClient.locationLabelImages(data) });
useLocationLabelImages.permission = ['inventory.stock.read'] as const satisfies PermissionRequirement;

// 재고 실사 관련 mutations
export const useCreateStocktakingSession = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateStocktakingSessionRequest) =>
      stocktakingClient.createSession(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['inventory', 'stocktaking', 'sessions'] });
    },
  });
};
useCreateStocktakingSession.permission = ['inventory.stock.operate'] as const satisfies PermissionRequirement;

export const useStartStocktakingSession = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => stocktakingClient.startSession(id),
    onSuccess: (_, id) => {
      queryClient.invalidateQueries({ queryKey: ['inventory', 'stocktaking', 'sessions'] });
      queryClient.invalidateQueries({
        queryKey: inventoryQueryKeys.stocktakingSession(id),
      });
    },
  });
};
useStartStocktakingSession.permission = ['inventory.stock.operate'] as const satisfies PermissionRequirement;

export const useScanLocation = () => {
  return useMutation({
    mutationFn: (data: ScanLocationRequest) => stocktakingClient.scanLocation(data),
  });
};
useScanLocation.permission = ['inventory.stock.operate'] as const satisfies PermissionRequirement;

export const useScanProduct = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: ScanProductRequest) => stocktakingClient.scanProduct(data),
    onSuccess: (_, vars) => {
      queryClient.invalidateQueries({
        queryKey: inventoryQueryKeys.stocktakingVariances(vars.sessionId),
      });
    },
  });
};
useScanProduct.permission = ['inventory.stock.operate'] as const satisfies PermissionRequirement;

export const useUpdateLineCount = () => {
  return useMutation({
    mutationFn: ({ lineId, data }: { lineId: string; data: UpdateLineCountRequest }) =>
      stocktakingClient.updateLineCount(lineId, data),
  });
};
useUpdateLineCount.permission = ['inventory.stock.operate'] as const satisfies PermissionRequirement;

export const useGenerateAdjustments = () => {
  return useMutation({
    mutationFn: ({ sessionId, data }: { sessionId: string; data?: GenerateAdjustmentsRequest }) =>
      stocktakingClient.generateAdjustments(sessionId, data),
  });
};
useGenerateAdjustments.permission = ['inventory.stock.operate'] as const satisfies PermissionRequirement;

export const useCompleteStocktakingSession = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ sessionId, data }: { sessionId: string; data: { idempotencyKey: string; previewToken: string } }) => stocktakingClient.completeSession(sessionId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['inventory', 'stocktaking', 'sessions'] });
    },
  });
};
useCompleteStocktakingSession.permission = ['inventory.stock.adjust'] as const satisfies PermissionRequirement;

// 발주 관련 뮤테이션
export const useCreatePurchaseOrder = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreatePurchaseOrderRequest) => purchaseOrdersClient.create(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.purchaseOrdersRoot });
    },
  });
};
useCreatePurchaseOrder.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useCreatePurchaseOrderFromCart = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreatePurchaseOrderFromCartRequest) =>
      purchaseOrdersClient.createFromCart(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.purchaseOrdersRoot });
      // purchaseOrdersRoot 가 이미 cart 쿼리도 덮지만, 의도를 남기려고 남겨둔다.
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.purchaseOrderCart() });
    },
  });
};
useCreatePurchaseOrderFromCart.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useUpdatePurchaseOrderLines = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: UpdatePurchaseOrderLinesRequest }) =>
      purchaseOrdersClient.updateLines(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.purchaseOrdersRoot });
    },
  });
};
useUpdatePurchaseOrderLines.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useOrderPurchaseOrderLine = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      poId,
      skuId,
      data,
    }: {
      poId: string;
      skuId: string;
      data: OrderPurchaseOrderLineRequest;
    }) => purchaseOrdersClient.orderLine(poId, skuId, data),
    // onSettled — 실패(특히 409)에도 무효화한다. 이미 남이 실행한 라인을 409 로
    // 되돌려받았을 때 목록이 여전히 requested+버튼을 보여주면 무한 재시도가
    // 가능해진다. 서버는 커밋됐는데 응답만 유실된 요청(타임아웃·5xx)도 실패로
    // 끝나므로, 그때 옛 화면을 남기지 않으려면 역시 무효화가 필요하다.
    onSettled: (_res, _err, { poId }) => {
      for (const queryKey of lineExecutionInvalidationKeys(poId)) {
        queryClient.invalidateQueries({ queryKey });
      }
    },
  });
};
useOrderPurchaseOrderLine.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useMarkPurchaseOrderLineUnavailable = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      poId,
      skuId,
      data,
    }: {
      poId: string;
      skuId: string;
      data: MarkLineUnavailableRequest;
    }) => purchaseOrdersClient.markLineUnavailable(poId, skuId, data),
    // onSettled — 실패(특히 409)에도 무효화한다. 이미 남이 실행한 라인을 409 로
    // 되돌려받았을 때 목록이 여전히 requested+버튼을 보여주면 무한 재시도가
    // 가능해진다. 서버는 커밋됐는데 응답만 유실된 요청(타임아웃·5xx)도 실패로
    // 끝나므로, 그때 옛 화면을 남기지 않으려면 역시 무효화가 필요하다.
    onSettled: (_res, _err, { poId }) => {
      for (const queryKey of lineExecutionInvalidationKeys(poId)) {
        queryClient.invalidateQueries({ queryKey });
      }
    },
  });
};
useMarkPurchaseOrderLineUnavailable.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useCancelPurchaseOrder = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      poId,
      data,
    }: {
      poId: string;
      data: CancelPurchaseOrderRequest;
    }) => purchaseOrdersClient.cancel(poId, data),
    onSettled: (_res, _err, { poId }) => {
      for (const queryKey of lineExecutionInvalidationKeys(poId)) {
        queryClient.invalidateQueries({ queryKey });
      }
    },
  });
};
useCancelPurchaseOrder.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useSetSupplierNotification = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ inspectionId, notified }: { poId: string; inspectionId: string; notified: boolean }) =>
      purchaseOrdersClient.setSupplierNotification(inspectionId, notified),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.purchaseOrdersRoot });
    },
  });
};
useSetSupplierNotification.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useReceivePurchaseOrder = () => {
  const queryClient = useQueryClient();
  return useIdempotentMutation({
    mutationFn: ({ poId, ...data }: ReceivePurchaseOrderRequest & { poId: string }, idempotencyKey) =>
      purchaseOrdersClient.receive(poId, { ...data, idempotencyKey }),
    onSettled: (_res, _err, { poId }) => {
      for (const queryKey of [...lineExecutionInvalidationKeys(poId), inventoryQueryKeys.stocks]) {
        queryClient.invalidateQueries({ queryKey });
      }
    },
  });
};
useReceivePurchaseOrder.permission = ['inventory.stock.operate'] as const satisfies PermissionRequirement;

export const useCancelPurchaseOrderReceiptLine = () => {
  const queryClient = useQueryClient();
  return useIdempotentMutation({
    keepKeyOnTimeout: true,
    mutationFn: (data: CancelPurchaseOrderReceiptLineRequest, idempotencyKey) =>
      purchaseOrdersClient.cancelReceiptLine({ ...data, idempotencyKey }),
    onSettled: async (_res, _err, { receiptLineId }) => {
      const keys = [...lineExecutionInvalidationKeys(receiptLineId), inventoryQueryKeys.stocks];

      await cancelReads(queryClient, keys);

      for (const queryKey of keys) queryClient.invalidateQueries({ queryKey });

      queryClient.invalidateQueries(skuStockSummaries);
    },
  });
};
useCancelPurchaseOrderReceiptLine.permission = ['inventory.stock.operate'] as const satisfies PermissionRequirement;

export const useShortClosePurchaseOrderLine = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ poId, skuId, data }: { poId: string; skuId: string; data: ShortClosePurchaseOrderLineRequest }) =>
      purchaseOrdersClient.shortCloseLine(poId, skuId, data),
    onSettled: (_res, _err, { poId }) => {
      for (const queryKey of lineExecutionInvalidationKeys(poId)) queryClient.invalidateQueries({ queryKey });
    },
  });
};
useShortClosePurchaseOrderLine.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useUpdatePurchaseOrderLineExpectedArrival = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ poId, skuId, data }: { poId: string; skuId: string; data: UpdatePurchaseOrderLineExpectedArrivalRequest }) =>
      purchaseOrdersClient.updateLineExpectedArrival(poId, skuId, data),
    onSettled: (_res, _err, { poId }) => {
      for (const queryKey of lineExecutionInvalidationKeys(poId)) queryClient.invalidateQueries({ queryKey });
    },
  });
};
useUpdatePurchaseOrderLineExpectedArrival.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useAddToCart = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: AddToCartRequest) => purchaseOrdersClient.cart.add(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.purchaseOrderCart() });
      // 카트에 담겨도 원장은 안 변하므로 제안이 사라지진 않지만, 목록의 신선도 기대를 맞춘다.
      queryClient.invalidateQueries({ queryKey: ['replenishment'] });
    },
  });
};
useAddToCart.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useCreateTransferOrder = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateTransferOrderRequest) => warehouseTransfersClient.create(data),
    onSuccess: () => {
      // 초안이 생기면 이동가능이 줄어 제안이 바뀐다.
      queryClient.invalidateQueries({ queryKey: ['replenishment'] });
    },
  });
};
useCreateTransferOrder.permission = ['inventory.stock.adjust'] as const satisfies PermissionRequirement;

export const useUpdateCartItem = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ itemId, data }: { itemId: string; data: UpdateCartItemRequest }) =>
      purchaseOrdersClient.cart.update(itemId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.purchaseOrderCart() });
    },
  });
};
useUpdateCartItem.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useRemoveCartItem = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (itemId: string) => purchaseOrdersClient.cart.remove(itemId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.purchaseOrderCart() });
    },
  });
};
useRemoveCartItem.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useClearCart = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (type?: string) => purchaseOrdersClient.cart.clear(type),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.purchaseOrderCart() });
    },
  });
};
useClearCart.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

// 입고 관련 뮤테이션
export const useSimpleInbound = ({ networkMode, refreshStocks }: StockWriteOptions = {}) => {
  const queryClient = useQueryClient();
  return useIdempotentMutation({
    networkMode,
    mutationFn: ({ idempotencyKey: ownKey, ...data }: SimpleInboundDto & { idempotencyKey?: string }, idempotencyKey) =>
      inboundClient.simple({ ...data, idempotencyKey: ownKey ?? idempotencyKey }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.inbounds });

      if (refreshStocks === false) return;

      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.stocks });
    },
  });
};
useSimpleInbound.permission = ['inventory.stock.operate'] as const satisfies PermissionRequirement;

export const useSimpleFullscanInbound = () => {
  const queryClient = useQueryClient();
  return useIdempotentMutation({
    mutationFn: (data: SimpleInboundDto, idempotencyKey) => inboundClient.simpleFullscan({ ...data, idempotencyKey }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.inbounds });
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.stocks });
    },
  });
};
useSimpleFullscanInbound.permission = ['inventory.stock.operate'] as const satisfies PermissionRequirement;

export const useIndividualInbound = () => {
  const queryClient = useQueryClient();
  return useIdempotentMutation({
    mutationFn: (data: IndividualInboundDto, idempotencyKey) => inboundClient.individual({ ...data, idempotencyKey }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.inbounds });
      queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.stocks });
    },
  });
};
useIndividualInbound.permission = ['inventory.stock.operate'] as const satisfies PermissionRequirement;

export const useVerifyBarcode = () => {
  return useMutation({
    mutationFn: (data: VerifyBarcodeRequest) => inboundClient.verifyBarcode(data),
  });
};
useVerifyBarcode.permission = ['inventory.stock.operate'] as const satisfies PermissionRequirement;

export const useReturnInbound = () => {
  const queryClient = useQueryClient();
  return useIdempotentMutation({
    keepKeyOnTimeout: true,
    mutationFn: (data: ReturnInboundDto, idempotencyKey) => inboundClient.return({ ...data, idempotencyKey }),
    onSettled: async () => {
      const keys = [...inboundOperationInvalidationKeys(), inventoryQueryKeys.stocks];

      await cancelReads(queryClient, keys);

      for (const queryKey of keys) queryClient.invalidateQueries({ queryKey });

      queryClient.invalidateQueries(skuStockSummaries);
    },
  });
};
useReturnInbound.permission = ['inventory.stock.operate'] as const satisfies PermissionRequirement;

export const useCancelInbound = () => {
  const queryClient = useQueryClient();
  return useIdempotentMutation({
    keepKeyOnTimeout: true,
    mutationFn: (data: CancelInboundDto, idempotencyKey) => inboundClient.cancel({ ...data, idempotencyKey }),
    onSettled: async () => {
      const keys = [...inboundOperationInvalidationKeys(), inventoryQueryKeys.stocks];

      await cancelReads(queryClient, keys);

      for (const queryKey of keys) queryClient.invalidateQueries({ queryKey });

      queryClient.invalidateQueries(skuStockSummaries);
    },
  });
};
useCancelInbound.permission = ['inventory.stock.operate'] as const satisfies PermissionRequirement;

export const useUpdateInboundLineMemo = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ lineId, data }: { lineId: string; data: UpdateInboundLineMemoDto }) =>
      inboundClient.lines.memo(lineId, data),
    onSuccess: async () => {
      const keys = [...inboundOperationInvalidationKeys(), inventoryQueryKeys.stocks];

      await cancelReads(queryClient, keys);

      for (const queryKey of keys) queryClient.invalidateQueries({ queryKey });
    },
  });
};
useUpdateInboundLineMemo.permission = ['inventory.stock.operate'] as const satisfies PermissionRequirement;

// ===== 즉시 이동(Movement) =====

export const useMoveImmediately = (options?: { networkMode?: NetworkMode }) => {
  const queryClient = useQueryClient();
  return useIdempotentMutation({
    ...options,
    mutationFn: ({ idempotencyKey: ownKey, ...data }: MoveBatchRequestDto & { idempotencyKey?: string }, idempotencyKey) =>
      movementClient.moveImmediately({ ...data, idempotencyKey: ownKey ?? idempotencyKey }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['inventory', 'movement', 'history'] });
    },
  });
};
useMoveImmediately.permission = ['inventory.stock.operate'] as const satisfies PermissionRequirement;

// ===== 보충 규칙(#743 B) =====

function invalidateReplenishmentRules(queryClient: ReturnType<typeof useQueryClient>) {
  queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.replenishmentRulesRoot });
  // 규칙은 제안에 즉시 반영된다(스펙 §6 「반영 시점」) — 제안 캐시도 버린다.
  queryClient.invalidateQueries({ queryKey: ['replenishment'] });
}

export const useUpdateReplenishmentSettings = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (dto: UpdateReplenishmentSettingsDto) => replenishmentClient.rules.updateSettings(dto),
    onSuccess: () => invalidateReplenishmentRules(queryClient),
  });
};
useUpdateReplenishmentSettings.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useUpdateReplenishmentGrades = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (items: GradeRuleDto[]) => replenishmentClient.rules.updateGrades(items),
    onSuccess: () => invalidateReplenishmentRules(queryClient),
  });
};
useUpdateReplenishmentGrades.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useUpsertSupplierRule = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ supplierId, dto }: { supplierId: string; dto: UpsertLeadTimeRuleDto }) =>
      replenishmentClient.rules.putSupplier(supplierId, dto),
    onSuccess: () => invalidateReplenishmentRules(queryClient),
  });
};
useUpsertSupplierRule.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useDeleteSupplierRule = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (supplierId: string) => replenishmentClient.rules.deleteSupplier(supplierId),
    onSuccess: () => invalidateReplenishmentRules(queryClient),
  });
};
useDeleteSupplierRule.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useUpsertRouteRule = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ from, to, dto }: { from: string; to: string; dto: UpsertLeadTimeRuleDto }) =>
      replenishmentClient.rules.putRoute(from, to, dto),
    onSuccess: () => invalidateReplenishmentRules(queryClient),
  });
};
useUpsertRouteRule.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useDeleteRouteRule = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ from, to }: { from: string; to: string }) => replenishmentClient.rules.deleteRoute(from, to),
    onSuccess: () => invalidateReplenishmentRules(queryClient),
  });
};
useDeleteRouteRule.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useUpsertSkuOverride = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ skuId, dto }: { skuId: string; dto: UpsertSkuOverrideDto }) =>
      replenishmentClient.rules.putSkuOverride(skuId, dto),
    onSuccess: () => invalidateReplenishmentRules(queryClient),
  });
};
useUpsertSkuOverride.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;

export const useSetSafetyStock = ({ refreshStocks }: Pick<StockWriteOptions, 'refreshStocks'> = {}) => {
  const queryClient = useQueryClient();

  return useMutation({
    networkMode: 'always',
    mutationFn: async ({
      skuId,
      skuCode,
      safetyStock,
      beforeWrite,
    }: {
      skuId: string;
      skuCode: string;
      safetyStock: number;
      beforeWrite?: () => void;
    }) => {
      const { items } = await replenishmentClient.rules.getSkuOverrides(skuCode);
      const now = items.find((item) => item.skuId === skuId);

      if (!now && items.length >= SKU_OVERRIDES_MAX_LIMIT) {
        throw new Error('안정재고 설정을 찾지 못했어요. 관리자에게 문의해 주세요');
      }

      beforeWrite?.();

      return replenishmentClient.rules.putSkuOverride(skuId, {
        mode: now?.mode ?? 'auto',
        excludedUntil: now?.excludedUntil ?? null,
        alpha: now?.alpha ?? null,
        memo: now?.memo ?? null,
        safetyStock,
      });
    },
    onSuccess: () => {
      if (refreshStocks !== false) {
        void queryClient.invalidateQueries({ queryKey: inventoryQueryKeys.stocks });
      }

      return invalidateReplenishmentRules(queryClient);
    },
  });
};
useSetSafetyStock.permission = {
  allOf: [['inventory.master.read'], ['inventory.master.write']],
} as const satisfies PermissionRequirement;

export const useDeleteSkuOverride = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (skuId: string) => replenishmentClient.rules.deleteSkuOverride(skuId),
    onSuccess: () => invalidateReplenishmentRules(queryClient),
  });
};
useDeleteSkuOverride.permission = ['inventory.master.write'] as const satisfies PermissionRequirement;
