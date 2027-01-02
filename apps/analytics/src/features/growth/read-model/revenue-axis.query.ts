import { Injectable } from '@nestjs/common';
import { InjectTypedDb } from '@app/db/decorators';
import { DbService } from '@app/db';
import { and, asc, eq, gte, lte, min, sql } from 'drizzle-orm';
import { aggChannelDaily, analyticsSchema } from '../../../schema';
import type { GrowthGranularity } from '../api/growth-query.dto';
import { seoulDayStart } from '../../../shared/date.util';
import { kstWallClock } from '../../../shared/sql-time';
import { addDays, bucketLabel, bucketLabels, bucketStart, previousRange } from '../domain/period';
import { OWN_MALL_CHANNEL } from './customer-flow.query';

export interface RevenueTotals {
  orders: number;
  grossRevenue: number;
  cancelledAmount: number;
  refundedAmount: number;
  /** 총매출 − 취소 − 환불. 매출 탭의 순매출과 같은 정의다. */
  netRevenue: number;
}

export interface RevenueBucket extends RevenueTotals {
  bucket: string;
}

export interface ChannelShare {
  salesChannel: string;
  current: RevenueTotals;
  previous: RevenueTotals;
}

export interface RevenueAxisResult {
  range: { from: string; to: string };
  previousRange: { from: string; to: string };
  granularity: GrowthGranularity;
  ownMall: { series: RevenueBucket[]; current: RevenueTotals; previous: RevenueTotals };
  channels: ChannelShare[];
}

export interface DailyRevenue {
  date: string;
  allChannels: number;
  ownMall: number;
  ownMallOrders: number;
}

const ZERO: RevenueTotals = { orders: 0, grossRevenue: 0, cancelledAmount: 0, refundedAmount: 0, netRevenue: 0 };

function totals(row: { orders: unknown; gross: unknown; cancelled: unknown; refunded: unknown } | undefined): RevenueTotals {
  const orders = Number(row?.orders ?? 0);
  const grossRevenue = Number(row?.gross ?? 0);
  const cancelledAmount = Number(row?.cancelled ?? 0);
  const refundedAmount = Number(row?.refunded ?? 0);
  return { orders, grossRevenue, cancelledAmount, refundedAmount, netRevenue: grossRevenue - cancelledAmount - refundedAmount };
}

const SUMS = {
  orders: sql<string>`COALESCE(SUM(${aggChannelDaily.ordersCount}), 0)`,
  gross: sql<string>`COALESCE(SUM(${aggChannelDaily.grossRevenue}), 0)`,
  cancelled: sql<string>`COALESCE(SUM(${aggChannelDaily.cancelledAmount}), 0)`,
  refunded: sql<string>`COALESCE(SUM(${aggChannelDaily.refundedAmount}), 0)`,
};

/** 매출 축. `agg_channel_daily` 만 읽는다 — 매출 탭과 같은 원천이라 두 화면의 순매출이 같은 숫자를 말한다. */
@Injectable()
export class RevenueAxisQuery {
  constructor(@InjectTypedDb<typeof analyticsSchema>() private readonly dbService: DbService<typeof analyticsSchema>) {}

  private get db() {
    return this.dbService.db;
  }

  async getAxis(from: string, to: string, granularity: GrowthGranularity): Promise<RevenueAxisResult> {
    const prev = previousRange(from, to);
    const start = bucketStart(sql`${aggChannelDaily.aggDate}`, granularity);
    const label = bucketLabel(start, granularity);

    const [seriesRows, channelRows] = await Promise.all([
      this.db
        .select({ bucket: sql<string>`${label}`, ...SUMS })
        .from(aggChannelDaily)
        .where(
          and(
            eq(aggChannelDaily.salesChannel, OWN_MALL_CHANNEL),
            gte(aggChannelDaily.aggDate, from),
            lte(aggChannelDaily.aggDate, to),
          ),
        )
        .groupBy(sql`1`)
        .orderBy(sql`1`),
      this.db
        .select({
          salesChannel: aggChannelDaily.salesChannel,
          isCurrent: sql<boolean>`${aggChannelDaily.aggDate} >= ${from}::date`,
          ...SUMS,
        })
        .from(aggChannelDaily)
        .where(and(gte(aggChannelDaily.aggDate, prev.from), lte(aggChannelDaily.aggDate, to)))
        .groupBy(sql`1`, sql`2`),
    ]);

    const byBucket = new Map(seriesRows.map((row) => [row.bucket, totals(row)]));
    const series = bucketLabels(from, to, granularity).map((bucket) => ({ bucket, ...(byBucket.get(bucket) ?? ZERO) }));

    const channelMap = new Map<string, ChannelShare>();
    for (const row of channelRows) {
      const entry = channelMap.get(row.salesChannel) ?? { salesChannel: row.salesChannel, current: ZERO, previous: ZERO };
      if (row.isCurrent) entry.current = totals(row);
      else entry.previous = totals(row);
      channelMap.set(row.salesChannel, entry);
    }
    const channels = [...channelMap.values()].sort((a, b) => b.current.netRevenue - a.current.netRevenue);
    const own = channelMap.get(OWN_MALL_CHANNEL);

    return {
      range: { from, to },
      previousRange: prev,
      granularity,
      ownMall: { series, current: own?.current ?? ZERO, previous: own?.previous ?? ZERO },
      channels,
    };
  }

