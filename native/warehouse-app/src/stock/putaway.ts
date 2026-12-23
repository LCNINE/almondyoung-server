import { useEffect } from 'react';
import { usePutawayPending } from '../domains/inbound/queries';
import { seoulDate } from '../domains/inbound/receiptHistory';
import {
  isActionablePutaway,
  type PutawayPendingItem,
  type ReceiptSource,
} from '../domains/inbound/types';

export const PUT_NOW = '지금 선반에 넣기';
export const PUTAWAY_BATCH_PATH = '/inbound/putaway/batch';
/** 서버가 한 번에 받는 입고 줄 수 */
export const PUTAWAY_MAX_LINES = 200;

const SOURCE: Record<ReceiptSource, string> = {
  direct: '상품 입고',
  purchase_order: '발주 입고',
  inbound_shipment: '선적 상자',
};
const DAY_MS = 86_400_000;

export interface PutawayRow {
  key: string;
  skuId: string;
  name: string;
  source: string;
  quantity: number;
  usualCode: string | null;
  canRemember: boolean;
  /** 넣을 수 없는 까닭. null 이면 넣을 수 있다 */
  blocked: string | null;
  lines: Array<{ lineId: string; quantity: number }>;
}

function nameOf({ productName, skuName }: PutawayPendingItem) {
  if (!productName || skuName.includes(productName)) return skuName;

  return `${productName} ${skuName}`;
}

function sourceText({ source, receivedAt }: PutawayPendingItem, now: Date) {
  const at = new Date(receivedAt);
  const day = seoulDate(at);
  const when =
    day === seoulDate(now)
      ? '오늘'
      : day === seoulDate(new Date(now.getTime() - DAY_MS))
        ? '어제'
        : at.toLocaleDateString('ko-KR', {
            timeZone: 'Asia/Seoul',
            month: 'long',
            day: 'numeric',
          });

  return `${SOURCE[source] ?? '입고'} · ${when}`;
}

function blockedText({ putawayBlockReason }: PutawayPendingItem) {
  switch (putawayBlockReason) {
    case 'CANCELED':
      return '취소된 입고예요';
    case 'NOTHING_PENDING':
    case 'ALREADY_PUTAWAY':
      return '이미 선반에 넣었어요';
    case 'ORIGIN_STOCK_INCONSISTENT':
      return '입고 기록과 재고가 맞지 않아요. 관리자에게 알려 주세요';
    default:
      return '입고 기록을 확인하지 못했어요. 관리자에게 알려 주세요';
  }
}

/** 같은 상품은 한 줄로 합친다. 넣을 수 없는 입고는 그 상품의 다른 줄로 나눈다. */
export function putawayRows(
  items: PutawayPendingItem[],
  now = new Date()
): PutawayRow[] {
  const groups = new Map<string, PutawayPendingItem[]>();

  for (const item of items) {
    const key = isActionablePutaway(item)
      ? item.skuId
      : `${item.skuId}:${blockedText(item)}`;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }

  return [...groups].map(([key, group]) => {
    const latest = group.reduce((a, b) =>
      Date.parse(b.receivedAt) >= Date.parse(a.receivedAt) ? b : a
    );

    return {
      key,
      skuId: latest.skuId,
      name: nameOf(latest),
      source: sourceText(latest, now),
      quantity: group.reduce((t, i) => t + Math.max(0, i.pendingQty), 0),
      usualCode: latest.usualLocationCode ?? null,
      canRemember: latest.canRememberUsual === true,
      blocked: key === latest.skuId ? null : blockedText(latest),
      lines: group.map((i) => ({ lineId: i.lineId, quantity: i.pendingQty })),
    };
  });
}

/** 선반에 안 넣은 물건을 끝 쪽까지 읽는다. 다 읽기 전에는 rows 가 null 이다. */
export function usePutawayRows(
  warehouseId: string | null,
  /** 방금 넣은 줄과 넣은 때. 그 전에 읽기 시작한 목록에는 아직 남아 있다 */
  done?: ReadonlyMap<string, number>
) {
  const pending = usePutawayPending(warehouseId, 'all');
  const { hasNextPage, isFetching, isError, fetchNextPage } = pending;

  useEffect(() => {
    if (hasNextPage && !isFetching && !isError)
      void fetchNextPage({ cancelRefetch: false });
  }, [hasNextPage, isFetching, isError, fetchNextPage]);

  const isDone = ({ lineId, requestedAt = 0 }: PutawayPendingItem) =>
    requestedAt <= (done?.get(lineId) ?? -1);
  const rows =
    pending.data && !hasNextPage
      ? putawayRows(pending.data.items.filter((i) => !isDone(i)))
      : null;

  return { rows, error: pending.error, isFetching, refetch: pending.refetch };
}
