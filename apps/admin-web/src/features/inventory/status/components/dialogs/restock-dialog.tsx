'use client';

import { useState } from 'react';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_FORM_TABLE,
  LIST_INPUT,
} from '@/components/common/list-styles';
import { ListDialog } from '@/features/order/history/components/list/list-dialog';
import { usePermissionCheck } from '@/hooks/use-permission';
import { useUpdateVariantStockPolicy } from '@/lib/services/matching';
import { useStockSave } from '../../hooks/use-stock-save';
import { runEach, type BatchResult } from '../../utils/batch';
import { targetName, type StockTarget } from '../../utils/selection';
import { noAnswer } from '../../utils/sku-write';
import { StockError, stockErrorText } from '../../utils/stock-write';

type Item = { variantId: string | null; target: StockTarget };

function itemsOf(targets: StockTarget[]): Item[] {
  const seen = new Set<string>();
  const items: Item[] = [];

  for (const target of targets) {
    if (target.sku.variantIds.length === 0) {
      items.push({ variantId: null, target });
    }

    for (const variantId of target.sku.variantIds) {
      if (seen.has(variantId)) continue;

      seen.add(variantId);
      items.push({ variantId, target });
    }
  }

  return items;
}

const restockErrorText = (err: unknown) =>
  noAnswer(err)
    ? '응답을 받지 못해 저장됐는지 알 수 없어요. 목록의 입고예정일을 확인해 주세요'
    : stockErrorText(err);

export function RestockDialog({
  targets,
  onClose,
  onResult,
}: {
  targets: StockTarget[];
  onClose: () => void;
  onResult: (result: BatchResult, restockDate: string | null) => void;
}) {
  const { canRun } = usePermissionCheck();
  const setPolicy = useUpdateVariantStockPolicy({ networkMode: 'always' });
  const { busy, run, assertOpen, markStale, report } = useStockSave(
    '입고예정일 설정',
    useUpdateVariantStockPolicy
  );
  const [date, setDate] = useState('');
  const [approximate, setApproximate] = useState(false);

  const locked = busy || !canRun(useUpdateVariantStockPolicy);

  const save = (restockDate: string | null, restockApproximate: boolean) => {
    void run(async () => {
      const result = await runEach(
        itemsOf(targets),
        ({ target }) => targetName(target),
        async ({ variantId }) => {
          if (!variantId) {
            return { skip: '쇼핑몰 상품에 연결 안 된 옵션이에요' };
          }

          assertOpen();
          markStale();

          try {
            await setPolicy.mutateAsync({
              variantId,
              data: { restockDate, restockApproximate },
            });
          } catch (err) {
            throw new StockError(restockErrorText(err));
          }

          return 'done';
        }
      );

      report(result, () => onResult(result, restockDate));
    });
  };

  return (
    <ListDialog
      title="입고예정일 설정"
      onClose={onClose}
      locked={busy}
      className="sm:max-w-[520px]"
      footer={
        <>
          <button
            type="button"
            className={LIST_BUTTON_PRIMARY}
            disabled={locked || !date}
            onClick={() => save(date, approximate)}
          >
            저장
          </button>
          <button
            type="button"
            className={LIST_BUTTON}
            disabled={locked}
            onClick={() => save(null, false)}
          >
            날짜 지우기
          </button>
          <button
            type="button"
            className={LIST_BUTTON}
            disabled={busy}
            onClick={onClose}
          >
            닫기
          </button>
        </>
      }
    >
      <table className={LIST_FORM_TABLE}>
        <tbody>
          <tr>
            <th scope="row">입고예정일</th>
            <td>
              <div className="flex items-center gap-2.5">
                <input
                  type="date"
                  className={LIST_INPUT}
                  aria-label="입고예정일"
                  value={date}
                  disabled={busy}
                  onChange={(event) => setDate(event.target.value)}
                />
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={approximate}
                    disabled={busy}
                    onChange={(event) => setApproximate(event.target.checked)}
                  />
                  대략적인 날짜
                </label>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </ListDialog>
  );
}
