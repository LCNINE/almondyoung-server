import { useState } from 'react';
import { ApiError } from '../../core/data/httpClient';
import { errorMessage } from '../../core/data/errorMessage';
import { cn } from '../../core/design/cn';
import { workSummary } from '../../core/operations/pendingWork';
import { useCancelPutaway } from '../../domains/inbound/mutations';
import { useTodayPutaways } from '../../domains/inbound/queries';
import type { TodayPutaway } from '../../domains/inbound/types';

const TIME = new Intl.DateTimeFormat('ko-KR', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'Asia/Seoul',
});

function rejection(error: unknown, alreadyCanceled: boolean) {
  if (error instanceof ApiError && error.status === 400)
    return '적치한 날이 지나 물류앱에서 취소할 수 없어요. 재고 이동으로 옮겨 주세요';
  if (error instanceof ApiError && error.status === 409 && alreadyCanceled)
    return '이미 취소한 적치예요';
  if (error instanceof ApiError && error.status === 409)
    return '선반에 남은 수량이 모자라요. 이미 출고했거나 옮긴 물건이에요';

  return errorMessage(error);
}

/** 오늘 적치한 것 — 잘못 올렸으면 줄마다 적치를 취소한다 */
export function TodayPutaways({ warehouseId }: { warehouseId: string }) {
  return <TodayPutawayList key={warehouseId} warehouseId={warehouseId} />;
}

function TodayPutawayList({ warehouseId }: { warehouseId: string }) {
  const today = useTodayPutaways(warehouseId);
  const cancel = useCancelPutaway();
  const [asking, setAsking] = useState<TodayPutaway | null>(null);
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [notice, setNotice] = useState<string | null>(null);
  const items = today.data ?? [];

  if (items.length === 0 && !notice) return null;

  function ask(item: TodayPutaway) {
    setNotice(null);
    setKey(crypto.randomUUID());
    setAsking(item);
  }

  async function confirm(item: TodayPutaway) {
    try {
      await cancel.mutateAsync({
        workLogId: item.workLogId,
        idempotencyKey: key,
        summary: workSummary([{ name: item.skuName, quantity: item.quantity }]),
      });
      setAsking(null);
      setNotice(
        `적치를 취소했어요 · ${item.skuName} ${item.quantity}개 적치 대기로`
      );
    } catch (error) {
      setAsking(null);
      const fresh = await today.refetch();
      const alreadyCanceled =
        fresh.data?.some(
          (row) => row.workLogId === item.workLogId && row.canceled
        ) === true;
      setNotice(rejection(error, alreadyCanceled));
    }
  }

  return (
    <section
      className="rounded-xl border border-zinc-200 bg-white"
      aria-label="오늘 적치한 것"
    >
      <h2 className="flex items-baseline gap-2 px-4 py-3 font-semibold">
        오늘 적치한 것
        <span className="text-xs font-normal text-zinc-500">
          잘못 올렸으면 취소할 수 있어요
        </span>
      </h2>
      {notice ? (
        <p
          role="status"
          className="mx-4 mb-2 rounded-lg bg-zinc-100 px-3 py-2 text-sm"
        >
          {notice}
        </p>
      ) : null}
      <ul>
        {items.map((item) => (
          <li
            key={item.workLogId}
            aria-label={item.skuName}
            className="border-t border-zinc-100 px-4 py-3"
          >
            <div
              className={cn(
                'flex items-center gap-3',
                item.canceled && 'opacity-50'
              )}
            >
              <span
                className={cn(
                  'flex-1',
                  item.canceled && 'text-zinc-400 line-through'
                )}
              >
                <span className="block font-medium">{item.skuName}</span>
                <span className="text-xs text-zinc-500">
                  {TIME.format(new Date(item.at))} · {item.quantity}개 →{' '}
                  {item.toLocationCode}
                  {item.shelfInput === 'picked' ? ' · 직접 고름' : ''}
                </span>
              </span>
              {item.canceled ? (
                <span className="text-sm text-zinc-500">취소됨</span>
              ) : null}
              {item.canCancel ? (
                <button
                  type="button"
                  className="rounded-lg border px-3 py-1.5 text-sm"
                  onClick={() => ask(item)}
                >
                  적치 취소
                </button>
              ) : null}
            </div>
            {asking?.workLogId === item.workLogId ? (
              <div
                role="alertdialog"
                aria-label="적치 취소 확인"
                className="mt-3 rounded-lg bg-zinc-50 p-3"
              >
                <p className="text-sm">
                  {item.toLocationCode}에서 {item.quantity}개를 꺼내 입고존에
                  다시 놓았나요?
                </p>
                <div className="mt-2 flex justify-end gap-2">
                  <button
                    type="button"
                    className="rounded-lg border px-3 py-1.5 text-sm"
                    onClick={() => setAsking(null)}
                  >
                    아니요
                  </button>
                  <button
                    type="button"
                    disabled={cancel.isPending}
                    className="rounded-lg bg-zinc-900 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
                    onClick={() => void confirm(item)}
                  >
                    적치 취소
                  </button>
                </div>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
