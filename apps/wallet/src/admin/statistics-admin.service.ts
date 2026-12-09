import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { AnyPgColumn } from 'drizzle-orm/pg-core';
import { DbService } from '@app/db';
import {
  charges,
  invoices,
  paymentFeeRates,
  paymentIntents,
  paymentMethods,
  PaymentMethodType,
  pointEvents,
  refunds,
  WalletSchema,
} from '../schema';
import { whereHasMedusaSession, whereMembershipFee } from '../payment-intents/intent-metadata';

export interface OrderRefundsResponse {
  range: { from: string; to: string };
  totalAmount: number;
  refundCount: number;
  series: Array<{ day: string; amount: number; count: number }>;
}

export interface FeeRateDto {
  id: string;
  methodType: PaymentMethodType;
  feeRateBp: number;
  effectiveFrom: string;
  memo: string | null;
  createdAt: string;
}

export interface FeeMethodSummary {
  methodType: string;
  capturedAmount: number;
  capturedCount: number;
  refundedAmount: number;
  /** 요율이 설정된 시점의 캡처 금액 — 수수료 추정의 분모 */
  coveredAmount: number;
  /** 요율 미설정 시점의 캡처 금액 — "계산 불가" 몫 */
  uncoveredAmount: number;
  /** coveredAmount 에 요율을 적용한 추정 수수료 */
  estimatedFee: number;
  /** 기간 종료일 기준 적용 요율(표시용). 미설정이면 null. */
  appliedFeeRateBp: number | null;
}

export interface FeeSummaryResponse {
  range: { from: string; to: string };
  methods: FeeMethodSummary[];
  totals: {
    capturedAmount: number;
    refundedAmount: number;
    coveredAmount: number;
    uncoveredAmount: number;
    estimatedFee: number;
  };
}

export interface MembershipRevenuePoint {
  bucket: string;
  amount: number;
  count: number;
}

export interface MembershipRevenueResponse {
  range: { from: string; to: string };
  totalAmount: number;
  invoiceCount: number;
  paymentCount: number;
  capturedAmount: number;
  refundedAmount: number;
  refundCount: number;
  series: MembershipRevenuePoint[];
}

/** 일별 결제(캡처)·환불 한 칸. 금액과 건수를 같이 준다 — 화면 표가 두 줄로 쓴다. */
export interface DailyPaymentPoint {
  bucket: string;
  capturedAmount: number;
  capturedCount: number;
  refundedAmount: number;
  refundedCount: number;
}

export interface DailyPaymentsResponse {
  range: { from: string; to: string };
  series: DailyPaymentPoint[];
}

interface FeeRateLookupRow {
  methodType: string;
  feeRateBp: number;
  effectiveFrom: Date;
}

/** KST 달력 날짜 문자열(YYYY-MM-DD)의 자정 시각 */
export function kstDayStart(day: string): Date {
  return new Date(`${day}T00:00:00+09:00`);
}

/** 해당 시각에 적용되는 요율(effective_from 이 가장 늦으면서 at 이하) — 없으면 null */
export function resolveFeeRateBp(rates: FeeRateLookupRow[], methodType: string, at: Date): number | null {
  let found: FeeRateLookupRow | null = null;
  for (const rate of rates) {
    if (rate.methodType !== methodType) continue;
    if (rate.effectiveFrom.getTime() > at.getTime()) continue;
    if (!found || rate.effectiveFrom.getTime() > found.effectiveFrom.getTime()) {
      found = rate;
    }
  }
  return found ? found.feeRateBp : null;
}

export interface DailyCapturedRow {
  methodType: string;
  day: string;
  amount: number;
  count: number;
}

