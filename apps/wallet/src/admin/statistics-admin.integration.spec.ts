import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { eq, inArray } from 'drizzle-orm';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { DbService } from '@app/db';
import {
  billingMethods,
  charges,
  invoices,
  paymentFeeRates,
  paymentIntents,
  paymentMethods,
  refunds,
  walletSchema,
  WalletSchema,
} from '../schema';
import { StatisticsAdminService } from './statistics-admin.service';

/**
 * 수수료·멤버십 수입 집계를 실 Postgres 로 검증한다 — 검증 대상이 KST 날짜 변환과
 * 조인·그룹핑 SQL 자체다. 기간을 미래(2031-03)로 격리해 기존 데이터와 겹치지 않게 하고
 * 끝나면 시드를 지운다.
 *
 * 실행: npm run test:wallet:integration:local -- statistics-admin
 */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

if (process.env.REQUIRE_WALLET_DB === '1' && !DATABASE_URL) {
  throw new Error('REQUIRE_WALLET_DB=1 인데 DATABASE_URL 이 없습니다');
}

describeIfDb('StatisticsAdminService (실 Postgres)', () => {
  jest.setTimeout(120_000);

  const FROM = '2031-03-01';
  const TO = '2031-03-31';

  let sql: postgres.Sql;
  let db: ReturnType<typeof drizzle<WalletSchema>>;
  let service: StatisticsAdminService;

  const methodCardId = randomUUID();
  const methodTossId = randomUUID();
  const intentIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const chargeIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const refundIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  // 상품 주문 환불 판별용: 정기결제(SUBSCRIPTION), 표식 없는 PURCHASE, Medusa 표식 PURCHASE
  const extraIntentIds = [randomUUID(), randomUUID(), randomUUID()];
  const billingMethodId = randomUUID();
  const invoiceIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const createdFeeRateIds: string[] = [];

  beforeAll(async () => {
    sql = postgres(DATABASE_URL as string, { max: 1 });
    db = drizzle(sql, { schema: walletSchema });
    service = new StatisticsAdminService({ db } as unknown as DbService<WalletSchema>);

    await db.insert(paymentMethods).values([
      { id: methodCardId, userId: 'itest-user', type: 'CARD' },
      { id: methodTossId, userId: 'itest-user', type: 'TOSS' },
    ]);

    const expiresAt = new Date('2031-04-01T00:00:00+09:00');
    await db.insert(paymentIntents).values(
      intentIds.map((id) => ({
        id,
        payableAmount: 100_000,
        currency: 'KRW',
        status: 'SUCCEEDED' as const,
        clientSecret: `itest-${id.slice(0, 20)}`,
        expiresAt,
        // intent 0 은 Medusa 결제(상품 주문)다.
        metadata: id === intentIds[0] ? { medusaSessionId: 'itest-session' } : {},
      })),
    );
    await db.insert(paymentIntents).values([
      {
        id: extraIntentIds[0],
        payableAmount: 9_900,
        currency: 'KRW',
        status: 'SUCCEEDED' as const,
        purpose: 'SUBSCRIPTION' as const,
        clientSecret: `itest-${extraIntentIds[0].slice(0, 20)}`,
        expiresAt,
        metadata: { medusaSessionId: 'itest-sub' },
      },
      {
        id: extraIntentIds[1],
        payableAmount: 9_900,
        currency: 'KRW',
        status: 'SUCCEEDED' as const,
        clientSecret: `itest-${extraIntentIds[1].slice(0, 20)}`,
        expiresAt,
      },
      {
        id: extraIntentIds[2],
        payableAmount: 50_000,
        currency: 'KRW',
        status: 'SUCCEEDED' as const,
        clientSecret: `itest-${extraIntentIds[2].slice(0, 20)}`,
        expiresAt,
        metadata: { medusaSessionId: 'itest-session-2' },
      },
    ]);

    await db.insert(charges).values([
      // CARD: 3/10 KST 캡처 100,000 (요율 290bp 구간)
      {
        id: chargeIds[0],
        intentId: intentIds[0],
        paymentMethodId: methodCardId,
        amount: 100_000,
        currency: 'KRW',
        operation: 'CAPTURE',
        status: 'SUCCEEDED',
        providerIdempotencyKey: `itest-${chargeIds[0]}`,
        createdAt: new Date('2031-03-10T23:30:00+09:00'),
      },
      // CARD: 3/11 KST 00:10 (UTC 로는 3/10) 캡처 200,000 — KST 경계 검증, 요율 250bp 구간
      {
        id: chargeIds[1],
        intentId: intentIds[1],
        paymentMethodId: methodCardId,
        amount: 200_000,
        currency: 'KRW',
        operation: 'CAPTURE',
        status: 'SUCCEEDED',
        providerIdempotencyKey: `itest-${chargeIds[1]}`,
        createdAt: new Date('2031-03-11T00:10:00+09:00'),
      },
      // TOSS: 요율 미설정 — uncovered 로 나와야 한다
      {
        id: chargeIds[2],
        intentId: intentIds[2],
        paymentMethodId: methodTossId,
        amount: 50_000,
        currency: 'KRW',
        operation: 'CAPTURE',
        status: 'SUCCEEDED',
        providerIdempotencyKey: `itest-${chargeIds[2]}`,
        createdAt: new Date('2031-03-15T12:00:00+09:00'),
      },
      // 제외 대상: AUTHORIZE, 실패 캡처, 기간 밖 캡처
      {
        id: chargeIds[3],
        intentId: intentIds[3],
        paymentMethodId: methodCardId,
        amount: 70_000,
        currency: 'KRW',
        operation: 'AUTHORIZE',
        status: 'SUCCEEDED',
        providerIdempotencyKey: `itest-${chargeIds[3]}`,
        createdAt: new Date('2031-03-12T12:00:00+09:00'),
      },
      {
        id: chargeIds[4],
        intentId: intentIds[3],
        paymentMethodId: methodCardId,
        amount: 80_000,
        currency: 'KRW',
        operation: 'CAPTURE',
        status: 'FAILED',
        providerIdempotencyKey: `itest-${chargeIds[4]}`,
        createdAt: new Date('2031-03-12T13:00:00+09:00'),
      },
      {
        id: chargeIds[5],
        intentId: intentIds[3],
        paymentMethodId: methodCardId,
        amount: 90_000,
        currency: 'KRW',
        operation: 'CAPTURE',
        status: 'SUCCEEDED',
        providerIdempotencyKey: `itest-${chargeIds[5]}`,
        createdAt: new Date('2031-04-02T12:00:00+09:00'),
      },
    ]);

    await db.insert(refunds).values([
      {
        id: refundIds[0],
        chargeId: chargeIds[0],
        intentId: intentIds[0],
        amount: 30_000,
        currency: 'KRW',
        status: 'SUCCEEDED',
        createdAt: new Date('2031-03-20T12:00:00+09:00'),
      },
      // FAILED 환불은 집계 제외
      {
        id: refundIds[1],
        chargeId: chargeIds[1],
        intentId: intentIds[1],
        amount: 10_000,
        currency: 'KRW',
        status: 'FAILED',
        createdAt: new Date('2031-03-21T12:00:00+09:00'),
      },
      // 아래는 상품 주문 환불 판별용 — 3월 수수료 스펙과 겹치지 않게 4월에 둔다.
      // 정기결제 환불 — 제외
      {
        id: refundIds[2],
        chargeId: chargeIds[0],
        intentId: extraIntentIds[0],
        amount: 9_900,
        currency: 'KRW',
        status: 'SUCCEEDED',
        createdAt: new Date('2031-04-22T12:00:00+09:00'),
      },
      // Medusa 표식 없는 PURCHASE 환불 — 제외
      {
        id: refundIds[3],
        chargeId: chargeIds[0],
        intentId: extraIntentIds[1],
        amount: 7_000,
        currency: 'KRW',
        status: 'SUCCEEDED',
        createdAt: new Date('2031-04-22T12:00:00+09:00'),
      },
      // Medusa 상품 환불 — KST 4/1 00:10(UTC 로는 3/31)·4/30 23:50 은 4월, 5/1 00:10 은 기간 밖
      {
        id: refundIds[4],
        chargeId: chargeIds[0],
        intentId: extraIntentIds[2],
        amount: 3_000,
        currency: 'KRW',
        status: 'SUCCEEDED',
        createdAt: new Date('2031-04-01T00:10:00+09:00'),
      },
      {
        id: refundIds[5],
        chargeId: chargeIds[0],
        intentId: extraIntentIds[2],
        amount: 5_000,
        currency: 'KRW',
        status: 'SUCCEEDED',
        createdAt: new Date('2031-04-30T23:50:00+09:00'),
      },
      {
        id: refundIds[6],
        chargeId: chargeIds[0],
        intentId: extraIntentIds[2],
        amount: 4_000,
        currency: 'KRW',
        status: 'SUCCEEDED',
        createdAt: new Date('2031-05-01T00:10:00+09:00'),
      },
    ]);

    // CARD 요율은 3/11 에 290bp → 250bp 로 바뀐다. TOSS 는 일부러 비워 둔다
    for (const rate of [
      { feeRateBp: 290, effectiveFrom: '2031-03-01' },
      { feeRateBp: 250, effectiveFrom: '2031-03-11' },
    ]) {
      const { id } = await service.createFeeRate({ methodType: 'CARD', ...rate });
      createdFeeRateIds.push(id);
    }

    await db.insert(billingMethods).values([{ id: billingMethodId, userId: 'itest-user', providerType: 'CMS' }]);

    const invoiceBase = {
      billingMethodId,
      currency: 'KRW',
      periodStart: '2031-03-01',
      periodEnd: '2031-03-31',
      dueDate: '2031-03-05',
    };
    await db.insert(invoices).values([
      {
        ...invoiceBase,
        id: invoiceIds[0],
        subscriberType: 'MEMBERSHIP',
        subscriberRef: 'itest-m1',
        amountDue: 9_900,
        status: 'PAID',
        finalizedAt: new Date('2031-03-05T10:00:00+09:00'),
        idempotencyKey: `itest-${invoiceIds[0]}`,
      },
      {
        ...invoiceBase,
        id: invoiceIds[1],
        subscriberType: 'MEMBERSHIP',
        subscriberRef: 'itest-m2',
        amountDue: 9_900,
        status: 'PAID',
        finalizedAt: new Date('2031-03-05T11:00:00+09:00'),
        idempotencyKey: `itest-${invoiceIds[1]}`,
      },
      // 기간 밖 PAID — 제외
      {
        ...invoiceBase,
        id: invoiceIds[2],
        subscriberType: 'MEMBERSHIP',
        subscriberRef: 'itest-m3',
        amountDue: 9_900,
        status: 'PAID',
        finalizedAt: new Date('2031-04-01T10:00:00+09:00'),
        idempotencyKey: `itest-${invoiceIds[2]}`,
      },
      // 다른 subscriberType — 제외
      {
        ...invoiceBase,
        id: invoiceIds[3],
        subscriberType: 'OTHER',
        subscriberRef: 'itest-o1',
        amountDue: 5_000,
        status: 'PAID',
        finalizedAt: new Date('2031-03-06T10:00:00+09:00'),
        idempotencyKey: `itest-${invoiceIds[3]}`,
      },
    ]);
  });

  afterAll(async () => {
    if (db) {
      if (createdFeeRateIds.length > 0) {
        await db.delete(paymentFeeRates).where(inArray(paymentFeeRates.id, createdFeeRateIds));
      }
      await db.delete(refunds).where(inArray(refunds.id, refundIds));
      await db.delete(charges).where(inArray(charges.id, chargeIds));
      await db.delete(paymentIntents).where(inArray(paymentIntents.id, [...intentIds, ...extraIntentIds]));
      await db.delete(paymentMethods).where(inArray(paymentMethods.id, [methodCardId, methodTossId]));
      await db.delete(invoices).where(inArray(invoices.id, invoiceIds));
      await db.delete(billingMethods).where(inArray(billingMethods.id, [billingMethodId]));
    }
    await sql?.end();
  });

  it('요율 CRUD — 등록·중복 거절·목록·삭제', async () => {
    const rate = { methodType: 'NICEPAY' as const, feeRateBp: 290, effectiveFrom: '2031-03-01' };
    const first = await service.createFeeRate(rate);
    createdFeeRateIds.push(first.id);
    const second = await service.createFeeRate({
      ...rate,
      feeRateBp: 250,
      effectiveFrom: '2031-03-11',
      memo: '인하 협상',
    });
    createdFeeRateIds.push(second.id);

    await expect(service.createFeeRate({ ...rate, feeRateBp: 300 })).rejects.toBeInstanceOf(ConflictException);

    const listed = async () => (await service.listFeeRates()).items.filter((item) => item.methodType === 'NICEPAY');
    // 같은 결제수단 안에서 적용일 내림차순
    expect((await listed()).map((item) => [item.id, item.feeRateBp, item.memo])).toEqual([
      [second.id, 250, '인하 협상'],
      [first.id, 290, null],
    ]);

    await service.deleteFeeRate(first.id);
    expect((await listed()).map((item) => item.id)).toEqual([second.id]);
    await expect(service.deleteFeeRate(first.id)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('수수료 요약 — KST 경계·시점 요율·미설정 분리·환불 (손계산 대조)', async () => {
    const result = await service.getFeeSummary(FROM, TO);

    const card = result.methods.find((row) => row.methodType === 'CARD');
    expect(card).toBeDefined();
    // 100,000(3/10) + 200,000(3/11 KST — UTC 로는 3/10 이라 경계 검증) = 300,000
    expect(card?.capturedAmount).toBe(300_000);
    expect(card?.capturedCount).toBe(2);
    // 100,000×2.9% + 200,000×2.5% = 2,900 + 5,000
    expect(card?.estimatedFee).toBe(7_900);
    expect(card?.coveredAmount).toBe(300_000);
    expect(card?.uncoveredAmount).toBe(0);
    expect(card?.refundedAmount).toBe(30_000);
    expect(card?.appliedFeeRateBp).toBe(250);

    const toss = result.methods.find((row) => row.methodType === 'TOSS');
    expect(toss?.capturedAmount).toBe(50_000);
    expect(toss?.coveredAmount).toBe(0);
    expect(toss?.uncoveredAmount).toBe(50_000);
    expect(toss?.estimatedFee).toBe(0);
    expect(toss?.appliedFeeRateBp).toBeNull();

    expect(result.totals.capturedAmount).toBe(350_000);
    expect(result.totals.estimatedFee).toBe(7_900);
    expect(result.totals.uncoveredAmount).toBe(50_000);
    expect(result.totals.refundedAmount).toBe(30_000);
  });

  it('환불 완료 후에도 원 결제는 남기고 환불을 별도로 표시한다', async () => {
    await db.update(charges).set({ status: 'REFUNDED' }).where(eq(charges.id, chargeIds[0]));
    try {
      const fees = await service.getFeeSummary(FROM, TO);
      expect(fees.totals.capturedAmount).toBe(350000);
      expect(fees.totals.refundedAmount).toBe(30000);
      const daily = await service.getDailyPayments(FROM, TO);
      expect(daily.series.find((row) => row.bucket === '2031-03-10')?.capturedAmount).toBe(100000);
    } finally {
      await db.update(charges).set({ status: 'SUCCEEDED' }).where(eq(charges.id, chargeIds[0]));
    }
  });

  it('멤버십 수입 — 청구서 중복 없이 가입·정기 수금과 성공 환불을 KST 일자로 집계한다', async () => {
    // 청구서가 PAID 여도 수금 원장 없이 매출을 만들지 않는다.
    expect((await service.getMembershipRevenue(FROM, TO)).totalAmount).toBe(0);
    const members = [randomUUID(), randomUUID(), randomUUID()];
    const payments = Array.from({ length: 5 }, () => randomUUID());
    const reversals = [randomUUID(), randomUUID()];
    try {
      await db.insert(paymentIntents).values(
        members.map((id, i) => ({
          id,
          payableAmount: 9900,
          currency: 'KRW',
          status: 'SUCCEEDED' as const,
          clientSecret: `itest-${id}`,
          expiresAt: new Date('2031-04-02'),
          invoiceId: i < 2 ? invoiceIds[i] : null,
          purpose: i < 2 ? ('SUBSCRIPTION' as const) : ('PURCHASE' as const),
          metadata: i === 2 ? { type: 'MEMBERSHIP_FEE' } : {},
        })),
      );
      await db.insert(charges).values(
        payments.map((id, i) => ({
          id,
          intentId: members[Math.min(i, 2)],
          paymentMethodId: methodCardId,
          amount: 9900,
          currency: 'KRW',
          operation: i === 3 ? ('AUTHORIZE' as const) : ('CAPTURE' as const),
          status: i === 4 ? ('FAILED' as const) : i === 2 ? ('REFUNDED' as const) : ('SUCCEEDED' as const),
          providerIdempotencyKey: `itest-${id}`,
          createdAt: new Date('2031-03-31T00:10:00+09:00'),
        })),
      );
      await db.insert(refunds).values(
        reversals.map((id, i) => ({
          id,
          chargeId: payments[2],
          intentId: members[2],
          amount: 9900,
          currency: 'KRW',
          status: i === 0 ? ('SUCCEEDED' as const) : ('FAILED' as const),
          createdAt: new Date('2031-04-01T00:10:00+09:00'),
        })),
      );
      const march = await service.getMembershipRevenue(FROM, TO);
      expect(march).toMatchObject({
        totalAmount: 29700,
        capturedAmount: 29700,
        refundedAmount: 0,
        paymentCount: 3,
        invoiceCount: 2,
        refundCount: 0,
        series: [{ bucket: '2031-03-31', amount: 29700, count: 3 }],
      });
      const april = await service.getMembershipRevenue('2031-04-01', '2031-04-30');
      expect(april).toMatchObject({
        totalAmount: -9900,
        capturedAmount: 0,
        refundedAmount: 9900,
        paymentCount: 0,
        refundCount: 1,
        series: [{ bucket: '2031-04-01', amount: -9900, count: 0 }],
      });
    } finally {
      await db.delete(refunds).where(inArray(refunds.id, reversals));
      await db.delete(charges).where(inArray(charges.id, payments));
      await db.delete(paymentIntents).where(inArray(paymentIntents.id, members));
    }
  });

  it('상품 주문 환불 — Medusa 결제(PURCHASE + medusaSessionId)의 성공 환불만, KST 달력일', async () => {
    const march = await service.getOrderRefunds(FROM, TO);
    expect(march.series).toEqual([{ day: '2031-03-20', amount: 30_000, count: 1 }]);

    const april = await service.getOrderRefunds('2031-04-01', '2031-04-30');
    expect(april.series).toEqual([
      { day: '2031-04-01', amount: 3_000, count: 1 },
      { day: '2031-04-30', amount: 5_000, count: 1 },
    ]);
    expect(april.totalAmount).toBe(8_000);
    expect(april.refundCount).toBe(2);
  });

  it('기간 뒤집힘은 400', async () => {
    await expect(service.getFeeSummary(TO, FROM)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.getMembershipRevenue(TO, FROM)).rejects.toBeInstanceOf(BadRequestException);
  });
});
