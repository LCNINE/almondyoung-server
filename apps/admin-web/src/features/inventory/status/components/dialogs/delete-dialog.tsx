'use client';

import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
} from '@/components/common/list-styles';
import { ListDialog } from '@/features/order/history/components/list/list-dialog';
import { usePermissionCheck } from '@/hooks/use-permission';
import { parseServerError } from '@/lib/api/server-error';
import {
  inventoryQueryKeys,
  useDeleteEmptySkuGroup,
  useDeleteSku,
} from '@/lib/services/inventory';
import { useStockSave } from '../../hooks/use-stock-save';
import { runEach, type BatchResult, type Outcome } from '../../utils/batch';
import { deleteReason, isGone, isUnknown } from '../../utils/delete-reason';
import {
  GroupChangedError,
  useLoadGroupOptions,
  type GroupOptions,
} from '../../utils/group-members';
import { targetName } from '../../utils/selection';
import { StockError } from '../../utils/stock-write';

const TITLES = { product: '상품 삭제', option: '옵션삭제' };

const sameOptions = (
  a: GroupOptions['options'],
  b: GroupOptions['options']
) => {
  const ids = new Set(a.map(({ skuId }) => skuId));

  return ids.size === b.length && b.every(({ skuId }) => ids.has(skuId));
};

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
  const queryClient = useQueryClient();
  const loadGroupOptions = useLoadGroupOptions();
  const { canRun } = usePermissionCheck();
  const deleteSku = useDeleteSku({ networkMode: 'always' });
  const deleteGroup = useDeleteEmptySkuGroup();
  const { busy, error, run, assertOpen, markStale, report, isOpen } =
    useStockSave(title, useDeleteSku);

  const optionCount = plan.reduce(
    (sum, { options }) => sum + options.length,
    0
  );
  const denied = !canRun(useDeleteSku) || !canRun(useDeleteEmptySkuGroup);

  const assertUnchanged = () =>
    loadGroupOptions(
      plan.map(({ group }) => group),
      ({ group, options }) =>
        plan.some(
          (item) => item.group === group && sameOptions(item.options, options)
        )
    );

  const assertAllowed = () => {
    try {
      assertOpen();
    } catch {
      throw new StockError(
        isOpen() ? '권한이 바뀌어 지우지 않았어요' : '창이 닫혀 지우지 않았어요'
      );
    }
  };

  const removeAll = async () => {
    const total: BatchResult = { done: 0, failed: [], skipped: [] };
    let refused = false;
    let changed = false;

    const remove = async (
      send: () => Promise<void>,
      goneText: string
    ): Promise<Outcome> => {
      if (refused) throw new StockError('권한이 없어 지우지 않았어요');

      assertAllowed();
      markStale();

      try {
        await send();
        changed = true;
      } catch (err) {
        refused = parseServerError(err).status === 403;
        changed = changed || isUnknown(err);

        throw new StockError(isGone(err) ? goneText : deleteReason(err));
      }

      return 'done';
    };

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

      if (target === 'option' || !groupId || result.failed.length > 0) {
        continue;
      }

      const { failed } = await runEach(
        [groupId],
        () => groupName,
        (id) =>
          remove(() => deleteGroup.mutateAsync(id), '이미 지워진 상품이에요')
      );

      total.failed.push(...failed);
    }

    if (changed) {
      void queryClient.invalidateQueries({
        queryKey: inventoryQueryKeys.skuGroups,
      });
    }

    report(total, () => onResult(total));
  };

  const confirm = () =>
    void run(async () => {
      try {
        if (target === 'product') await assertUnchanged();
      } catch (err) {
        if (!(err instanceof GroupChangedError) || !isOpen()) throw err;

        toast.error(err.message);
        onClose();

        return;
      }

      await removeAll();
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
            onClick={confirm}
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
      {error && (
        <p role="alert" className="pb-2 text-center text-[#a94442]">
          {error}
        </p>
      )}
    </ListDialog>
  );
}
