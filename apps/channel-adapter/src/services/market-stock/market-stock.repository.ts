import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNotNull, lt, lte, notInArray, or, sql, sum } from 'drizzle-orm';
import { DbService } from '@app/db';
import type { SalesChannel } from '@packages/event-contracts/streams';
import { channelAdapterSchema, marketStockItems, marketUnsettledOrderLines, wmsOrderMappings } from '../../schema';
import type { MarketStockItem } from '../../types';
import type { PlannedSend } from './market-stock.plan';

export type UnsettledLine = { channelItemId: string; quantity: number };

/** 한 문장에 싣는 행 수. postgres 는 바인딩 값을 65,535개까지만 받는다. */
const ROWS_PER_STATEMENT = 1_000;

const NO_FAILURE = { failureCount: 0, lastError: null, nextAttemptAt: null };

/** 마켓에 보낼 재고의 저장소 (#1246) — 아직 core 에 없는 마켓 주문 줄과 상품별 전송 기록. */
@Injectable()
export class MarketStockRepository {
  constructor(private readonly dbService: DbService<typeof channelAdapterSchema>) {}

  /** 남겨 둔 주문마다의 줄. 주문번호를 주면 그 주문만 본다. */
  async unsettledLines(
    channel: SalesChannel,
    externalOrderIds?: readonly string[],
  ): Promise<Map<string, UnsettledLine[]>> {
    const result = new Map<string, UnsettledLine[]>();
    if (externalOrderIds?.length === 0) return result;
    const rows = await this.dbService.db
      .select({
        externalOrderId: marketUnsettledOrderLines.externalOrderId,
        channelItemId: marketUnsettledOrderLines.channelItemId,
        quantity: marketUnsettledOrderLines.quantity,
      })
      .from(marketUnsettledOrderLines)
      .where(
        and(
          eq(marketUnsettledOrderLines.channel, channel),
          externalOrderIds ? inArray(marketUnsettledOrderLines.externalOrderId, [...externalOrderIds]) : undefined,
        ),
      );
    for (const { externalOrderId, ...line } of rows) {
      result.set(externalOrderId, [...(result.get(externalOrderId) ?? []), line]);
    }
    return result;
  }

  /** 주문의 줄을 통째로 바꾼다. 빈 배열이면 지운다. 한 상품은 한 줄이어야 한다 — 부르는 쪽이 합쳐서 준다. */
  async replaceUnsettled(
    channel: SalesChannel,
    externalOrderId: string,
    lines: readonly UnsettledLine[],
  ): Promise<void> {
    const table = marketUnsettledOrderLines;
    await this.dbService.run(async (trx) => {
      await trx.delete(table).where(
        and(
          eq(table.channel, channel),
          eq(table.externalOrderId, externalOrderId),
          lines.length > 0
            ? notInArray(
                table.channelItemId,
                lines.map((line) => line.channelItemId),
              )
            : undefined,
        ),
      );
      if (lines.length === 0) return;
      await trx
        .insert(table)
        .values(lines.map((line) => ({ channel, externalOrderId, ...line })))
        .onConflictDoUpdate({
          target: [table.channel, table.externalOrderId, table.channelItemId],
          set: { quantity: sql`excluded.quantity`, updatedAt: sql`now()` },
        });
    });
  }

  async deleteUnsettled(channel: SalesChannel, externalOrderIds: readonly string[]): Promise<void> {
    if (externalOrderIds.length === 0) return;
    await this.dbService.db
      .delete(marketUnsettledOrderLines)
      .where(
        and(
          eq(marketUnsettledOrderLines.channel, channel),
          inArray(marketUnsettledOrderLines.externalOrderId, [...externalOrderIds]),
        ),
      );
  }

  /** 모든 채널의 줄을 (채널, 상품)으로 합친 것. 같은 창고 재고를 나눠 쓰므로 한 채널의 수량을 정할 때도 전부 필요하다. */
  async allUnsettled(): Promise<{ channelCode: SalesChannel; channelItemId: string; quantity: number }[]> {
    return this.dbService.db
      .select({
        channelCode: marketUnsettledOrderLines.channel,
        channelItemId: marketUnsettledOrderLines.channelItemId,
        quantity: sum(marketUnsettledOrderLines.quantity).mapWith(Number),
      })
      .from(marketUnsettledOrderLines)
      .groupBy(marketUnsettledOrderLines.channel, marketUnsettledOrderLines.channelItemId);
  }

  /** `before` 전에 처음 봤는데 아직 남아 있는 주문번호. */
  async unsettledOrderIdsSeenBefore(channel: SalesChannel, before: Date): Promise<string[]> {
    const rows = await this.dbService.db
      .selectDistinct({ externalOrderId: marketUnsettledOrderLines.externalOrderId })
      .from(marketUnsettledOrderLines)
      .where(and(eq(marketUnsettledOrderLines.channel, channel), lt(marketUnsettledOrderLines.firstSeenAt, before)));
    return rows.map((row) => row.externalOrderId);
  }

