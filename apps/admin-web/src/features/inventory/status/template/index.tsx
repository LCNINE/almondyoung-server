'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Container } from '@/components/admin-ui-experimental/common/container/container';
import { Header } from '@/components/admin-ui-experimental/common/header/header';
import { SimplePagination } from '@/components/simple-pagination';
import { usePermissionCheck } from '@/hooks/use-permission';
import {
  useAdjustStock,
  useSetSafetyStock,
  useSimpleInbound,
  useUpdateSku,
} from '@/lib/services/inventory';
import type { StockSummaryGroupDto } from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import { AdjustDialog } from '../components/dialogs/adjust-dialog';
import { BatchResultDialog } from '../components/dialogs/batch-result-dialog';
import { IoDialog } from '../components/dialogs/io-dialog';
import { OptionHistoryDialog } from '../components/dialogs/option-history-dialog';
import { SkuEditDialog } from '../components/dialogs/sku-edit-dialog';
import {
  linkedText,
  StockLinkDialog,
} from '../components/dialogs/stock-link-dialog';
import { FilterBox } from '../components/filter-box';
import { LoadError } from '../components/load-error';
import { StockTable, type StockRowActions } from '../components/table';
import { StockToolbar } from '../components/toolbar';
import {
  BarcodePrintButton,
  ExportMenu,
} from '../components/toolbar/export-menu';
import { PAGE_SIZE, useStockList } from '../hooks/use-stock-list';
import type { BatchResult } from '../utils/batch';
import { pickedTargets, type StockTarget } from '../utils/selection';
import { numberText } from '../utils/stock-row';

type BatchReport = { title: string; doneText: string; result: BatchResult };

type OpenDialog =
  | { kind: 'adjust' | 'in' | 'out' | 'link'; group: StockSummaryGroupDto }
  | ({ kind: 'edit' } & StockTarget)
  | ({ kind: 'history'; at?: 'unshipped' } & StockTarget)
  | ({ kind: 'batch' } & BatchReport);

export default function InventoryStatusTemplate() {
  const {
    state,
    key,
    apply,
    reload,
    warehouses,
    data,
    settled,
    searching,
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
    link: (group) => setDialog({ kind: 'link', group }),
    edit: (group, sku) => setDialog({ kind: 'edit', group, sku }),
    history: (group, sku, at) => setDialog({ kind: 'history', group, sku, at }),
  };

  const latest = ({ group, sku }: StockTarget) => {
    for (const now of groups) {
      const found = now.skus.find((item) => item.skuId === sku.skuId);

      if (found) return { group: now, sku: found, listed: true };
    }

    return { group, sku, listed: !data };
  };

  const doneWith = (opened: OpenDialog) => (message: string) => {
    toast.success(message);
    setDialog((now) => (now === opened ? null : now));
  };

  const showResult = (report: BatchReport, successText: string) => {
    const { failed, skipped } = report.result;

    if (failed.length > 0 || skipped.length > 0) {
      setDialog({ kind: 'batch', ...report });

      return;
    }

    toast.success(successText);
    setDialog(null);
  };

  return (
    <Container>
      <Header title="재고 현황" />

      <div className="px-3 pb-3.5">
        <FilterBox state={state} searching={searching} onApply={apply} />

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
                link: !canRun(useUpdateSku),
                edit: !canRun(useUpdateSku),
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
      {warehouse && dialog?.kind === 'link' && (
        <StockLinkDialog
          group={dialog.group}
          warehouse={warehouse}
          onClose={() => setDialog(null)}
          onResult={(result) =>
            showResult(
              { title: '재고연동', doneText: linkedText(result), result },
              `${dialog.group.groupName} 옵션 ${result.done}개의 재고연동을 바꿨어요`
            )
          }
        />
      )}
      {warehouse && dialog?.kind === 'edit' && (
        <SkuEditDialog
          sku={dialog.sku}
          warehouse={warehouse}
          onClose={() => setDialog(null)}
          onDone={doneWith(dialog)}
        />
      )}
      {warehouse && dialog?.kind === 'history' && (
        <OptionHistoryDialog
          {...latest(dialog)}
          warehouse={warehouse}
          showCost={showCost}
          at={dialog.at}
          onEdit={() =>
            setDialog({ kind: 'edit', group: dialog.group, sku: dialog.sku })
          }
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'batch' && (
        <BatchResultDialog
          title={dialog.title}
          doneText={dialog.doneText}
          result={dialog.result}
          onClose={() => setDialog(null)}
        />
      )}
    </Container>
  );
}
