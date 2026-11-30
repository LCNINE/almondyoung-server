'use client';

import { useMemo, useState } from 'react';
import { DataTable } from '@/components/data-table';
import { useDataTable } from '@/hooks/use-data-table';
import { useReservationsTableColumns } from '@/hooks/table/columns/use-reservations-table-columns';
import type { ReservationDto } from '@/lib/types/dto/inventory';
import {
  AllocationTierDialog,
  type AllocationTierDialogTarget,
} from '@/features/order/allocation-tier/allocation-tier-dialog';
import { useChangeAllocationTier } from '@/lib/services/orders/mutations';
import { usePermissionCheck } from '@/hooks/use-permission';

const PAGE_SIZE = 20;

type Props = {
  data: ReservationDto[];
  isLoading: boolean;
};

export function ReservationsTable({ data, isLoading }: Props) {
  const [tiering, setTiering] = useState<AllocationTierDialogTarget | null>(null);

  // 이 화면은 재고 조회 권한으로 열린다 — 순위 바꾸기는 그 권한이 따로 있어야 보인다
  const { canRun, isPermissionLoading } = usePermissionCheck();
  const canChangeTier = canRun(useChangeAllocationTier);
  const actions = useMemo(
    () => ({
      // 예약 응답에는 주문 번호가 없다 — 창이 미리보기의 주문 번호로 부른다
      onChangeTier: canChangeTier
        ? (fulfillmentOrderId: string, tier: AllocationTierDialogTarget['tier']) =>
            setTiering({ fulfillmentOrderId, orderText: null, tier })
        : undefined,
      // 권한이 없다고 확인됐을 때만 — 확인 중엔 «없음» 으로 말하지 않는다
      tierLockedText:
        !canChangeTier && !isPermissionLoading ? '순위는 담당자가 바꿉니다' : undefined,
    }),
    [canChangeTier, isPermissionLoading]
  );
  const columns = useReservationsTableColumns(actions);

  const { table } = useDataTable({
    data,
    columns,
    count: data.length,
    pageSize: PAGE_SIZE,
    getRowId: (row) => row.id,
  });

  return (
    <>
      <DataTable
        table={table}
        isLoading={isLoading}
        count={data.length}
        pageSize={PAGE_SIZE}
        noRecords={{ message: '예약 데이터가 없습니다.' }}
      />

      <AllocationTierDialog target={tiering} onClose={() => setTiering(null)} />
    </>
  );
}