  /** 우리가 `OrderCreated` 를 낸 주문. core 가 이미 만들었다는 뜻은 아니다. */
  async collectedOrderIds(channel: SalesChannel, externalOrderIds: readonly string[]): Promise<Set<string>> {
    if (externalOrderIds.length === 0) return new Set();
    const rows = await this.dbService.db
      .select({ externalOrderId: wmsOrderMappings.channelOrderId })
      .from(wmsOrderMappings)
      .where(
        and(
          eq(wmsOrderMappings.salesChannel, channel),
          inArray(wmsOrderMappings.channelOrderId, [...externalOrderIds]),
        ),
      );
    return new Set(rows.map((row) => row.externalOrderId));
  }

  /** 원상품번호를 새로 배우면 실패 기록을 비운다 — «원상품번호 모름»으로 미뤄 둔 상품이 바로 나간다. */
  async rememberParents(channel: SalesChannel, parents: ReadonlyMap<string, string>): Promise<void> {
    const table = marketStockItems;
    const rows = [...parents].map(([channelItemId, parentProductId]) => ({ channel, channelItemId, parentProductId }));
    for (const batch of batchesOf(rows)) {
      await this.dbService.db
        .insert(table)
        .values(batch)
        .onConflictDoUpdate({
          target: [table.channel, table.channelItemId],
          set: { parentProductId: sql`excluded.parent_product_id`, ...NO_FAILURE, updatedAt: sql`now()` },
          setWhere: sql`${table.parentProductId} is distinct from excluded.parent_product_id`,
        });
    }
  }

  /** 마켓 재고가 우리 모르게 바뀌었을 수 있는 상품 — 보낼 값이 그대로여도 다시 보내게 한다. */
  async requestResend(channel: SalesChannel, channelItemIds: readonly string[], at: Date): Promise<void> {
    const table = marketStockItems;
    const rows = [...new Set(channelItemIds)].map((channelItemId) => ({
      channel,
      channelItemId,
      resendRequestedAt: at,
    }));
    for (const batch of batchesOf(rows)) {
      await this.dbService.db
        .insert(table)
        .values(batch)
        .onConflictDoUpdate({
          target: [table.channel, table.channelItemId],
          // 전송 직전에 세우는 표시(옛 시각)가 그사이 수집이 세운 표시를 덮지 않게 늦은 쪽을 남긴다.
          set: {
            resendRequestedAt: sql`greatest(${table.resendRequestedAt}, excluded.resend_requested_at)`,
            updatedAt: sql`now()`,
          },
        });
    }
  }

  /** `readAt` 은 보낸 수량을 계산하려고 읽은 때다. 그 뒤에 선 표시는 그 수량에 담기지 않았으므로 남긴다. */
  async markSent(
    channel: SalesChannel,
    sends: readonly { channelItemId: string; quantity: number }[],
    { readAt, sentAt }: { readAt: Date; sentAt: Date },
  ): Promise<void> {
    const table = marketStockItems;
    const rows = sends.map(({ channelItemId, quantity }) => ({
      channel,
      channelItemId,
      lastSentQuantity: quantity,
      lastSentAt: sentAt,
    }));
    for (const batch of batchesOf(rows)) {
      await this.dbService.db
        .insert(table)
        .values(batch)
        .onConflictDoUpdate({
          target: [table.channel, table.channelItemId],
          set: {
            lastSentQuantity: sql`excluded.last_sent_quantity`,
            lastSentAt: sentAt,
            resendRequestedAt: sql`case when ${lte(table.resendRequestedAt, readAt)} then null else ${table.resendRequestedAt} end`,
            ...NO_FAILURE,
            updatedAt: sql`now()`,
          },
        });
    }
  }

  /** 보낸 기록과 다시 보낼 표시는 건드리지 않는다. */
  async markFailed(
    channel: SalesChannel,
    failures: readonly { channelItemId: string; error: string; failureCount: number; nextAttemptAt: Date }[],
  ): Promise<void> {
    const table = marketStockItems;
    const rows = failures.map(({ channelItemId, error, failureCount, nextAttemptAt }) => ({
      channel,
      channelItemId,
      lastError: error,
      failureCount,
      nextAttemptAt,
    }));
    for (const batch of batchesOf(rows)) {
      await this.dbService.db
        .insert(table)
        .values(batch)
        .onConflictDoUpdate({
          target: [table.channel, table.channelItemId],
          set: {
            lastError: sql`excluded.last_error`,
            failureCount: sql`excluded.failure_count`,
            nextAttemptAt: sql`excluded.next_attempt_at`,
            updatedAt: sql`now()`,
          },
        });
    }
  }

