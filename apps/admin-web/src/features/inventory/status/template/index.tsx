'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Container } from '@/components/admin-ui-experimental/common/container/container';
import { Header } from '@/components/admin-ui-experimental/common/header/header';
import { LIST_BUTTON } from '@/components/common/list-styles';
import { SimplePagination } from '@/components/simple-pagination';
import { usePermissionCheck } from '@/hooks/use-permission';
import { getServerDenyMessage } from '@/lib/api/server-error';
import {
  useAdjustStock,
  useSetSafetyStock,
  useSimpleInbound,
} from '@/lib/services/inventory';
import type {
  StockSummaryGroupDto,
  StockSummaryGroupSkuDto,
} from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import { AdjustDialog } from '../components/dialogs/adjust-dialog';
import { IoDialog } from '../components/dialogs/io-dialog';
import { FilterBox } from '../components/filter-box';
import { StockHistoryDrawer } from '../components/stock-history-drawer';
import { StockTable, type StockRowActions } from '../components/table';
import { StockToolbar } from '../components/toolbar';
import {
  BarcodePrintButton,
  ExportMenu,
} from '../components/toolbar/export-menu';
import { UnshippedOrdersDrawer } from '../components/unshipped-orders-drawer';
import { PAGE_SIZE, useStockList } from '../hooks/use-stock-list';
import { pickedTargets } from '../utils/selection';
import { numberText } from '../utils/stock-row';

type OpenDialog =
  | { kind: 'adjust' | 'in' | 'out'; group: StockSummaryGroupDto }
  | { kind: 'history' | 'unshipped'; sku: StockSummaryGroupSkuDto };

export default function InventoryStatusTemplate() {
  const {
    state,
    key,
    apply,
    reload,
    warehouses,
    data,
    settled,
    error,
    lastPage,
  } = useStockList();
  const { canRun, can } = usePermissionCheck();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [shownKey, setShownKey] = useState(key);

  if (shownKey !== key) {
    setShownKey(key);
    setPicked(new Set());
    setDialog(null);
  }

  const groups = data?.data ?? [];
  const pickedList = pickedTargets(groups, picked);
  const canViewCost = can(['inventory.cost.read']);
  const cost = data?.summary.totalCostAmount ?? null;
  const showCost = canViewCost && cost !== null;
  const warehouse = warehouses.data?.find(
    (item) => item.id === state.warehouseId
  );
  const noWarehouse = !state.warehouseId && warehouses.isSuccess;
  const loading =
    !data && !error && (warehouses.isPending || !!state.warehouseId);

  const pick = (skuIds: string[], on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);

      for (const id of skuIds) {
        if (on) {
          next.add(id);
        } else {
          next.delete(id);
        }
      }

      return next;
    });

  const actions: StockRowActions = {
    adjust: (group) => setDialog({ kind: 'adjust', group }),
    io: (group, mode) => setDialog({ kind: mode, group }),
    history: (_group, sku, at) => setDialog({ kind: at ?? 'history', sku }),
  };

  const doneWith = (opened: OpenDialog) => (message: string) => {
    toast.success(message);
    setDialog((now) => (now === opened ? null : now));
  };

  const closeOn = (open: boolean) => {
    if (!open) setDialog(null);
  };

  return (
    <Container>
      <Header title="재고 현황" />

      <div className="px-3 pb-3.5">
        <FilterBox state={state} onApply={apply} />

        <StockToolbar
          total={data?.total}
          pickedCount={pickedList.length}
          state={state}
          onApply={apply}
        >
          <ExportMenu
            state={state}
            settled={settled}
            picked={pickedList}
            showCost={showCost}
            canViewCost={canViewCost}
          />
          <BarcodePrintButton picked={pickedList} />
        </StockToolbar>

        {warehouses.isError && (
          <LoadError
            title="창고를 불러오지 못했어요"
            error={warehouses.error}
            onRetry={() => void warehouses.refetch()}
          />
        )}
        {error && (
          <LoadError
            title="목록을 불러오지 못했어요"
            error={error}
            onRetry={reload}
          />
        )}
        {noWarehouse && (
          <p className="py-[50px] text-center text-[13px]">
            {warehouses.data.length === 0
              ? '고를 창고가 없어요'
              : '창고를 골라 주세요'}
          </p>
        )}

        {(data || loading) && (
          <div
            aria-busy={!settled && !error}
            className={cn(data && !settled && 'opacity-70')}
          >
            <StockTable
              groups={groups}
              loading={loading}
              picked={picked}
              onPick={pick}
              showCost={showCost}
              actions={actions}
              locked={!settled}
              denied={{
                adjust: !canRun(useAdjustStock) && !canRun(useSetSafetyStock),
                in: !canRun(useSimpleInbound),
                out: !canRun(useAdjustStock),
              }}
            />
          </div>
        )}

        {data && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-1.5 py-3 text-[13px] text-[#222]">
            <span>
              합계수량 <b>{numberText(data.summary.totalQuantity)}개</b>
              {showCost && cost !== null && (
                <>
                  {' '}
                  · 합계금액 <b>{numberText(cost)}원</b>
                </>
              )}
            </span>
            <span className="flex items-center gap-2">
              {PAGE_SIZE}개씩
              <SimplePagination
                currentPage={state.page}
                totalPages={lastPage}
                onPageChange={(page) => apply({ ...state, page })}
              />
            </span>
          </div>
        )}
      </div>

      {warehouse && dialog?.kind === 'adjust' && (
        <AdjustDialog
          group={dialog.group}
          warehouse={warehouse}
          onClose={() => setDialog(null)}
          onDone={doneWith(dialog)}
        />
      )}
      {warehouse && (dialog?.kind === 'in' || dialog?.kind === 'out') && (
        <IoDialog
          group={dialog.group}
          mode={dialog.kind}
          warehouse={warehouse}
          showCost={showCost}
          onClose={() => setDialog(null)}
          onDone={doneWith(dialog)}
        />
      )}
      <StockHistoryDrawer
        row={dialog?.kind === 'history' ? dialog.sku : null}
        open={dialog?.kind === 'history'}
        onOpenChange={closeOn}
      />
      <UnshippedOrdersDrawer
        row={dialog?.kind === 'unshipped' ? dialog.sku : null}
        open={dialog?.kind === 'unshipped'}
        onOpenChange={closeOn}
      />
    </Container>
  );
}

function LoadError({
  title,
  error,
  onRetry,
}: {
  title: string;
  error: unknown;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="mb-1.5 flex flex-wrap items-center gap-2 border border-[#ebccd1] bg-[#f2dede] px-3 py-2 text-[13px] text-[#a94442]"
    >
      <b>{title}</b>
      <span>{getServerDenyMessage(error, '잠시 뒤 다시 시도해 주세요')}</span>
      <button
        type="button"
        className={cn(LIST_BUTTON, 'text-[#222]')}
        onClick={onRetry}
      >
        다시 시도
      </button>
    </div>
  );
}
