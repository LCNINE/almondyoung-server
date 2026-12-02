'use client';

import React from 'react';
import type {
  OrderLineGroupDto,
  OrderLineGroupsQuery,
} from '@/lib/types/dto/matching';
import type { OrderLineDto } from '@/lib/types/dto/orders';
import { Skeleton } from '@/components/ui/skeleton';
import { usePermissionCheck } from '@/hooks/use-permission';
import { useOrderLines } from '@/lib/services/matching';
import { useAssignLineComposition } from '@/lib/services/orders/line-composition';
import { cn } from '@/lib/utils/cn';
import { formatCustomerOrderNo } from '@/features/order/history/utils/customer-order-no';
import { compositionItemText } from '../../../line-composition/line-composition-view';
import { MUTED, SMALL_BUTTON, SUB_CELL } from '../mockup-styles';

export type MatchingLineFilters = Omit<
  OrderLineGroupsQuery,
  'limit' | 'offset'
>;

const LIMIT = 50;

const SUB_HEAD = cn(SUB_CELL, 'whitespace-nowrap bg-[#f1f1f1]');

const orderedAt = (iso: string): string =>
  new Date(iso).toLocaleString('ko-KR', {
    dateStyle: 'short',
    timeStyle: 'short',
  });

function LineStock({ line }: { line: OrderLineDto }) {
  if (line.compositionSource !== 'operator') {
    return <span className={MUTED}>위 상품 설정대로</span>;
  }

  return (
    <>
      {(line.composition ?? []).map((item) => (
        <div key={item.skuId}>{compositionItemText(item)}</div>
      ))}
      <div className={MUTED}>이 주문만 다르게 지정함</div>
    </>
  );
}

export function GroupOrders({
  group,
  lineFilters,
  onOverride,
}: {
  group: OrderLineGroupDto;
  lineFilters: MatchingLineFilters;
  onOverride: (line: OrderLineDto) => void;
}) {
  const {
    data: response,
    isLoading,
    isError,
    refetch,
  } = useOrderLines({
    ...lineFilters,
    variantId: group.variantId,
    manualVendorId: group.manualVendor?.id ?? 'none',
    salesChannel: group.salesChannel,
    limit: LIMIT,
    offset: 0,
  });

  const { canRun } = usePermissionCheck();
  const canOverride = canRun(useAssignLineComposition);

  const lines = response?.data ?? [];
  const total = response?.total ?? group.lineCount;

  if (isError) {
    return (
      <div className="flex items-center gap-3">
        <span className="text-xs">주문을 불러오지 못했습니다</span>
        <button
          type="button"
          className={SMALL_BUTTON}
          onClick={() => refetch()}
        >
          다시 시도
        </button>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-1.5 text-xs font-bold">
        이 상품이 들어간 주문 {total}건
      </div>
      <table className="w-full table-fixed border-collapse bg-white">
        <thead>
          <tr>
            <th className={cn(SUB_HEAD, 'w-[110px]')}>주문번호</th>
            <th className={cn(SUB_HEAD, 'w-[140px]')}>주문일시</th>
            <th className={cn(SUB_HEAD, 'w-[72px]')}>받는 분</th>
            <th className={cn(SUB_HEAD, 'w-[60px] text-right')}>수량</th>
            <th className={cn(SUB_HEAD, 'w-[96px] text-right')}>판매금액</th>
            <th className={cn(SUB_HEAD, 'whitespace-normal')}>
              이 주문에서 나가는 재고
            </th>
            <th className={cn(SUB_HEAD, 'w-[170px]')}>
              <span className="sr-only">동작</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {isLoading ? (
            <tr>
              <td colSpan={7} className={SUB_CELL}>
                <Skeleton className="h-4 w-full" />
              </td>
            </tr>
          ) : (
            lines.map((line) => (
              <tr key={line.id}>
                <td className={cn(SUB_CELL, 'truncate whitespace-nowrap')}>
                  {formatCustomerOrderNo(
                    line.displayOrderNo,
                    line.orderDate,
                    line.channelOrderId
                  )}
                </td>
                <td className={cn(SUB_CELL, 'whitespace-nowrap')}>
                  {orderedAt(line.orderDate)}
                </td>
                <td className={cn(SUB_CELL, 'truncate whitespace-nowrap')}>
                  {line.customerName || '-'}
                </td>
                <td className={cn(SUB_CELL, 'whitespace-nowrap text-right')}>
                  {line.quantity}개
                </td>
                <td className={cn(SUB_CELL, 'whitespace-nowrap text-right')}>
                  {line.totalPrice != null
                    ? `${line.totalPrice.toLocaleString()}원`
                    : '-'}
                </td>
                <td className={SUB_CELL}>
                  <LineStock line={line} />
                </td>
                <td className={cn(SUB_CELL, 'text-center')}>
                  {canOverride && (
                    <button
                      type="button"
                      className={SMALL_BUTTON}
                      onClick={() => onOverride(line)}
                    >
                      {line.compositionSource === 'operator'
                        ? '고치기'
                        : '이 주문만 다르게'}
                    </button>
                  )}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
      {total > LIMIT && (
        <div className={cn(MUTED, 'mt-1')}>최근 50건만 보입니다</div>
      )}
    </div>
  );
}
