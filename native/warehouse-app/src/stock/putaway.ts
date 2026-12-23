import { useCallback, useEffect, useRef, useState } from 'react';
import { useWorkRuntime } from '../core/operations/OperationContext';
import {
  isTooOldToResend,
  type StoredOperation,
} from '../core/operations/operationStore';
import { usePutawayPending } from '../domains/inbound/queries';
import { seoulDate } from '../domains/inbound/receiptHistory';
import {
  isActionablePutaway,
  type PutawayPendingItem,
  type ReceiptSource,
} from '../domains/inbound/types';
import type { QueueReceipt } from './labelQueue';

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
/** 켜 둔 사이 오래된 적치가 생겼는지 다시 보는 간격 */
const LOOK_AGAIN_MS = 60_000;

export interface PutawayRow {
  skuId: string;
  name: string;
  source: string;
  /** 넣을 수 있는 수량. 전부 막혔으면 막힌 수량 */
  quantity: number;
  usualCode: string | null;
  canRemember: boolean;
  /** 넣을 수 없는 입고의 까닭과 수량 */
  blocked: Array<{ reason: string; quantity: number }>;
  /** 넣을 수 있는 입고. 비면 고를 수 없는 상품이다 */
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

const total = (all: Array<{ quantity: number }>) =>
  all.reduce((t, { quantity }) => t + quantity, 0);

/** 같은 상품은 한 줄로 합친다. 넣을 수 없는 입고는 그 줄 안에 까닭마다 모은다. */
export function putawayRows(
  items: PutawayPendingItem[],
  now = new Date()
): PutawayRow[] {
  const groups = new Map<string, PutawayPendingItem[]>();

  for (const item of items) {
    const group = groups.get(item.skuId);

    if (group) group.push(item);
    else groups.set(item.skuId, [item]);
  }

  return [...groups].map(([skuId, group]) => {
    const latest = group.reduce((a, b) =>
      Date.parse(b.receivedAt) >= Date.parse(a.receivedAt) ? b : a
    );
    const lines: PutawayRow['lines'] = [];
    const reasons = new Map<string, number>();

    for (const item of group) {
      if (isActionablePutaway(item)) {
        lines.push({ lineId: item.lineId, quantity: item.pendingQty });
        continue;
      }

      const reason = blockedText(item);
      reasons.set(
        reason,
        (reasons.get(reason) ?? 0) + Math.max(0, item.pendingQty)
      );
    }

    const blocked = [...reasons].map(([reason, quantity]) => ({
      reason,
      quantity,
    }));

    return {
      skuId,
      name: nameOf(latest),
      source: sourceText(latest, now),
      quantity: total(lines.length ? lines : blocked),
      usualCode: latest.usualLocationCode ?? null,
      canRemember: latest.canRememberUsual === true,
      blocked,
      lines,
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

/** 이 화면의 창들이 보낸 입고와 적치의 결과. 이 화면이 보내지 않은 적치도 저장된 작업에서 찾아 함께 알린다 */
export function useReceipts() {
  const runner = useWorkRuntime()?.runner;
  const [receipts, setReceipts] = useState<QueueReceipt[]>([]);
  const mine = useRef(new Set<string>());

  const put = useCallback(
    (next: QueueReceipt) =>
      setReceipts((now) => [
        ...now.filter((r) => r.key !== next.key),
        ...(next.state === 'rejected' ? [] : [next]),
      ]),
    []
  );

  const note = useCallback(
    (next: QueueReceipt) => {
      mine.current.add(next.key);
      put(next);
    },
    [put]
  );

  useEffect(() => {
    if (!runner) return;

    const waiting = new Set<string>();

    const look = () => {
      const all = runner
        .getSnapshot()
        .filter((op) => op.path === PUTAWAY_BATCH_PATH);
      const isOld = (op: StoredOperation) => isTooOldToResend(op, Date.now());
      const left = new Set(
        all
          .filter((op) => !isOld(op) && !mine.current.has(op.id))
          .map((op) => op.id)
      );

      // 너무 오래된 적치는 다시 보내지 않아 결과가 오지 않는다. 입고까지 막아 두지 않는다.
      for (const { id } of all.filter(isOld))
        if (mine.current.delete(id)) waiting.add(id);

      for (const key of left) {
        if (waiting.has(key)) continue;

        waiting.add(key);
        put({ key, state: 'sent', warehouseId: null, skuIds: null });
      }

      for (const key of waiting) {
        if (left.has(key)) continue;

        waiting.delete(key);
        put({ key, state: 'received', warehouseId: null, skuIds: null });
      }
    };

    look();
    const stop = runner.subscribe(look);
    const timer = setInterval(look, LOOK_AGAIN_MS);

    return () => {
      stop();
      clearInterval(timer);
    };
  }, [runner, put]);

  return [receipts, note] as const;
}
