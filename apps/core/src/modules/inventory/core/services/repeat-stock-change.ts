import { and, desc, eq, gte, isNull, like, notExists, notInArray, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { ConflictError } from '@app/shared';
import { DbTx, wmsTables } from '../../schema/inventory.schema';

const WINDOW_MS = 60 * 60 * 1000;
const HITS_MAX = 1000;

export interface RepeatCheckInput {
  direction: 'in' | 'out';
  warehouseId: string;
  lines: readonly { skuId: string; quantity: number }[];
  knownEventIds: readonly string[];
}

export interface RecentStockEvent {
  eventId: string;
  skuId: string;
  quantity: number;
  occurredAt: Date;
}

export class RecentSameStockChangeError extends ConflictError {
  constructor(direction: RepeatCheckInput['direction'], hits: readonly RecentStockEvent[]) {
    super(
      `한 시간 안에 같은 상품이 같은 수량으로 ${direction === 'in' ? '입고' : '출고'}됐어요. 내역을 확인해 주세요`,
      {
        recentSameStockChanges: hits.map((hit) => ({ ...hit, occurredAt: hit.occurredAt.toISOString() })),
      },
    );
  }

  getErrorCode(): string {
    return 'RECENT_SAME_STOCK_CHANGE';
  }
}

/** 최근 같은 입고·출고가 있으면 거절한다. (SKU, 창고) 재고 잠금을 쥔 채, 쓰기 전에 부른다. */
export async function assertNoRecentSameStockChange(tx: DbTx, input: RepeatCheckInput): Promise<void> {
  const lines = [...new Map(input.lines.map((line) => [`${line.skuId}:${line.quantity}`, line])).values()];

  if (lines.length === 0) return;

  const events = wmsTables.stockEvents;
  const reversals = alias(events, 'reversals');
  const sameMove =
    input.direction === 'in'
      ? and(eq(events.transitionType, 'RECEIVE'), eq(events.toWarehouseId, input.warehouseId))
      : and(
          eq(events.transitionType, 'ADJUST_DOWN'),
          eq(events.fromWarehouseId, input.warehouseId),
          like(events.reason, '출고%'),
        );

  const hits = await tx
    .select({
      eventId: events.id,
      skuId: events.skuId,
      quantity: events.quantity,
      occurredAt: events.occurredAt,
    })
    .from(events)
    .where(
      and(
        sameMove,
        gte(events.occurredAt, new Date(Date.now() - WINDOW_MS)),
        or(...lines.map((line) => and(eq(events.skuId, line.skuId), eq(events.quantity, line.quantity)))),
        eq(events.eventStatus, 'POSTED'),
        isNull(events.voidedByEventId),
        isNull(events.reversalOfEventId),
        isNull(events.correctsEventId),
        notExists(tx.select({ id: reversals.id }).from(reversals).where(eq(reversals.reversalOfEventId, events.id))),
        input.knownEventIds.length > 0 ? notInArray(events.id, [...input.knownEventIds]) : undefined,
      ),
    )
    .orderBy(desc(events.occurredAt))
    .limit(HITS_MAX);

  if (hits.length > 0) throw new RecentSameStockChangeError(input.direction, hits);
}
