'use client';

import { useState } from 'react';
import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { LABEL_MAX_COPIES } from '@packages/domain-types/inventory-label';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_INPUT,
  LIST_SMALL,
  LIST_TABLE,
} from '@/components/common/list-styles';
import { Can } from '@/components/auth/can';
import {
  LABEL_QUEUE_KEY,
  rejectedForSure,
  useAddToLabelQueue,
} from '@/features/inventory/label-queue/hooks/use-label-queue';
import { parseServerError } from '@/lib/api/server-error';
import {
  NO_CONNECTION_MESSAGE,
  REJECTED_MESSAGE,
} from '@/lib/api/transport-message';
import { ListDialog } from '@/features/order/history/components/list/list-dialog';
import { cn } from '@/lib/utils/ui';
import { useStockSave } from '../../hooks/use-stock-save';
import type { StockTarget } from '../../utils/selection';
import {
  isQuantityText,
  QUANTITY_CELL,
  quantityProblem,
  StockError,
} from '../../utils/stock-write';

const MAX_LINES = 500;

function rejectedText(err: unknown): string {
  const { status, message } = parseServerError(err);

  if (status === 403) {
    return '인쇄대기에 넣을 권한이 없어요. 관리자에게 권한을 받아 주세요';
  }

  return /[가-힣]/.test(message) ? message : REJECTED_MESSAGE;
}

export function AddToQueueDialog({
  rows,
  onClose,
  onDone,
  onSent,
}: {
  rows: StockTarget[];
  onClose: () => void;
  onDone: (message: string) => void;
  onSent: () => void;
}) {
  const queryClient = useQueryClient();
  const add = useAddToLabelQueue();
  const { busy, error, setError, run, assertOpen } = useStockSave(
    '인쇄대기에 추가',
    useAddToLabelQueue
  );
  const [copies, setCopies] = useState<Record<string, string>>({});
  const [all, setAll] = useState('1');

  const save = () => {
    if (rows.length > MAX_LINES) {
      setError(
        `한 번에 ${MAX_LINES}줄까지 넣을 수 있어요. 옵션을 나눠 골라 주세요`
      );

      return;
    }

    const typed = rows.map(({ sku }) => copies[sku.skuId] ?? '1');

    const problem = quantityProblem(typed);

    if (problem) {
      setError(problem);

      return;
    }

    const items = rows.map(({ sku }, index) => ({
      skuId: sku.skuId,
      copies: Number(typed[index]),
      received: false,
    }));

    if (
      items.some(
        (item) => !(item.copies >= 1 && item.copies <= LABEL_MAX_COPIES)
      )
    ) {
      setError(`매수는 1~${LABEL_MAX_COPIES}장으로 넣어 주세요`);

      return;
    }

    if (!onlineManager.isOnline()) {
      setError(NO_CONNECTION_MESSAGE);

      return;
    }

    void run(async () => {
      assertOpen();

      try {
        await add.mutateAsync(items);
      } catch (err) {
        if (rejectedForSure(err)) throw new StockError(rejectedText(err));

        onSent();
        void queryClient.invalidateQueries({ queryKey: LABEL_QUEUE_KEY });
        throw new StockError(
          '인쇄대기에 들어갔는지 확인하지 못했어요. 다시 넣기 전에 인쇄대기 목록을 확인해 주세요'
        );
      }

      onSent();
      onDone(`인쇄대기에 ${items.length}줄을 넣었어요`);
    });
  };

  return (
    <ListDialog
      title="인쇄대기에 추가"
      onClose={onClose}
      locked={busy}
      className="sm:max-w-[760px]"
      footer={
        <>
          {error && (
            <p
              role="alert"
              className="mb-1 max-h-[60px] basis-full overflow-y-auto text-center text-[13px] text-[#a94442]"
            >
              {error}
            </p>
          )}
          <Can run={useAddToLabelQueue}>
            <button
              type="button"
              className={LIST_BUTTON_PRIMARY}
              disabled={busy || rows.length === 0}
              onClick={save}
            >
              {`${rows.length}줄 추가`}
            </button>
          </Can>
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
      <p className="mb-2.5 flex items-center gap-2">
        <label htmlFor="queue-copies" className="font-bold">
          매수
        </label>
        <input
          id="queue-copies"
          className={cn(LIST_INPUT, QUANTITY_CELL)}
          inputMode="numeric"
          aria-label="전체 매수"
          aria-invalid={!isQuantityText(all)}
          value={all}
          disabled={busy}
          onChange={(event) => setAll(event.target.value)}
        />
        <button
          type="button"
          className={LIST_SMALL}
          disabled={busy}
          onClick={() => {
            const problem = quantityProblem([all]);

            setError(problem ?? '');

            if (problem) return;

            setCopies(
              Object.fromEntries(rows.map(({ sku }) => [sku.skuId, all]))
            );
          }}
        >
          전체적용
        </button>
      </p>

      <table className={LIST_TABLE}>
        <thead>
          <tr>
            <th scope="col">상품명</th>
            <th scope="col">옵션명</th>
            <th scope="col">상품코드</th>
            <th scope="col">매수</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ group, sku }) => (
            <tr key={sku.skuId}>
              <td>{group.groupName}</td>
              <td>{sku.skuName}</td>
              <td>{sku.skuCode}</td>
              <td className="text-center">
                <input
                  className={cn(LIST_INPUT, QUANTITY_CELL)}
                  inputMode="numeric"
                  aria-label={`${sku.skuName} 매수`}
                  aria-invalid={!isQuantityText(copies[sku.skuId] ?? '1')}
                  value={copies[sku.skuId] ?? '1'}
                  disabled={busy}
                  onChange={(event) =>
                    setCopies((prev) => ({
                      ...prev,
                      [sku.skuId]: event.target.value,
                    }))
                  }
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </ListDialog>
  );
}
