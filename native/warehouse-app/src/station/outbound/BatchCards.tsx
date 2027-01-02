import { useQueries } from '@tanstack/react-query';
import { useApiClient } from '../../core/data/ApiClientProvider';
import { cn } from '../../core/design/cn';
import { batchNameOf } from '../../domains/outbound/batchStatus';
import { fetchBatchPickList } from '../../domains/outbound/pickList';
import { useOutboundBatches } from '../../domains/outbound/queries';
import type { OutboundBatchSummary } from '../../domains/outbound/types';
import { fetchBatchWorkItems } from '../../domains/outbound/waybillLabel';
import { batchRowOf } from '../home/homeStats';

const TIME = new Intl.DateTimeFormat('ko-KR', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'Asia/Seoul',
});

/** 출고 메뉴 첫 화면 — 진행 중·시작 전 배치 카드. 출고검수를 누르면 그 배치가 지금 배치가 된다 */
export function BatchCards({
  warehouseId,
  currentId,
  onPick,
}: {
  warehouseId: string | null;
  currentId: string | null;
  onPick(batch: OutboundBatchSummary): void;
}) {
  const api = useApiClient();
  const picking = useOutboundBatches(warehouseId, 'picking');
  const created = useOutboundBatches(warehouseId, 'created');
  const batches = [...(picking.data ?? []), ...(created.data ?? [])].filter(
    (batch, i, all) => all.findIndex((b) => b.id === batch.id) === i
  );
  const work = useQueries({
    queries: batches.map((batch) => ({
      queryKey: ['batch-work-items', batch.id],
      refetchInterval: 10_000,
      queryFn: () => fetchBatchWorkItems(api, batch.id),
    })),
  });
  const picks = useQueries({
    queries: batches.map((batch) => ({
      queryKey: ['batch-pick-list', batch.id],
      refetchInterval: 30_000,
      retry: false,
      queryFn: () => fetchBatchPickList(api, batch.id),
    })),
  });

  if (picking.data && created.data && batches.length === 0)
    return (
      <p className="rounded-2xl border border-[#e3e6ea] bg-white px-6 py-10 text-center text-[#71717a]">
        검수할 배치가 없어요
      </p>
    );

  return (
    <div
      aria-label="배치"
      className="grid grid-cols-3 items-start gap-3.5 max-[900px]:grid-cols-2"
    >
      {batches.map((batch, i) => {
        const items = work[i]?.data;
        const row = items ? batchRowOf(batch.id, items) : null;
        const left = row ? row.total - row.done : null;
        const rows = picks[i]?.data?.rows ?? [];
        const kinds = new Set(rows.map((r) => r.skuId)).size;
        const current = batch.id === currentId;

        return (
          <div
            key={batch.id}
            aria-label={batch.batchNumber}
            data-current={current || undefined}
            className={cn(
              'overflow-hidden rounded-2xl bg-white',
              current ? 'border-2 border-[#18181b]' : 'border border-[#e3e6ea]'
            )}
          >
            <div className="flex items-center border-b border-[#eceef1] px-4 py-[13px]">
              <span>
                <span className="block text-xs text-[#71717a]">
                  {batch.createdAt
                    ? TIME.format(new Date(batch.createdAt))
                    : '-'}
                </span>
                <span className="text-[17px] font-bold">
                  {batch.batchNumber}
                </span>
              </span>
              <span className="ml-auto rounded-full bg-[#f3e8ff] px-2.5 py-1 text-xs font-semibold text-[#7e22ce]">
                {batch.startedAt === null ? '시작 전' : (row?.status ?? '-')}
              </span>
            </div>
            <div className="grid grid-cols-[64px_1fr] gap-y-2 px-4 py-2.5 text-sm">
              <span className="text-[#8a94a6]">이름</span>
              <span className="truncate font-semibold">
                {batchNameOf(batch) ?? '-'}
              </span>
              <span className="text-[#8a94a6]">진행</span>
              <span className="font-semibold">
                {row ? `송장 ${row.done} / ${row.total}건 출고` : '-'}
              </span>
            </div>
            <div className="flex items-center gap-3 border-t border-[#eceef1] px-4 py-2.5">
              <span className="size-11 shrink-0 rounded-lg bg-[#f1f5f9]" />
              <span className="min-w-0">
                <span className="block truncate text-[15px] font-semibold">
                  {rows[0]?.skuName ?? '상품은 배치를 시작하면 보여요'}
                </span>
                <span className="text-[13px] text-[#71717a]">
                  {kinds > 1 ? `외 ${kinds - 1}종 · ` : ''}송장{' '}
                  {row?.total ?? batch.totalBoxes ?? batch.totalItems}건
                </span>
              </span>
            </div>
            <div className="px-4 pb-3.5">
              <button
                type="button"
                onClick={() => onPick(batch)}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-[10px] bg-[#0d9488] text-[15px] font-semibold text-white"
              >
                출고검수
                <span className="rounded-full bg-black/20 px-2 py-0.5 text-xs text-[#fde047]">
                  {left === null ? '-' : left > 0 ? `미검수 ${left}건` : '완료'}
                </span>
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
