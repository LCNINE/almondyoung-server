'use client';

import type { ReactNode } from 'react';
import type { Permission } from '@permission-catalog';
import { defaultWarehouseId } from '@/features/order/consolidation/board-model';
import { useCan } from '@/hooks/use-permission';
import { useWarehouses } from '@/lib/services/inventory/queries';
import {
  useConsolidationBoardCount,
  useOrderStepRemaining,
  useOutboundPreparationCounts,
  useSupplierQueue,
} from '@/lib/services/orders';
import { useCarrierTrackingSummary } from '@/lib/services/orders/carrier-tracking';
import { useOrderProgressSummary } from '@/lib/services/orders/queries';
import type { MenuItem, OrderStepKey } from '@/lib/utils/menu';
import { cn } from '@/lib/utils/ui';

export type StepRemainingCount = { count: number; unit: string } | null;

const POLL_MS = 60_000;

function useAllowed(permission: Permission): boolean {
  const state = useCan([permission]);

  return state.status === 'ready' && state.allowed;
}

// 화면이 처음 여는 창고와 같은 창고를 센다
function useDefaultShipmentWarehouse(): string {
  const { data: warehouses = [] } = useWarehouses();

  return useAllowed('fulfillment.shipment.read')
    ? defaultWarehouseId(warehouses)
    : '';
}

function useMatchingRemaining(): StepRemainingCount {
  const { data } = useOrderStepRemaining('matching', {
    enabled: useAllowed('order.order.read'),
  });

  return data ? { count: data.count, unit: '개' } : null;
}

function useConsolidationRemaining(): StepRemainingCount {
  const { data } = useConsolidationBoardCount(useDefaultShipmentWarehouse(), {
    refetchInterval: POLL_MS,
  });

  return data ? { count: data.groupCount, unit: '건' } : null;
}

// 출고불가(재고 없음)는 이 화면에서 처리할 수 없어 세지 않는다
function useWaybillRemaining(): StepRemainingCount {
  const { data } = useOutboundPreparationCounts(useDefaultShipmentWarehouse(), {
    refetchInterval: POLL_MS,
  });

  if (!data) {
    return null;
  }

  const count = data.buckets
    .filter((bucket) => bucket.bucket !== 'unavailable')
    .reduce((sum, bucket) => sum + bucket.count, 0);

  return { count, unit: '장' };
}

function useOutboundBatchesRemaining(): StepRemainingCount {
  const { data } = useOrderStepRemaining('outbound-batches', {
    enabled: useAllowed('fulfillment.shipment.read'),
  });

  return data ? { count: data.count, unit: '차수' } : null;
}

// 넘긴 상자는 입점사 차례라 아직 안 넘긴 상자만 센다
function useDirectShipRemaining(): StepRemainingCount {
  const { data } = useSupplierQueue({
    enabled: useAllowed('fulfillment.order.read'),
    refetchInterval: POLL_MS,
  });

  if (!data) {
    return null;
  }

  return {
    count: data.reduce((sum, row) => sum + row.pendingShipments, 0),
    unit: '건',
  };
}

// 화면의 두 탭(택배사 확인·주문)에 뜨는 수를 더한다
function useCarrierCheckRemaining(): StepRemainingCount {
  const allowed = useAllowed('fulfillment.order.read');
  const carrier = useCarrierTrackingSummary(allowed).data;
  const progress = useOrderProgressSummary({ enabled: allowed }).data;

  if (!carrier || !progress) {
    return null;
  }

  const open = progress.stages.find((s) => s.stage === 'track')?.open ?? 0;

  return { count: carrier.attention + open, unit: '건' };
}

const COUNTERS: Record<OrderStepKey, () => StepRemainingCount> = {
  matching: useMatchingRemaining,
  consolidation: useConsolidationRemaining,
  waybill: useWaybillRemaining,
  outboundBatches: useOutboundBatchesRemaining,
  directShip: useDirectShipRemaining,
  carrierCheck: useCarrierCheckRemaining,
};

function StepProbe({
  useCount,
  children,
}: {
  useCount: () => StepRemainingCount;
  children: (remaining: StepRemainingCount) => ReactNode;
}) {
  return <>{children(useCount())}</>;
}

export function StepRemainingChip({ item }: { item: MenuItem }) {
  if (!item.stepRemaining) {
    return null;
  }

  return (
    <StepProbe useCount={COUNTERS[item.stepRemaining]}>
      {(remaining) =>
        remaining && remaining.count > 0 ? (
          <span className="ml-auto shrink-0 rounded-[3px] bg-[#2c3e59] px-1.5 text-[11px] leading-[17px] whitespace-nowrap text-white tabular-nums group-data-[collapsible=icon]:hidden">
            {remaining.count.toLocaleString('ko-KR')}
            {remaining.unit}
          </span>
        ) : null
      }
    </StepProbe>
  );
}

export function StepDoneText({
  item,
  className,
  children,
}: {
  item: MenuItem;
  className?: string;
  children: ReactNode;
}) {
  if (!item.stepRemaining) {
    return <span className={className}>{children}</span>;
  }

  return (
    <StepProbe useCount={COUNTERS[item.stepRemaining]}>
      {(remaining) => (
        <span
          className={cn(
            className,
            remaining?.count === 0 && 'text-[#8b95a5] line-through'
          )}
        >
          {children}
        </span>
      )}
    </StepProbe>
  );
}