/** 일×결제수단 캡처 금액에 그 날 적용 요율을 곱해 결제수단별로 합산한다. */
export function summarizeFees(
  daily: DailyCapturedRow[],
  refundedByMethod: Map<string, number>,
  rates: FeeRateLookupRow[],
  rangeTo: string,
): FeeMethodSummary[] {
  const byMethod = new Map<string, FeeMethodSummary>();
  const methodTypes = new Set<string>([...daily.map((row) => row.methodType), ...refundedByMethod.keys()]);
  for (const methodType of methodTypes) {
    byMethod.set(methodType, {
      methodType,
      capturedAmount: 0,
      capturedCount: 0,
      refundedAmount: refundedByMethod.get(methodType) ?? 0,
      coveredAmount: 0,
      uncoveredAmount: 0,
      estimatedFee: 0,
      appliedFeeRateBp: resolveFeeRateBp(rates, methodType, kstDayStart(rangeTo)),
    });
  }
  for (const row of daily) {
    const summary = byMethod.get(row.methodType);
    if (!summary) continue;
    summary.capturedAmount += row.amount;
    summary.capturedCount += row.count;
    const rateBp = resolveFeeRateBp(rates, row.methodType, kstDayStart(row.day));
    if (rateBp == null) {
      summary.uncoveredAmount += row.amount;
    } else {
      summary.coveredAmount += row.amount;
      summary.estimatedFee += Math.round((row.amount * rateBp) / 10_000);
    }
  }
  return [...byMethod.values()].sort((a, b) => b.capturedAmount - a.capturedAmount);
}

/**
 * 결제·환불이 하나도 없는 날은 DB 가 행을 주지 않는다 — 기간 전체를 0 으로 채워
 * 차트 선이 끊기거나 x축이 실제보다 촘촘해 보이지 않게 한다.
 * 날짜 순회는 UTC 로 못박는다(로컬 TZ 로 순회하면 서머타임·오프셋에 하루가 밀린다).
 */
export interface DailyPointPoint {
  bucket: string;
  earnedAmount: number;
  earnedCount: number;
}

export interface DailyPointsResponse {
  range: { from: string; to: string };
  series: DailyPointPoint[];
}

