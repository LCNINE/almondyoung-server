'use client';

import Link from 'next/link';
import { useState } from 'react';
import { kstToday } from '@/features/order/matching/lib/date-key';
import {
  ReserveShortageView,
  arrivalLabel,
  shortageKindsText,
} from '@/lib/api/domains/orders/order-progress.shape';

/** 예약 줄에서 모자란 상품·수량·입고 예정. 좁은 칸이라 첫 상품만 두 줄까지 보이고, 나머지는 줄 안에서 펼친다. */
export function ShortageCell(props: {
  shortage: ReserveShortageView;
  now: Date;
}) {
  const { shortage, now } = props;
  const [expanded, setExpanded] = useState(false);
  const { items } = shortage;
  const foldable = items.length > 1;
  const shown = foldable && !expanded ? items.slice(0, 1) : items;
  const today = kstToday(now);

  return (
    <div className="flex flex-col gap-[3px] break-keep text-left">
      <div className="flex items-center gap-2 text-xs">
        <span className="font-bold">{shortageKindsText(shortage)} 모자람</span>
        <Link
          target="_blank"
          rel="noopener noreferrer"
          href={`/order/fulfillments?shipmentId=${encodeURIComponent(shortage.shipmentId)}`}
          className="ml-auto whitespace-nowrap text-primary underline underline-offset-2"
        >
          상자 상세
        </Link>
      </div>
      <ul role="list" aria-label="모자란 상품" className="space-y-1">
        {shown.map((item) => (
          <li key={item.skuId}>
            <div title={item.skuName} className="line-clamp-2">
              {item.skuName}
            </div>{' '}
            <div className="flex flex-wrap gap-x-2 text-xs">
              <span className="whitespace-nowrap font-semibold tabular-nums">
                {item.shortQty.toLocaleString('ko-KR')}개 부족
              </span>{' '}
              <span className="whitespace-nowrap text-muted-foreground">
                {arrivalLabel(item.expectedArrival, today) || '입고 예정일 없음'}
              </span>
            </div>
          </li>
        ))}
      </ul>
      {foldable && (
        <button
          type="button"
          aria-expanded={expanded}
          className="self-start text-xs text-primary underline underline-offset-2"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? '접기' : `외 ${items.length - 1}개`}
        </button>
      )}
    </div>
  );
}
