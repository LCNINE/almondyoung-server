'use client';

import Link from 'next/link';
import { createColumnHelper } from '@tanstack/react-table';
import { useMemo } from 'react';
import { ExternalLink } from 'lucide-react';
import { DateCell } from '@/components/table/table-cells/common';
import { AllocationTierMenu } from '@/features/order/allocation-tier/allocation-tier-menu';
import { reservationTierTarget } from '@/features/order/allocation-tier/tier-menu-placement';
import type { AllocationTier } from '@/lib/types/dto/fulfillment';
import type { ReservationDto } from '@/lib/types/dto/inventory';

const columnHelper = createColumnHelper<ReservationDto>();

const STATUS_LABELS: Record<string, string> = {
  pending: '대기',
  confirmed: '확정',
  released: '해제',
  active: '활성',
};

const TARGET_TYPE_LABELS: Record<string, string> = {
  FULFILLMENT_ORDER: '풀필먼트 주문',
  MOVEMENT_TASK: '이동 작업',
  SHIPMENT_LINE: '상자 줄',
};

type RowActions = {
  // 넘기지 않으면 순위 메뉴를 그리지 않는다(권한 없음)
  onChangeTier?: (fulfillmentOrderId: string, tier: AllocationTier) => void;
  // 메뉴가 없을 때 순위를 바꿀 수 있는 줄에 대신 보일 한 줄(권한 없음이 확인됐을 때만 넘긴다)
  tierLockedText?: string;
};

export const useReservationsTableColumns = (actions: RowActions) => {
  return useMemo(
    () => [
      columnHelper.accessor('id', {
        header: '예약 ID',
        cell: ({ getValue }) => (
          <span className="font-mono text-xs text-muted-foreground">
            {getValue().slice(0, 8)}…
          </span>
        ),
      }),
      columnHelper.accessor('targetType', {
        header: '대상 타입',
        cell: ({ getValue }) => TARGET_TYPE_LABELS[getValue()] ?? getValue(),
      }),
      columnHelper.accessor('targetId', {
        header: '대상 ID',
        cell: ({ getValue, row }) => {
          const id = getValue();
          if (row.original.targetType === 'FULFILLMENT_ORDER') {
            return (
              <Link
                href={`/order/fulfillments/${id}`}
                className="flex items-center gap-1 font-mono text-xs hover:underline"
                onClick={(e) => e.stopPropagation()}
              >
                {id.slice(0, 8)}…
                <ExternalLink className="h-3 w-3 text-muted-foreground" />
              </Link>
            );
          }
          return (
            <span className="font-mono text-xs text-muted-foreground">
              {id.slice(0, 8)}…
            </span>
          );
        },
      }),
      columnHelper.accessor('skuId', {
        header: 'SKU ID',
        cell: ({ getValue }) => (
          <span className="font-mono text-xs text-muted-foreground">
            {getValue().slice(0, 8)}…
          </span>
        ),
      }),
      columnHelper.accessor('quantity', {
        header: '수량',
        cell: ({ getValue }) => (
          <span className="tabular-nums">{getValue().toLocaleString('ko-KR')}</span>
        ),
      }),
      columnHelper.accessor('status', {
        header: '상태',
        cell: ({ getValue }) => STATUS_LABELS[getValue()] ?? getValue(),
      }),
      columnHelper.accessor('reason', {
        header: '사유',
        cell: ({ getValue }) => (
          <span className="text-sm text-muted-foreground">{getValue() ?? '-'}</span>
        ),
      }),
      columnHelper.accessor('createdAt', {
        header: '생성일시',
        cell: ({ getValue }) => <DateCell value={getValue()} />,
      }),
      columnHelper.display({
        id: 'actions',
        header: '액션',
        // 예약을 «풀기»는 뜻이 없다(배정 함수가 곧바로 다시 준다) — 그 주문의 순위로 말한다
        cell: ({ row }) => {
          const fulfillmentOrderId = reservationTierTarget(row.original);
          const onChangeTier = actions.onChangeTier;
          return (
            <div onClick={(e) => e.stopPropagation()}>
              {onChangeTier && fulfillmentOrderId && (
                <AllocationTierMenu
                  current={null}
                  onPick={(tier) => onChangeTier(fulfillmentOrderId, tier)}
                />
              )}
              {!onChangeTier && fulfillmentOrderId && actions.tierLockedText && (
                <span className="text-xs text-muted-foreground">
                  {actions.tierLockedText}
                </span>
              )}
            </div>
          );
        },
      }),
    ],
    [actions]
  );
};
