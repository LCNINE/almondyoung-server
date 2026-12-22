'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { Container } from '@/components/admin-ui-experimental/common/container/container';
import { Header } from '@/components/admin-ui-experimental/common/header/header';
import { LIST_BUTTON } from '@/components/common/list-styles';
import { SimplePagination } from '@/components/simple-pagination';
import { useAddToLabelQueue } from '@/features/inventory/label-queue/hooks/use-label-queue';
import { useCanOpen, usePermissionCheck } from '@/hooks/use-permission';
import { showTrigger } from '@/lib/auth/permission-check';
import {
  useAdjustStock,
  useDeleteEmptySkuGroup,
  useDeleteSku,
  useMoveImmediately,
  useSetSafetyStock,
  useSimpleInbound,
  useUpdateSku,
} from '@/lib/services/inventory';
import { useUpdateVariantStockPolicy } from '@/lib/services/matching';
import type { StockSummaryGroupDto } from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import { AddToQueueDialog } from '../components/dialogs/add-to-queue-dialog';
import { AdjustDialog } from '../components/dialogs/adjust-dialog';
import { BatchResultDialog } from '../components/dialogs/batch-result-dialog';
import { DeleteDialog } from '../components/dialogs/delete-dialog';
import { IoDialog } from '../components/dialogs/io-dialog';
import { MoveDialog } from '../components/dialogs/move-dialog';
import { OptionHistoryDialog } from '../components/dialogs/option-history-dialog';
import { RestockDialog } from '../components/dialogs/restock-dialog';
import { SkuEditDialog } from '../components/dialogs/sku-edit-dialog';
import { StockLinkDialog } from '../components/dialogs/stock-link-dialog';
import { FilterBox } from '../components/filter-box';
import { LoadError } from '../components/load-error';
import { StockTable, type StockRowActions } from '../components/table';
import { StockToolbar } from '../components/toolbar';
import { BulkMenus } from '../components/toolbar/bulk-menus';
import { LabelQueueButton } from '../components/toolbar/label-queue-button';
import {
  BarcodePrintButton,
  ExportMenu,
} from '../components/toolbar/export-menu';
import {
  useStockLinkBatch,
  type StockLink,
  type StockLinkTarget,
} from '../hooks/use-stock-link-batch';
import { PAGE_SIZE, useStockList } from '../hooks/use-stock-list';
import { useStockSave } from '../hooks/use-stock-save';
import { doneText, type BatchResult } from '../utils/batch';
import { useLoadGroupOptions, type GroupOptions } from '../utils/group-members';
import {
  pickedGroups,
  pickedTargets,
  type StockTarget,
} from '../utils/selection';
import { numberText } from '../utils/stock-row';
import { stockErrorText } from '../utils/stock-write';

type BatchReport = { title: string; result: BatchResult };