export function buildDailyPointSeries(
  earned: Array<{ day: string; amount: number; count: number }>,
  from: string,
  to: string,
): DailyPointPoint[] {
  const earnedByDay = new Map(earned.map((row) => [row.day, row]));
  const series: DailyPointPoint[] = [];
  const cursor = new Date(`${from}T00:00:00.000Z`);
  const end = new Date(`${to}T00:00:00.000Z`);
  while (cursor.getTime() <= end.getTime()) {
    const bucket = cursor.toISOString().slice(0, 10);
    const row = earnedByDay.get(bucket);
    series.push({ bucket, earnedAmount: row?.amount ?? 0, earnedCount: row?.count ?? 0 });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return series;
}

export function buildDailyPaymentSeries(
  captured: Array<{ day: string; amount: number; count: number }>,
  refunded: Array<{ day: string; amount: number; count: number }>,
  from: string,
  to: string,
): DailyPaymentPoint[] {
  const capturedByDay = new Map(captured.map((row) => [row.day, row]));
  const refundedByDay = new Map(refunded.map((row) => [row.day, row]));
  const series: DailyPaymentPoint[] = [];
  const cursor = new Date(`${from}T00:00:00.000Z`);
  const end = new Date(`${to}T00:00:00.000Z`);
  while (cursor.getTime() <= end.getTime()) {
    const bucket = cursor.toISOString().slice(0, 10);
    const cap = capturedByDay.get(bucket);
    const ref = refundedByDay.get(bucket);
    series.push({
      bucket,
      capturedAmount: cap?.amount ?? 0,
      capturedCount: cap?.count ?? 0,
      refundedAmount: ref?.amount ?? 0,
      refundedCount: ref?.count ?? 0,
    });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return series;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * KST 달력일 [from, to] 을 시각 구간으로 옮긴 조건. 컬럼을 함수로 감싸면(`(created_at AT TIME
 * ZONE …)::date`) 인덱스를 못 타 매 조회가 전수 스캔이 된다 — 귀속 정의는 그대로 두고
 * 경계만 시각으로 계산해 컬럼을 맨몸으로 비교한다. `to` 는 그날 끝까지 포함한다.
 */
function kstDayRange(column: AnyPgColumn, from: string, to: string) {
  return and(
    gte(column, sql`(${from}::date)::timestamp at time zone 'Asia/Seoul'`),
    lt(column, sql`(${to}::date + 1)::timestamp at time zone 'Asia/Seoul'`),
  );
}

function assertRange(from: string, to: string): void {
  if (!DATE_ONLY.test(from) || !DATE_ONLY.test(to)) {
    throw new BadRequestException('from/to 는 YYYY-MM-DD 형식이어야 합니다');
  }
  if (from > to) {
    throw new BadRequestException(`조회 기간이 뒤집혔습니다: ${from} > ${to}`);
  }
}

@Injectable()
export class StatisticsAdminService {
  constructor(private readonly dbService: DbService<WalletSchema>) {}

  private get db() {
    return this.dbService.db;
  }

  async listFeeRates(): Promise<{ items: FeeRateDto[] }> {
    const rows = await this.db
      .select()
      .from(paymentFeeRates)
      .orderBy(asc(paymentFeeRates.methodType), desc(paymentFeeRates.effectiveFrom));
    return {
      items: rows.map((row) => ({
        id: row.id,
        methodType: row.methodType,
        feeRateBp: row.feeRateBp,
        effectiveFrom: row.effectiveFrom.toISOString(),
        memo: row.memo ?? null,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }

  async createFeeRate(input: {
    methodType: PaymentMethodType;
    feeRateBp: number;
    effectiveFrom: string;
    memo?: string;
  }): Promise<{ id: string }> {
    if (!DATE_ONLY.test(input.effectiveFrom)) {
      throw new BadRequestException('effectiveFrom 은 YYYY-MM-DD 형식이어야 합니다');
    }
    const effectiveFrom = kstDayStart(input.effectiveFrom);
    const [existing] = await this.db
      .select({ id: paymentFeeRates.id })
      .from(paymentFeeRates)
      .where(and(eq(paymentFeeRates.methodType, input.methodType), eq(paymentFeeRates.effectiveFrom, effectiveFrom)))
      .limit(1);
    if (existing) {
      throw new ConflictException(
        `같은 결제수단·적용일의 요율이 이미 있습니다: ${input.methodType} ${input.effectiveFrom}`,
      );
    }
    const [inserted] = await this.db
      .insert(paymentFeeRates)
      .values({
        methodType: input.methodType,
        feeRateBp: input.feeRateBp,
        effectiveFrom,
        memo: input.memo ?? null,
      })
      .returning({ id: paymentFeeRates.id });
    return { id: inserted.id };
  }

  async deleteFeeRate(id: string): Promise<{ deleted: true }> {
    const rows = await this.db
      .delete(paymentFeeRates)
      .where(eq(paymentFeeRates.id, id))
      .returning({ id: paymentFeeRates.id });
    if (rows.length === 0) {
      throw new NotFoundException(`요율을 찾을 수 없습니다: ${id}`);
    }
    return { deleted: true };
  }

  /**
   * 기간(KST 달력일) 내 결제수단별 캡처 금액 × 시점 요율 = 추정 수수료.
   * 실 수수료 원천이 없으므로 어디까지나 근사치다 — 요율 미설정 구간은 "계산 불가"로 분리한다.
   */
  async getFeeSummary(from: string, to: string): Promise<FeeSummaryResponse> {
    assertRange(from, to);

    const chargeDay = sql<string>`((${charges.createdAt} AT TIME ZONE 'Asia/Seoul')::date)::text`;
    const [capturedRows, refunded, rateRows] = await Promise.all([
      this.db
        .select({
          methodType: paymentMethods.type,
          day: chargeDay,
          amount: sql<string>`SUM(${charges.amount})`,
          count: sql<string>`COUNT(*)`,
        })
        .from(charges)
        .innerJoin(paymentMethods, eq(paymentMethods.id, charges.paymentMethodId))
        .where(
          and(
            eq(charges.operation, 'CAPTURE'),
            inArray(charges.status, ['SUCCEEDED', 'REFUNDED']),
            kstDayRange(charges.createdAt, from, to),
          ),
        )
        .groupBy(paymentMethods.type, sql`(${charges.createdAt} AT TIME ZONE 'Asia/Seoul')::date`),
      this.refundedByMethod(from, to),
      this.db
        .select({
          methodType: paymentFeeRates.methodType,
          feeRateBp: paymentFeeRates.feeRateBp,
          effectiveFrom: paymentFeeRates.effectiveFrom,
        })
        .from(paymentFeeRates),
    ]);

    const daily: DailyCapturedRow[] = capturedRows.map((row) => ({
      methodType: row.methodType,
      day: row.day,
      amount: Number(row.amount),
      count: Number(row.count),
    }));

    const methods = summarizeFees(daily, refunded, rateRows, to);
    const totals = methods.reduce(
      (acc, method) => ({
        capturedAmount: acc.capturedAmount + method.capturedAmount,
        refundedAmount: acc.refundedAmount + method.refundedAmount,
        coveredAmount: acc.coveredAmount + method.coveredAmount,
        uncoveredAmount: acc.uncoveredAmount + method.uncoveredAmount,
        estimatedFee: acc.estimatedFee + method.estimatedFee,
      }),
      { capturedAmount: 0, refundedAmount: 0, coveredAmount: 0, uncoveredAmount: 0, estimatedFee: 0 },
    );

    return { range: { from, to }, methods, totals };
  }

  private async refundedByMethod(from: string, to: string): Promise<Map<string, number>> {
    const rows = await this.db
      .select({
        methodType: paymentMethods.type,
        amount: sql<string>`SUM(${refunds.amount})`,
      })
      .from(refunds)
      .innerJoin(charges, eq(charges.id, refunds.chargeId))
      .innerJoin(paymentMethods, eq(paymentMethods.id, charges.paymentMethodId))
      .where(and(eq(refunds.status, 'SUCCEEDED'), kstDayRange(refunds.createdAt, from, to)))
      .groupBy(paymentMethods.type);
    return new Map(rows.map((row) => [row.methodType, Number(row.amount)]));
  }

  /**
   * 일별 결제(캡처)·환불 시계열. 매출 차트의 "결제" 축이다 —
   * analytics 의 주문 집계는 주문 시점 기준이라 "실제로 돈이 들어온 날"을 답하지 못한다.
   * 귀속은 KST 달력일이며 수수료 요약과 같은 정의(SUCCEEDED CAPTURE / SUCCEEDED refund)를 쓴다.
   */
  async getDailyPayments(from: string, to: string): Promise<DailyPaymentsResponse> {
    assertRange(from, to);

    const chargeDay = sql<string>`((${charges.createdAt} AT TIME ZONE 'Asia/Seoul')::date)::text`;
    const refundDay = sql<string>`((${refunds.createdAt} AT TIME ZONE 'Asia/Seoul')::date)::text`;
    const [capturedRows, refundedRows] = await Promise.all([
      this.db
        .select({ day: chargeDay, amount: sql<string>`SUM(${charges.amount})`, count: sql<string>`COUNT(*)` })
        .from(charges)
        .where(
          and(
            eq(charges.operation, 'CAPTURE'),
            inArray(charges.status, ['SUCCEEDED', 'REFUNDED']),
            kstDayRange(charges.createdAt, from, to),
          ),
        )
        .groupBy(sql`1`),
      this.db
        .select({ day: refundDay, amount: sql<string>`SUM(${refunds.amount})`, count: sql<string>`COUNT(*)` })
        .from(refunds)
        .where(and(eq(refunds.status, 'SUCCEEDED'), kstDayRange(refunds.createdAt, from, to)))
        .groupBy(sql`1`),
    ]);

    const toRows = (rows: Array<{ day: string; amount: string; count: string }>) =>
      rows.map((row) => ({ day: row.day, amount: Number(row.amount), count: Number(row.count) }));

    return {
      range: { from, to },
      series: buildDailyPaymentSeries(toRows(capturedRows), toRows(refundedRows), from, to),
    };
  }

  /**
   * 일별 «상품 주문» 환불. Medusa 결제 provider 가 만든 결제(intent 메타데이터에 `medusaSessionId`)만 센다 —
   * 멤버십 요금·정기결제 환불은 상품 매출이 아니라서 빠진다. 관리자 성장 화면이 목표 달성액(analytics 순매출)에서
   * 이 금액을 빼는 데 쓴다: wallet 환불은 analytics 순매출에 들어오지 않기 때문이다.
   */
  async getOrderRefunds(from: string, to: string): Promise<OrderRefundsResponse> {
    assertRange(from, to);
    const refundDay = sql<string>`((${refunds.createdAt} AT TIME ZONE 'Asia/Seoul')::date)::text`;
    const rows = await this.db
      .select({ day: refundDay, amount: sql<string>`SUM(${refunds.amount})`, count: sql<string>`COUNT(*)` })
      .from(refunds)
      .innerJoin(paymentIntents, eq(paymentIntents.id, refunds.intentId))
      .where(
        and(
          eq(refunds.status, 'SUCCEEDED'),
          eq(paymentIntents.purpose, 'PURCHASE'),
          whereHasMedusaSession(),
          kstDayRange(refunds.createdAt, from, to),
        ),
      )
      .groupBy(sql`1`)
      .orderBy(sql`1`);
    const series = rows.map((row) => ({ day: row.day, amount: Number(row.amount), count: Number(row.count) }));
    return {
      range: { from, to },
      totalAmount: series.reduce((sum, point) => sum + point.amount, 0),
      refundCount: series.reduce((sum, point) => sum + point.count, 0),
      series,
    };
  }

  async getDailyPoints(from: string, to: string): Promise<DailyPointsResponse> {
    assertRange(from, to);

    const day = sql<string>`((${pointEvents.createdAt} AT TIME ZONE 'Asia/Seoul')::date)::text`;
    const rows = await this.db
      .select({ day, amount: sql<string>`SUM(${pointEvents.amount})`, count: sql<string>`COUNT(*)` })
      .from(pointEvents)
      .where(and(eq(pointEvents.eventType, 'EARN'), kstDayRange(pointEvents.createdAt, from, to)))
      .groupBy(sql`1`);

    const earned = rows.map((row) => ({ day: row.day, amount: Number(row.amount), count: Number(row.count) }));
    return { range: { from, to }, series: buildDailyPointSeries(earned, from, to) };
  }

  /** 가입·등급 변경·정기결제 수금에서 성공 환불을 차감한다. 청구서는 결제와 중복 합산하지 않는다. */
  async getMembershipRevenue(from: string, to: string): Promise<MembershipRevenueResponse> {
    assertRange(from, to);

    const membership = sql`(${whereMembershipFee()} OR EXISTS (
      SELECT 1 FROM ${invoices} WHERE ${invoices.id} = ${paymentIntents.invoiceId}
      AND ${invoices.subscriberType} = 'MEMBERSHIP'
    ))`;
    const captured = await this.db
      .select({
        bucket: sql<string>`((${charges.createdAt} AT TIME ZONE 'Asia/Seoul')::date)::text`,
        amount: charges.amount,
        invoiceId: paymentIntents.invoiceId,
      })
      .from(charges)
      .innerJoin(paymentIntents, eq(paymentIntents.id, charges.intentId))
      .where(
        and(
          membership,
          eq(charges.operation, 'CAPTURE'),
          inArray(charges.status, ['SUCCEEDED', 'REFUNDED']),
          kstDayRange(charges.createdAt, from, to),
        ),
      );
    const refunded = await this.db
      .select({
        bucket: sql<string>`((${refunds.createdAt} AT TIME ZONE 'Asia/Seoul')::date)::text`,
        amount: refunds.amount,
      })
      .from(refunds)
      .innerJoin(paymentIntents, eq(paymentIntents.id, refunds.intentId))
      .where(and(membership, eq(refunds.status, 'SUCCEEDED'), kstDayRange(refunds.createdAt, from, to)));

    const buckets = new Map<string, MembershipRevenuePoint>();
    for (const row of captured) {
      const point = buckets.get(row.bucket) ?? { bucket: row.bucket, amount: 0, count: 0 };
      point.amount += row.amount;
      point.count += 1;
      buckets.set(row.bucket, point);
    }
    for (const row of refunded) {
      const point = buckets.get(row.bucket) ?? { bucket: row.bucket, amount: 0, count: 0 };
      point.amount -= row.amount;
      buckets.set(row.bucket, point);
    }

    const series = [...buckets.values()].sort((a, b) => a.bucket.localeCompare(b.bucket));
    return {
      range: { from, to },
      totalAmount: series.reduce((sum, point) => sum + point.amount, 0),
      invoiceCount: new Set(captured.flatMap((row) => (row.invoiceId ? [row.invoiceId] : []))).size,
      paymentCount: captured.length,
      capturedAmount: captured.reduce((sum, row) => sum + row.amount, 0),
      refundedAmount: refunded.reduce((sum, row) => sum + row.amount, 0),
      refundCount: refunded.length,
      series,
    };
  }
}
