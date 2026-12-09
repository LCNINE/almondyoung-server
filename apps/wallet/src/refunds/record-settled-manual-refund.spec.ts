import { BadRequestException } from '@nestjs/common';
import { RefundsService } from './refunds.service';
import type { Refund } from '../types';

const INTENT_ID = 'intent-cms-1';
const CONTRACT_ID = 'contract-1';
const REASON_CODE = `MEMBERSHIP_MANUAL_TRANSFER:${CONTRACT_ID}`;

function makeRefund(overrides: Partial<Refund> = {}): Refund {
  return {
    id: 'refund-1',
    chargeId: 'charge-1',
    intentId: INTENT_ID,
    amount: 9900,
    currency: 'KRW',
    status: 'PENDING',
    reasonCode: REASON_CODE,
    reasonMessage: null,
    providerRefundId: null,
    execution: 'MANUAL',
    kind: 'SUBSCRIPTION_FEE',
    failureCode: null,
    failureRetryable: null,
    createdAt: new Date('2026-12-09T00:00:00Z'),
    updatedAt: new Date('2026-12-09T00:00:00Z'),
    ...overrides,
  } as Refund;
}

/**
 * 잠금 트랜잭션 안의 두 읽기(결제수단 종류, 같은 표지의 환불)를 흉내 낸다.
 * transaction 은 advisory lock 처럼 한 번에 하나만 들어가게 직렬화한다.
 */
function makeContext(options: { methodTypes: string[]; stored?: Refund[] }) {
  const stored: Refund[] = [...(options.stored ?? [])];
  const executed: unknown[] = [];

  const tx = {
    execute: jest.fn(async (query: unknown) => {
      executed.push(query);

      return [];
    }),
    select: jest.fn(() => ({
      from: () => ({
        innerJoin: () => ({
          where: () => Promise.resolve(options.methodTypes.map((type) => ({ type }))),
        }),
        where: () => ({
          orderBy: () => Promise.resolve(stored.filter((r) => r.reasonCode === REASON_CODE).map((r) => ({ ...r }))),
        }),
      }),
    })),
  };

  let queue: Promise<unknown> = Promise.resolve();
  const db = {
    db: {
      transaction: jest.fn(<T>(fn: (t: typeof tx) => Promise<T>): Promise<T> => {
        const run = queue.then(() => fn(tx));
        queue = run.catch(() => undefined);

        return run;
      }),
    },
  };

  const service = new RefundsService(db as never, {} as never, {} as never, {} as never, {} as never, {} as never);

  let seq = 0;
  const createByIntent = jest.spyOn(service, 'createByIntent').mockImplementation(async (intentId, dto) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    seq += 1;
    const row = makeRefund({
      id: `refund-new-${seq}`,
      intentId,
      amount: dto.amount,
      reasonCode: dto.reasonCode ?? null,
      reasonMessage: dto.reasonMessage ?? null,
      execution: dto.execution ?? 'AUTO',
      kind: dto.kind ?? null,
    });
    stored.push(row);

    return [{ ...row }];
  });
  const confirmManual = jest.spyOn(service, 'confirmManual').mockImplementation(async (refundId) => {
    const row = stored.find((r) => r.id === refundId);
    if (!row) throw new Error(`no refund ${refundId}`);
    row.status = 'SUCCEEDED';

    return { ...row };
  });

  return { service, stored, createByIntent, confirmManual, tx, executed };
}

