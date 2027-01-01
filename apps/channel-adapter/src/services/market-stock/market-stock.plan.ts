import type { MarketStockItem } from '../../types';

export type SendCause = 'zero' | 'changed' | 'resend';

export type PlannedSend = { channelItemId: string; quantity: number; cause: SendCause };

/** 마켓 재고는 우리 모르게 바뀐다 — 값이 그대로여도 하루에 한 번은 다시 보낸다. */
const RESEND_AFTER_MS = 24 * 60 * 60 * 1000;

const CAUSE_ORDER: Record<SendCause, number> = { zero: 0, changed: 1, resend: 2 };

type SentRecord = Pick<
  MarketStockItem,
  'lastSentQuantity' | 'lastSentAt' | 'resendRequestedAt' | 'plannedQuantity' | 'nextAttemptAt'
>;

/**
 * 이번 회차에 마켓으로 보낼 것과 순서를 정한다 (#1246, 설계 §4·§5).
 *
 * 0 은 언제 보내도 팔린 재고를 되살리지 않으므로 바로 보낸다. 0 이 아닌 값은 수집이 따라잡은 뒤(`caughtUp`)에만
 * 보낸다 — 마켓이 이미 판 것을 모르는 채 보내면 그만큼 다시 팔린다.
 *
 * 실패한 값은 다음 시도 시각까지 기다린다. 값이 바뀌었으면 새 시도이므로 기다리지 않는다.
 */
export function planMarketStock(input: {
  /** core 가 정한 값. `null` 은 «보내지 않음»이다. */
  targets: readonly { channelItemId: string; quantity: number | null }[];
  items: ReadonlyMap<string, SentRecord>;
  caughtUp: boolean;
  now: Date;
}): PlannedSend[] {
  const { targets, items, caughtUp, now } = input;
  const sentAt = (channelItemId: string) => items.get(channelItemId)?.lastSentAt?.getTime() ?? 0;

  return targets
    .flatMap(({ channelItemId, quantity }): PlannedSend[] => {
      if (quantity === null) return [];
      if (quantity > 0 && !caughtUp) return [];
      const item = items.get(channelItemId);
      if (item?.nextAttemptAt && item.nextAttemptAt > now && quantity === item.plannedQuantity) return [];
      const cause = causeOf(quantity, item, now);
      return cause ? [{ channelItemId, quantity, cause }] : [];
    })
    .sort((a, b) => CAUSE_ORDER[a.cause] - CAUSE_ORDER[b.cause] || sentAt(a.channelItemId) - sentAt(b.channelItemId));
}

/**
 * 더 보낼 것이 없는데 실패 기록이 남은 상품. 실패 기록은 다시 보내 성공해야 지워지므로, 연결이 끊겼거나 값이 되돌아와
 * 보내지 않게 된 상품은 여기서 골라 지운다.
 */
export function settledFailures(input: {
  targets: readonly { channelItemId: string; quantity: number | null }[];
  items: ReadonlyMap<string, SentRecord & Pick<MarketStockItem, 'lastError'>>;
  now: Date;
}): string[] {
  const quantities = new Map(input.targets.map(({ channelItemId, quantity }) => [channelItemId, quantity]));
  return [...input.items].flatMap(([channelItemId, item]) => {
    if (item.lastError === null) return [];
    const quantity = quantities.get(channelItemId) ?? null;
    return quantity === null || causeOf(quantity, item, input.now) === null ? [channelItemId] : [];
  });
}

function causeOf(quantity: number, item: SentRecord | undefined, now: Date): SendCause | null {
  const changed = quantity !== (item?.lastSentQuantity ?? null);
  const flagged = item?.resendRequestedAt != null;
  if (quantity === 0 && (changed || flagged)) return 'zero';
  if (changed) return 'changed';
  const expired = !item?.lastSentAt || now.getTime() - item.lastSentAt.getTime() >= RESEND_AFTER_MS;
  return flagged || expired ? 'resend' : null;
}