type OpenDialog =
  | { kind: 'adjust' | 'in' | 'out' | 'link'; group: StockSummaryGroupDto }
  | ({ kind: 'edit' } & StockTarget)
  | ({ kind: 'history'; at?: 'unshipped' } & StockTarget)
  | { kind: 'restock'; targets: StockTarget[] }
  | { kind: 'queue'; rows: StockTarget[] }
  | { kind: 'move'; title: string; targets: StockLinkTarget[] }
  | { kind: 'delete'; target: 'product' | 'option'; plan: GroupOptions[] }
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
  const canOpenQueue = showTrigger(useCanOpen('/inventory/label-queue'));
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [shownKey, setShownKey] = useState(key);
  const [preparing, setPreparing] = useState(false);
  const [queueSent, setQueueSent] = useState(false);
  const linkSave = useStockSave('재고연동', useUpdateSku);
  const link = useStockLinkBatch();
  const loadGroupOptions = useLoadGroupOptions();
  const keyChanges = useRef(0);

  if (shownKey !== key) {
    keyChanges.current += 1;
    setShownKey(key);
    setPicked(new Set());
    setDialog((now) => (now?.kind === 'batch' ? now : null));
  }

  const groups = data?.data ?? [];
  const pickedList = pickedTargets(groups, picked);
  const locked = !settled || linkSave.busy || preparing;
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
    queue: (group) => {
      const chosen = group.skus.filter(({ skuId }) => picked.has(skuId));

      setDialog({
        kind: 'queue',
        rows: (chosen.length > 0 ? chosen : group.skus).map((sku) => ({
          group,
          sku,
        })),
      });
    },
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

  const linkPicked = (stockType: StockLink) => {
    const { run, assertOpen, markStale, report } = linkSave;

    void run(async () => {
      const result = await link.run(pickedList, stockType, {
        beforeEach: assertOpen,
        beforeWrite: markStale,
      });

      report(result, () =>
        showResult(
          {
            title: stockType === 'physical' ? '재고연동사용' : '재고연동미사용',
            result,
          },
          `옵션 ${result.done}개의 재고연동을 바꿨어요`
        )
      );
    });
  };

  const openProducts = async (
    dialogOf: (loaded: GroupOptions[]) => OpenDialog
  ) => {
    const started = keyChanges.current;

    setPreparing(true);

    try {
      const loaded = await loadGroupOptions(
        pickedGroups(groups, picked),
        ({ group, options }) =>
          group.skus.every(
            ({ skuId }) =>
              !picked.has(skuId) || options.some((sku) => sku.skuId === skuId)
          )
      );

      if (keyChanges.current !== started) return;

      setDialog(dialogOf(loaded));
    } catch (err) {
      if (keyChanges.current === started) toast.error(stockErrorText(err));
    } finally {
      setPreparing(false);
    }
  };

  const moveProducts = () =>
    openProducts((loaded) => ({
      kind: 'move',
      title: '상품위치변경',
      targets: loaded.flatMap(({ group, options }) =>
        options.map((sku) => ({ group, sku }))
      ),
    }));

  const removeProducts = () =>
    openProducts((plan) => ({ kind: 'delete', target: 'product', plan }));

  const removeOptions = () =>
    setDialog({
      kind: 'delete',
      target: 'option',
      plan: pickedGroups(groups, picked).map((group) => ({
        group,
        options: group.skus.filter(({ skuId }) => picked.has(skuId)),
      })),
    });

  return (
    <Container>
      <Header
        title="재고 현황"
        right={
          <div className="flex items-center gap-1.5">
            {canOpenQueue && (
              <LabelQueueButton
                reload={queueSent}
                onOpened={() => setQueueSent(false)}
              />
            )}
            <Link
              className={LIST_BUTTON}
              href={`/inventory/status/events${state.warehouseId ? `?warehouseId=${state.warehouseId}` : ''}`}
            >
              입출고 목록
            </Link>
          </div>
        }
      />

      <div className="px-3 pb-3.5">
        <FilterBox state={state} searching={searching} onApply={apply} />

        <StockToolbar
          total={data?.total}
          pickedCount={pickedList.length}
          state={state}
          onApply={apply}
        >
          <BulkMenus
            count={pickedList.length}
            disabled={locked}
            denied={{
              restock: !canRun(useUpdateVariantStockPolicy),
              move: !canRun(useMoveImmediately),
              link: !canRun(useUpdateSku),
              remove: !canRun(useDeleteSku) || !canRun(useDeleteEmptySkuGroup),
            }}
            actions={{
              restock: () =>
                setDialog({ kind: 'restock', targets: pickedList }),
              moveProducts: () => void moveProducts(),
              moveOptions: () =>
                setDialog({
                  kind: 'move',
                  title: '옵션위치수정',
                  targets: pickedList,
                }),
              link: linkPicked,
              removeProducts: () => void removeProducts(),
              removeOptions,
            }}
          />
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
              locked={locked}
              denied={{
                adjust: !canRun(useAdjustStock) && !canRun(useSetSafetyStock),
                in: !canRun(useSimpleInbound),
                out: !canRun(useAdjustStock),
                link: !canRun(useUpdateSku),
                edit: !canRun(useUpdateSku),
                queue: !canRun(useAddToLabelQueue),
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
              { title: '재고연동', result },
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
      {dialog?.kind === 'restock' && (
        <RestockDialog
          targets={dialog.targets}
          onClose={() => setDialog(null)}
          onResult={(result, restockDate) =>
            showResult(
              { title: '입고예정일 설정', result },
              restockDate ? '입고예정일을 저장했어요' : '입고예정일을 지웠어요'
            )
          }
        />
      )}
      {warehouse && dialog?.kind === 'move' && (
        <MoveDialog
          title={dialog.title}
          targets={dialog.targets}
          warehouse={warehouse}
          onClose={() => setDialog(null)}
          onResult={(result) =>
            showResult(
              { title: dialog.title, result },
              `옵션 ${result.done}개의 위치를 바꿨어요`
            )
          }
        />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteDialog
          target={dialog.target}
          plan={dialog.plan}
          onClose={() => setDialog(null)}
          onResult={(result) =>
            showResult(
              {
                title: dialog.target === 'product' ? '상품 삭제' : '옵션삭제',
                result,
              },
              dialog.target === 'product'
                ? `상품 ${dialog.plan.length}개(옵션 ${result.done}개)를 지웠어요`
                : `옵션 ${result.done}개를 지웠어요`
            )
          }
        />
      )}
      {dialog?.kind === 'queue' && (
        <AddToQueueDialog
          rows={dialog.rows}
          onClose={() => setDialog(null)}
          onDone={doneWith(dialog)}
          onSent={() => setQueueSent(true)}
        />
      )}
      {dialog?.kind === 'batch' && (
        <BatchResultDialog
          title={dialog.title}
          doneText={doneText(dialog.result)}
          result={dialog.result}
          onClose={() => setDialog(null)}
        />
      )}
    </Container>
  );
}
