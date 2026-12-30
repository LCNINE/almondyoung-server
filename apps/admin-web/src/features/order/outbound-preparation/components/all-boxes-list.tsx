'use client';

import type { OutboundPreparationSummary } from '@/lib/types/dto/fulfillment';
import { BoxTable } from './box-table';
import { useNow } from './bucket-list';
import { OrderHistoryLink } from './order-history-link';

export const ALL_PRINT_BUCKETS = ['ready', 'partial', 'unavailable'] as const;

// 전체 줄의 내역. 출고 여부가 섞여 있어 여기서는 고르거나 발급하지 않고 보기만 한다
export function AllBoxesList({
  summary,
  historyHref,
}: {
  summary: OutboundPreparationSummary;
  historyHref?: string;
}) {
  const now = useNow();
  const rows = ALL_PRINT_BUCKETS.flatMap((key) =>
    (
      summary.buckets.find((entry) => entry.bucket === key)?.shipments ?? []
    ).map((shipment) => ({ key, shipment }))
  );
  const hidden = ALL_PRINT_BUCKETS.reduce((total, key) => {
    const bucket = summary.buckets.find((entry) => entry.bucket === key);

    return total + (bucket ? bucket.count - bucket.shipments.length : 0);
  }, 0);

  return (
    <section className="space-y-3" aria-label="전체 내역">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">전체 내역</h2>
        {historyHref && <OrderHistoryLink href={historyHref} />}
      </div>
      <p className="text-sm text-muted-foreground">
        송장은 완전출고 줄에서 발급해요.
        {hidden > 0 &&
          ` 아직 안 불러온 ${hidden}건은 각 줄의 더 보기로 불러와요.`}
      </p>
      <BoxTable
        rows={rows.map(({ key, shipment }) => ({ bucket: key, shipment }))}
        now={now}
        showsBucket
      />
    </section>
  );
}
