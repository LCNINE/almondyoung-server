'use client';

import { useState } from 'react';
import { Can } from '@/components/auth/can';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import {
  useApplyNameMatch,
  useNameMatchPreview,
} from '@/lib/services/matching';
import { cn } from '@/lib/utils/cn';
import {
  BODY_CELL,
  HEAD_CELL,
  MUTED,
  PRIMARY_BUTTON,
  SMALL_BUTTON,
} from './mockup-styles';

type Progress = {
  resolved: number;
  remaining: number;
  failed: Map<string, string>;
  done: boolean;
  error: boolean;
};

export function NameMatchButton() {
  const [open, setOpen] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const preview = useNameMatchPreview(open && !progress);
  const apply = useApplyNameMatch();
  const running = !!progress && !progress.done;

  const changeOpen = (next: boolean) => {
    if (running) return;

    if (next) setProgress(null);

    setOpen(next);
  };

  // 서버가 한 번에 조금씩만 연결하므로 남은 건이 없거나 한 건도 못 연결할 때까지 이어서 부른다
  const run = async () => {
    const state: Progress = {
      resolved: 0,
      remaining: preview.data?.candidates ?? 0,
      failed: new Map(),
      done: false,
      error: false,
    };

    setProgress({ ...state });

    try {
      for (;;) {
        const batch = await apply.mutateAsync();

        state.resolved += batch.resolved;
        state.remaining = batch.skipped;
        batch.failed.forEach((f) => state.failed.set(f.matchingId, f.reason));
        setProgress({ ...state, failed: new Map(state.failed) });

        if (batch.skipped === 0 || batch.resolved === 0) break;
      }
    } catch {
      state.error = true;
    }

    setProgress({ ...state, failed: new Map(state.failed), done: true });
  };

  return (
    <Can run={useApplyNameMatch}>
      <button
        type="button"
        className={cn(SMALL_BUTTON, 'border-[#066d9b] text-[#066d9b]')}
        onClick={() => changeOpen(true)}
      >
        전부 새로 매칭하기
      </button>
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogContent
          aria-describedby={undefined}
          showCloseButton={false}
          className="flex max-h-[86vh] w-[640px] max-w-[92%] flex-col gap-0 rounded-[4px] border-0 p-0 text-[13px] text-[#333] shadow-[0_8px_30px_rgba(0,0,0,0.25)] sm:max-w-[640px]"
        >
          <div className="flex items-center justify-between border-b-2 border-b-[#066d9b] px-[18px] py-3.5">
            <DialogTitle className="text-[15px] font-bold">
              전부 새로 매칭하기
            </DialogTitle>
            <button
              type="button"
              className={SMALL_BUTTON}
              disabled={running}
              onClick={() => changeOpen(false)}
            >
              닫기
            </button>
          </div>

          <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-[18px] py-3.5">
            {progress ? (
              <div
                role="status"
                className="border border-[#ddd] bg-[#f8f8f8] px-2.5 py-2"
              >
                <p className="m-0">
                  <b>{progress.resolved}건</b> 연결했습니다
                  {progress.done
                    ? ` · 실패 ${progress.failed.size}건`
                    : ` · 남은 ${progress.remaining}건을 이어서 연결하는 중`}
                </p>
                {progress.error && (
                  <p role="alert" className="m-0 mt-1 text-[#c00]">
                    중간에 연결 결과를 받지 못했습니다. 창을 닫고 목록을 확인한
                    뒤 다시 실행해 주세요.
                  </p>
                )}
                {progress.failed.size > 0 && (
                  <ul className="m-0 mt-2 max-h-60 list-none overflow-auto p-0 text-xs">
                    {[...progress.failed].map(([matchingId, reason]) => (
                      <li key={matchingId}>
                        {matchingId}: {reason}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              <>
                <div className="border border-[#ddd] bg-[#f8f8f8] px-2.5 py-2">
                  {preview.data && !preview.isFetching && !preview.isError ? (
                    <p className="m-0">
                      연결할 상품{' '}
                      <b className="text-[#c00]">{preview.data.candidates}건</b>{' '}
                      · 그중 주문이 기다리는 상품{' '}
                      <b>{preview.data.waitingOrderCandidates}건</b>
                    </p>
                  ) : (
                    <p className="m-0">연결할 상품을 확인하고 있습니다.</p>
                  )}
                  <p className={cn(MUTED, 'm-0 mt-0.5')}>
                    이름이 똑같은 재고 상품이 딱 하나인 것만 연결합니다. 여러
                    개거나 없으면 그대로 둡니다.
                  </p>
                </div>

                {preview.isError && (
                  <p role="alert" className="m-0 text-[#c00]">
                    미리보기를 불러오지 못했습니다. 창을 닫고 다시 시도해
                    주세요.
                  </p>
                )}

                {preview.data &&
                  !preview.isFetching &&
                  !preview.isError &&
                  preview.data.sample.length > 0 && (
                    <div>
                      <div className="mb-1.5 font-bold">
                        연결 예시{' '}
                        <span className={MUTED}>
                          {preview.data.sample.length}건
                        </span>
                      </div>
                      <div className="max-h-[300px] overflow-y-auto">
                        <table
                          aria-label="연결 예시"
                          className="w-full table-fixed border-collapse"
                        >
                          <thead>
                            <tr>
                              <th className={HEAD_CELL}>
                                판매처 상품명 / 옵션
                              </th>
                              <th className={cn(HEAD_CELL, 'w-8 border-r-0')}>
                                <span className="sr-only">연결</span>
                              </th>
                              <th className={cn(HEAD_CELL, 'border-r-0')}>
                                연결될 재고 상품
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {preview.data.sample.map((candidate) => (
                              <tr key={candidate.matchingId}>
                                <td className={BODY_CELL}>
                                  {candidate.productName}
                                  {candidate.optionName && (
                                    <div className={MUTED}>
                                      {candidate.optionName}
                                    </div>
                                  )}
                                </td>
                                <td
                                  aria-hidden="true"
                                  className={cn(
                                    BODY_CELL,
                                    'border-r-0 text-center text-[#777]'
                                  )}
                                >
                                  →
                                </td>
                                <td className={cn(BODY_CELL, 'border-r-0')}>
                                  <b className="text-[#1e3a5f]">
                                    {candidate.skuName}
                                  </b>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
              </>
            )}
          </div>

          <div className="flex items-center justify-end gap-1.5 border-t border-[#ddd] px-[18px] py-3">
            <button
              type="button"
              className={cn(SMALL_BUTTON, 'h-8 px-3.5')}
              disabled={running}
              onClick={() => changeOpen(false)}
            >
              닫기
            </button>
            {!progress && (
              <button
                type="button"
                className={PRIMARY_BUTTON}
                disabled={
                  !preview.data?.candidates ||
                  preview.isFetching ||
                  preview.isError
                }
                onClick={run}
              >
                연결하기
              </button>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </Can>
  );
}
