'use client';

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { OutboundPreparationSummary } from '@/lib/types/dto/fulfillment';
import { APART_REASON_LABELS, plannedOrderText } from '../preparation-model';
import { BUCKET_LABELS } from './bucket-table';
import { OrderAgeCell, useNow } from './bucket-list';
import { OrderHistoryLink } from './order-history-link';

export const ALL_PRINT_BUCKETS = ['ready', 'partial', 'unavailable'] as const;

// 전체 줄의 내역. 출고 여부가 섞여 있어 여기서는 고르거나 발급하지 않고 보기만 한다
export function AllBoxesList({
  summary,
  historyHref,
}: {
  summary: OutboundPreparationSummary;
  // 별도인쇄건은 주문일이 아니라 보낼 것을 더한 날로 거르므로 주문내역과 기간이 맞지 않아 두지 않는다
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
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>구분</TableHead>
              <TableHead>주문번호</TableHead>
              <TableHead>주문일</TableHead>
              <TableHead>상품</TableHead>
              <TableHead>수량</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(({ key, shipment }) => (
              <TableRow key={shipment.shipmentId}>
                <TableCell className="whitespace-nowrap font-semibold">
                  {BUCKET_LABELS[key]}
                </TableCell>
                <TableCell className="tabular-nums">
                  {plannedOrderText(shipment)}
                  {shipment.apartReasons?.length ? (
                    <span className="mt-1 block w-fit rounded bg-muted px-1.5 py-0.5 text-xs font-semibold text-foreground">
                      {shipment.apartReasons
                        .map((reason) => APART_REASON_LABELS[reason])
                        .join(' · ')}
                    </span>
                  ) : null}
                </TableCell>
                <TableCell className="whitespace-nowrap tabular-nums">
                  <OrderAgeCell orderedAt={shipment.orderedAt} now={now} />
                </TableCell>
                <TableCell>{shipment.itemSummary}</TableCell>
                <TableCell className="tabular-nums">
                  {shipment.totalQty}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}