  /** 일별 순매출(전 채널·자사몰). 비어 있는 날도 0 으로 채운다 — 목표 페이싱·달성 확률의 원천. */
  async getDaily(from: string, to: string): Promise<DailyRevenue[]> {
    const rows = await this.db
      .select({
        date: sql<string>`to_char(${aggChannelDaily.aggDate}, 'YYYY-MM-DD')`,
        isOwn: sql<boolean>`${aggChannelDaily.salesChannel} = ${OWN_MALL_CHANNEL}`,
        ...SUMS,
      })
      .from(aggChannelDaily)
      .where(and(gte(aggChannelDaily.aggDate, from), lte(aggChannelDaily.aggDate, to)))
      .groupBy(sql`1`, sql`2`)
      .orderBy(asc(sql`1`));
    const byDate = new Map<string, DailyRevenue>();
    for (const row of rows) {
      const entry = byDate.get(row.date) ?? { date: row.date, allChannels: 0, ownMall: 0, ownMallOrders: 0 };
      const t = totals(row);
      entry.allChannels += t.netRevenue;
      if (row.isOwn) {
        entry.ownMall += t.netRevenue;
        entry.ownMallOrders += t.orders;
      }
      byDate.set(row.date, entry);
    }
    return bucketLabels(from, to, 'day').map(
      (date) => byDate.get(date) ?? { date, allChannels: 0, ownMall: 0, ownMallOrders: 0 },
    );
  }

  /**
   * 결제 환불 중 순매출에서 이미 빠진 몫(환불일 KST 기준 일별). 화면은 결제 환불에서 이만큼을 덜 뺀다.
   *
   * 결제 환불은 결제(intent)로 자사몰 주문에 잇는다. 그 주문의 취소·환불은 주문 이벤트로도 들어와
   * `agg_channel_daily` 에서 이미 빠진다. 전량 취소된 주문의 결제 환불은 전부 뺀 것으로 본다 — 상품 금액은
   * 취소로 다 빠졌고, 그보다 많이 돌려준 몫은 순매출에 없는 배송비다. 그 밖의 주문은 환불 이벤트로 뺀
   * 금액까지만, 환불 순서대로 채운다(부분 취소의 취소액은 세지 않아 덜 반영되는 쪽으로 틀린다).
   * 취소 뒤에 온 환불 이벤트는 집계가 건너뛰므로(`hasCancellationEnvelope`) 세지 않는다.
   * 날짜는 analytics 가 받은 환불 시각 기준이라 wallet 생성 시각과 자정을 사이에 두면 하루 어긋날 수 있다.
   */
  async getReflectedOrderRefunds(from: string, to: string): Promise<Array<{ day: string; amount: number }>> {
    const result = await this.db.execute(sql`
      with refunds as (
        select w.refund_id, w.amount, w.occurred_at, o.external_order_id as order_key, o.order_id
        from fact_wallet_refunds w
        join fact_customer_orders o on o.wallet_intent_id = w.intent_id and o.sales_channel = ${OWN_MALL_CHANNEL}
        where w.occurred_at < ${seoulDayStart(addDays(to, 1)).toISOString()}::timestamp
      ),
      targets as (select distinct order_key, order_id from refunds),
      refs as (select order_key, order_key as ref from targets union select order_key, order_id from targets),
      collected as (
        select distinct r.order_key
        from fact_order_items i join refs r on r.ref = i.order_key
        where i.sales_channel = ${OWN_MALL_CHANNEL}
      ),
      events as (
        select r.order_key, e.message_type, e.created_at, e.payload
        from fact_order_events e join refs r on r.ref = e.order_id
        where e.message_type in ('OrderCancelled', 'OrderRefundCreated')
      ),
      cancels as (
        select order_key, min(created_at) as first_at,
          bool_or(coalesce(jsonb_array_length(case when jsonb_typeof(payload -> 'stockRestorationResults') = 'array'
            then payload -> 'stockRestorationResults' end), 0) = 0) as full_cancel
        from events where message_type = 'OrderCancelled' group by 1
      ),
      refunded as (
        select e.order_key, sum((e.payload ->> 'amount')::bigint) as amount
        from events e left join cancels c on c.order_key = e.order_key
        where e.message_type = 'OrderRefundCreated' and (c.first_at is null or e.created_at < c.first_at)
        group by 1
      ),
      reflected as (
        select k.order_key, coalesce(c.full_cancel, false) as cancelled, coalesce(r.amount, 0) as amount
        from collected k
        left join cancels c on c.order_key = k.order_key
        left join refunded r on r.order_key = k.order_key
      ),
      allocated as (
        select rf.occurred_at,
          case when x.cancelled then rf.amount
            else least(rf.amount, greatest(x.amount - coalesce(sum(rf.amount) over (
              partition by rf.order_key order by rf.occurred_at, rf.refund_id
              rows between unbounded preceding and 1 preceding), 0), 0))
          end as amount
        from refunds rf join reflected x on x.order_key = rf.order_key
      )
      select to_char((${kstWallClock(sql`occurred_at`)})::date, 'YYYY-MM-DD') as day, sum(amount) as amount
      from allocated
      where occurred_at >= ${seoulDayStart(from).toISOString()}::timestamp
      group by 1
      having sum(amount) > 0
      order by 1`);
    return [...result].map((row) => ({ day: String(row.day), amount: Number(row.amount ?? 0) }));
  }

  /** 최근 1년 사이 집계에 실제로 들어온 판매채널. 외부 채널이 없으면 «전 채널» 목표는 자사몰과 같은 숫자다. */
  async getChannelsSince(from: string): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ salesChannel: aggChannelDaily.salesChannel })
      .from(aggChannelDaily)
      .where(gte(aggChannelDaily.aggDate, from));
    return rows.map((r) => r.salesChannel).sort();
  }

  /** 집계가 시작된 첫날(전 채널). 연초 이후면 그 이전 실적은 이 표에 없다. */
  async getCoverageStart(): Promise<string | null> {
    const [row] = await this.db.select({ first: min(aggChannelDaily.aggDate) }).from(aggChannelDaily);
    return row?.first ? String(row.first) : null;
  }
}