  async clearFailures(channel: SalesChannel, channelItemIds: readonly string[]): Promise<void> {
    const table = marketStockItems;
    for (const batch of batchesOf(channelItemIds.map((channelItemId) => ({ channel, channelItemId })))) {
      await this.dbService.db
        .insert(table)
        .values(batch)
        .onConflictDoUpdate({
          target: [table.channel, table.channelItemId],
          set: { ...NO_FAILURE, updatedAt: sql`now()` },
        });
    }
  }

  /** 마지막 전송이 실패한 채 남은 상품. */
  async failures(channel: SalesChannel): Promise<{ channelItemId: string; error: string }[]> {
    const rows = await this.dbService.db
      .select({ channelItemId: marketStockItems.channelItemId, error: marketStockItems.lastError })
      .from(marketStockItems)
      .where(and(eq(marketStockItems.channel, channel), isNotNull(marketStockItems.lastError)))
      .orderBy(asc(marketStockItems.channelItemId));
    return rows.flatMap(({ channelItemId, error }) => (error === null ? [] : [{ channelItemId, error }]));
  }

  /**
   * 우리가 `before` 전에 수집해 `OrderCreated` 를 냈는데 core 가 아직 모르는 주문의 줄. 수집하지 않은 주문(입금 대기,
   * 미매핑)은 오래 남는 것이 정상이라 넣지 않는다.
   */
  async collectedButUnknownLines(
    channel: SalesChannel,
    before: Date,
  ): Promise<{ channelItemId: string; externalOrderId: string }[]> {
    const lines = marketUnsettledOrderLines;
    return this.dbService.db
      .select({ channelItemId: lines.channelItemId, externalOrderId: lines.externalOrderId })
      .from(lines)
      .innerJoin(
        wmsOrderMappings,
        and(
          eq(wmsOrderMappings.salesChannel, lines.channel),
          eq(wmsOrderMappings.channelOrderId, lines.externalOrderId),
        ),
      )
      .where(and(eq(lines.channel, channel), lt(wmsOrderMappings.createdAt, before)))
      .orderBy(asc(lines.channelItemId), asc(lines.externalOrderId));
  }

  async items(channel: SalesChannel): Promise<Map<string, MarketStockItem>> {
    const rows = await this.dbService.db.select().from(marketStockItems).where(eq(marketStockItems.channel, channel));
    return new Map(rows.map((row) => [row.channelItemId, row]));
  }

  /**
   * 매분 불리므로 값이 바뀐 행만 쓴다. `planned_at` 은 그 값을 처음 정한 때다. 수량이 바뀌면 실패 기록을 비운다 —
   * 이번 회차에 못 보내고 미뤄도 다음 회차가 옛 실패 때문에 기다리지 않는다.
   */
  async savePlan(channel: SalesChannel, plan: readonly PlannedSend[], at: Date): Promise<void> {
    const table = marketStockItems;
    const quantityChanged = sql`${table.plannedQuantity} is distinct from excluded.planned_quantity`;
    const rows = plan.map(({ channelItemId, quantity, cause }) => ({
      channel,
      channelItemId,
      plannedQuantity: quantity,
      plannedCause: cause,
      plannedAt: at,
      updatedAt: at,
    }));
    for (const batch of batchesOf(rows)) {
      await this.dbService.db
        .insert(table)
        .values(batch)
        .onConflictDoUpdate({
          target: [table.channel, table.channelItemId],
          set: {
            plannedQuantity: sql`excluded.planned_quantity`,
            plannedCause: sql`excluded.planned_cause`,
            plannedAt: at,
            failureCount: sql`case when ${quantityChanged} then 0 else ${table.failureCount} end`,
            lastError: sql`case when ${quantityChanged} then null else ${table.lastError} end`,
            nextAttemptAt: sql`case when ${quantityChanged} then null else ${table.nextAttemptAt} end`,
            updatedAt: at,
          },
          setWhere: or(quantityChanged, sql`${table.plannedCause} is distinct from excluded.planned_cause`),
        });
    }
  }
}

/** 상품 id 순으로 나눈다. 수집과 크론이 같은 행을 다른 순서로 잠그면 교착한다. */
function batchesOf<T extends { channelItemId: string }>(rows: readonly T[]): T[][] {
  const sorted = [...rows].sort((a, b) => (a.channelItemId < b.channelItemId ? -1 : 1));
  const batches: T[][] = [];
  for (let offset = 0; offset < sorted.length; offset += ROWS_PER_STATEMENT) {
    batches.push(sorted.slice(offset, offset + ROWS_PER_STATEMENT));
  }
  return batches;
}