describe('RefundsService.recordSettledManualRefund', () => {
  it('CMS intent: creates MANUAL refund and confirms it SUCCEEDED', async () => {
    const ctx = makeContext({ methodTypes: ['CMS_BATCH'] });

    const result = await ctx.service.recordSettledManualRefund(INTENT_ID, {
      amount: 9900,
      reference: CONTRACT_ID,
      reasonMessage: '해지 환불 송금',
    });

    expect(ctx.createByIntent).toHaveBeenCalledWith(INTENT_ID, {
      amount: 9900,
      kind: 'SUBSCRIPTION_FEE',
      reasonCode: REASON_CODE,
      reasonMessage: '해지 환불 송금',
      allowMembershipRefund: true,
      execution: 'MANUAL',
    });
    expect(ctx.confirmManual).toHaveBeenCalledWith('refund-new-1');
    expect(result.recorded).toBe(true);
    expect(result.refunds).toHaveLength(1);
    expect(result.refunds[0].status).toBe('SUCCEEDED');
    expect(ctx.executed).toHaveLength(1);
  });

  it('non-CMS intent: recorded false, no refund row', async () => {
    const ctx = makeContext({ methodTypes: ['TOSS'] });

    const result = await ctx.service.recordSettledManualRefund(INTENT_ID, { amount: 9900, reference: CONTRACT_ID });

    expect(result).toEqual({ recorded: false, refunds: [] });
    expect(ctx.createByIntent).not.toHaveBeenCalled();
    expect(ctx.confirmManual).not.toHaveBeenCalled();
    expect(ctx.stored).toHaveLength(0);
  });

  it('resumes pending manual refund', async () => {
    const pending = makeRefund({ id: 'refund-pending', status: 'PENDING', execution: 'MANUAL' });
    const ctx = makeContext({ methodTypes: ['CMS_BATCH'], stored: [pending] });

    const result = await ctx.service.recordSettledManualRefund(INTENT_ID, { amount: 9900, reference: CONTRACT_ID });

    expect(ctx.createByIntent).not.toHaveBeenCalled();
    expect(ctx.confirmManual).toHaveBeenCalledTimes(1);
    expect(ctx.confirmManual).toHaveBeenCalledWith('refund-pending');
    expect(result.recorded).toBe(true);
    expect(result.refunds.map((r) => [r.id, r.status])).toEqual([['refund-pending', 'SUCCEEDED']]);
  });

  it('second call returns same SUCCEEDED rows, no new row', async () => {
    const ctx = makeContext({ methodTypes: ['CMS_BATCH'] });

    const first = await ctx.service.recordSettledManualRefund(INTENT_ID, { amount: 9900, reference: CONTRACT_ID });
    const second = await ctx.service.recordSettledManualRefund(INTENT_ID, { amount: 9900, reference: CONTRACT_ID });

    expect(ctx.createByIntent).toHaveBeenCalledTimes(1);
    expect(ctx.confirmManual).toHaveBeenCalledTimes(1);
    expect(ctx.stored).toHaveLength(1);
    expect(second).toEqual(first);
  });

  it('two concurrent calls create one refund row', async () => {
    const ctx = makeContext({ methodTypes: ['CMS_BATCH'] });

    const [a, b] = await Promise.all([
      ctx.service.recordSettledManualRefund(INTENT_ID, { amount: 9900, reference: CONTRACT_ID }),
      ctx.service.recordSettledManualRefund(INTENT_ID, { amount: 9900, reference: CONTRACT_ID }),
    ]);

    expect(ctx.createByIntent).toHaveBeenCalledTimes(1);
    expect(ctx.stored).toHaveLength(1);
    expect(a.refunds[0].id).toBe(b.refunds[0].id);
    expect(b.refunds[0].status).toBe('SUCCEEDED');
  });

  it('does not confirm AUTO legs returned by createByIntent', async () => {
    const ctx = makeContext({ methodTypes: ['CMS_BATCH', 'POINTS'] });
    ctx.createByIntent.mockImplementationOnce(async () => {
      const cms = makeRefund({ id: 'refund-cms', amount: 9000 });
      const points = makeRefund({ id: 'refund-points', amount: 900, execution: 'AUTO', status: 'SUCCEEDED' });
      ctx.stored.push(cms, points);

      return [{ ...cms }, { ...points }];
    });

    const result = await ctx.service.recordSettledManualRefund(INTENT_ID, { amount: 9900, reference: CONTRACT_ID });

    expect(ctx.confirmManual).toHaveBeenCalledTimes(1);
    expect(ctx.confirmManual).toHaveBeenCalledWith('refund-cms');
    expect(result.refunds.map((r) => r.status)).toEqual(['SUCCEEDED', 'SUCCEEDED']);
  });

  it('propagates createByIntent refusals', async () => {
    const ctx = makeContext({ methodTypes: ['CMS_BATCH'] });
    ctx.createByIntent.mockRejectedValueOnce(new BadRequestException({ error: 'AMBIGUOUS_REFUND_UNRESOLVED' }));

    await expect(
      ctx.service.recordSettledManualRefund(INTENT_ID, { amount: 9900, reference: CONTRACT_ID }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(ctx.confirmManual).not.toHaveBeenCalled();
  });
});
