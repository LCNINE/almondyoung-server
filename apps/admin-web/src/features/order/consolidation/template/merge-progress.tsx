'use client';

import Link from 'next/link';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import {
  LIST_BUTTON_PRIMARY,
  LIST_LINK,
  LIST_SMALL,
  LIST_TABLE,
} from '@/features/order/history/components/list/list-dialog';
import { progressHref } from '@/features/order/fulfillments/detail/consolidation-result';
import { cn } from '@/lib/utils/ui';
import { summarizeBulk, type BulkResult } from '../board-model';

const UNCONFIRMED_TEXT = '응답을 받지 못해 묶였는지 알 수 없어요.';

function needsLook(result: BulkResult): boolean {
  return result.status !== 'done' || result.outcome?.targetShipmentId === null;
}

function resultText(result: BulkResult): string {
  if (result.status === 'failed') {
    return `실패 · ${result.message}`;
  }

  if (result.status === 'unconfirmed') {
    return `확인 필요 · ${UNCONFIRMED_TEXT}`;
  }

  return `요청함 · ${result.message}`;
}

export function MergeProgress({
  done,
  total,
  running,
  results,
  canRetry,
  onRetry,
  onClose,
}: {
  done: number;
  total: number;
  running: boolean;
  results: readonly BulkResult[];
  canRetry: boolean;
  onRetry: (result: BulkResult) => void;
  onClose: () => void;
}) {
  const percent = total === 0 ? 100 : Math.round((done / total) * 100);
  const allDone = results.every((result) => result.status === 'done');
  const rows = results.filter(needsLook);
  const blockWhileRunning = (event: Event) => {
    if (running) {
      event.preventDefault();
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !running) {
          onClose();
        }
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        showCloseButton={false}
        onEscapeKeyDown={blockWhileRunning}
        onInteractOutside={blockWhileRunning}
        className="flex w-[500px] max-w-[calc(100%-2rem)] flex-col gap-2.5 rounded-[8px] border-[3px] border-[#aaa] bg-[#f8f8f8] px-[18px] py-5 text-[12px] text-[#333] sm:max-w-[500px]"
      >
        <DialogTitle className="text-center text-[13px] font-bold">
          {running ? '묶음정리 중' : '묶음정리 완료'}
        </DialogTitle>
        <div
          role="progressbar"
          aria-label="묶음정리 진행"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={done}
          className="relative h-7 overflow-hidden rounded-[3px] border border-[#9fb8d4] bg-white"
        >
          <div
            className="absolute inset-y-0 left-0 bg-[linear-gradient(#a9c4e2,#8fb0d6)]"
            style={{ width: `${percent}%` }}
          />
          <span className="relative block text-center text-[18px] leading-[26px]">
            {done} / {total}
          </span>
        </div>
        {!running && (
          <>
            <p className="text-center">
              {allDone
                ? `${results.length}묶음을 모두 묶었습니다.`
                : summarizeBulk(results)}
            </p>
            {rows.length > 0 && (
              <div className="max-h-[50vh] overflow-auto bg-white">
                <table className={LIST_TABLE}>
                  <thead>
                    <tr>
                      <th>주문번호</th>
                      <th>결과</th>
                      <th>기능</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((result) => (
                      <tr key={result.key}>
                        <td className="whitespace-nowrap">
                          {result.orderNos.split(', ').map((no) => (
                            <div key={no}>{no}</div>
                          ))}
                        </td>
                        <td
                          className={cn(
                            result.status === 'failed' && 'text-[#c20000]'
                          )}
                        >
                          {resultText(result)}
                        </td>
                        <td className="text-center">
                          <RowAction
                            result={result}
                            canRetry={canRetry}
                            onRetry={onRetry}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="flex justify-center">
              <button
                type="button"
                className={LIST_BUTTON_PRIMARY}
                onClick={onClose}
              >
                확인
              </button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function RowAction({
  result,
  canRetry,
  onRetry,
}: {
  result: BulkResult;
  canRetry: boolean;
  onRetry: (result: BulkResult) => void;
}) {
  if (result.status === 'unconfirmed') {
    return (
      <button
        type="button"
        className={LIST_SMALL}
        disabled={!canRetry}
        onClick={() => onRetry(result)}
      >
        다시 확인
      </button>
    );
  }

  if (result.status === 'done') {
    return (
      <Link
        className={LIST_LINK}
        href={progressHref(result.base.progressShipmentId)}
      >
        진행 보기
      </Link>
    );
  }

  return <>-</>;
}
