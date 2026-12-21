'use client';

import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
} from '@/components/common/list-styles';
import { ListDialog } from '@/features/order/history/components/list/list-dialog';
import { usePermissionCheck } from '@/hooks/use-permission';
import { useDeleteEmptySkuGroup, useDeleteSku } from '@/lib/services/inventory';
import { useStockSave } from '../../hooks/use-stock-save';
import { runEach, type BatchResult, type Outcome } from '../../utils/batch';
import { deleteReason, isGone } from '../../utils/delete-reason';
import type { GroupOptions } from '../../utils/group-members';
import { targetName } from '../../utils/selection';
import { StockError } from '../../utils/stock-write';

const TITLES = { product: '상품 삭제', option: '옵션삭제' };

export function DeleteDialog({
  target,
  plan,
  onClose,
  onResult,
}: {
  target: 'product' | 'option';
  plan: GroupOptions[];
  onClose: () => void;
  onResult: (result: BatchResult) => void;
}) {
  const title = TITLES[target];
  const { canRun } = usePermissionCheck();
  const deleteSku = useDeleteSku({ networkMode: 'always' });
  const deleteGroup = useDeleteEmptySkuGroup();
  const { busy, run, assertOpen, markStale, report } = useStockSave(
    title,
    useDeleteSku
  );

  const optionCount = plan.reduce(
    (sum, { options }) => sum + options.length,
    0
  );
  const denied = !canRun(useDeleteSku) || !canRun(useDeleteEmptySkuGroup);

  const remove = async (
    send: () => Promise<void>,
    goneText: string
  ): Promise<Outcome> => {
    assertOpen();
    markStale();

    try {
      await send();
    } catch (err) {
      if (isGone(err)) return { skip: goneText };

      throw new StockError(deleteReason(err));
    }

    return 'done';
  };

  const removeAll = () =>
    void run(async () => {
      const total: BatchResult = { done: 0, failed: [], skipped: [] };

      for (const { group, options } of plan) {
        const { groupId, groupName } = group;
        const result = await runEach(
          options,
          (sku) => targetName({ group, sku }),
          ({ skuId }) =>
            remove(() => deleteSku.mutateAsync(skuId), '이미 지워진 옵션이에요')
        );

        total.done += result.done;
        total.failed.push(...result.failed);
        total.skipped.push(...result.skipped);

        if (target === 'option' || !groupId || result.failed.length > 0) {
          continue;
        }

        const { failed, skipped } = await runEach(
          [groupId],
          () => groupName,
          (id) =>
            remove(() => deleteGroup.mutateAsync(id), '이미 지워진 상품이에요')
        );

        total.failed.push(...failed);
        total.skipped.push(...skipped);
      }

      report(total, () => onResult(total));
    });

  return (
    <ListDialog
      title={title}
      onClose={onClose}
      locked={busy}
      className="sm:max-w-[420px]"
      footer={
        <>
          <button
            type="button"
            className={LIST_BUTTON_PRIMARY}
            disabled={busy || denied}
            onClick={removeAll}
          >
            지우기
          </button>
          <button
            type="button"
            className={LIST_BUTTON}
            disabled={busy}
            autoFocus
            onClick={onClose}
          >
            취소
          </button>
        </>
      }
    >
      <p className="px-1 py-4 text-center text-[13px]">
        {target === 'product'
          ? `상품 ${plan.length}개(옵션 ${optionCount}개)를 지울까요?`
          : `옵션 ${optionCount}개를 지울까요?`}
      </p>
    </ListDialog>
  );
}
