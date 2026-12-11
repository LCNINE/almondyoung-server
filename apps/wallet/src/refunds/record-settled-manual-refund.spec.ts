import { BadRequestException, ConflictException } from '@nestjs/common';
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
  };
}

function uniqueViolation(): Error {
  return Object.assign(new Error('duplicate key'), { cause: { code: '23505' } });
}

// stored 는 refunds 테이블, legs 는 환불 가능한 결제분의 결제수단 종류다
function makeContext(options: { legs: string[]; stored?: Refund[] }) {
  const stored: Refund[] = [...(options.stored ?? [])];
  const legs = options.legs.map((type, i) => ({ id: `charge-${i + 1}`, paymentMethodId: `pm-${i + 1}`, type }));

  const db = {
    db: {
      select: jest.fn(() => ({
        from: () => ({
          where: () => ({
            orderBy: () => Promise.resolve(stored.filter((r) => r.reasonCode === REASON_CODE).map((r) => ({ ...r }))),
          }),
        }),
      })),
    },
  };
  const chargesService = { findRefundableByIntent: jest.fn().mockResolvedValue(legs) };
  const paymentMethodsService = {
    findById: jest.fn(async (id: string) => {
      const leg = legs.find((l) => l.paymentMethodId === id);

      return leg ? { id, type: leg.type } : null;
    }),
  };

  const service = new RefundsService(
    db as never,
    chargesService as never,
    {} as never,
    paymentMethodsService as never,
    {} as never,
    {} as never,
  );

  let seq = 0;
  const createByIntent = jest.spyOn(service, 'createByIntent').mockImplementation(async (intentId, dto) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    if (stored.some((r) => r.reasonCode === dto.reasonCode)) throw uniqueViolation();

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
    if (row.status !== 'PENDING') throw new ConflictException('환불 상태가 변경되었습니다.');
    row.status = 'SUCCEEDED';

    return { ...row };
  });
  jest.spyOn(service, 'findByIdOrThrow').mockImplementation(async (refundId) => {
    const row = stored.find((r) => r.id === refundId);
    if (!row) throw new Error(`no refund ${refundId}`);

    return { ...row };
  });

  return { service, stored, createByIntent, confirmManual };
}

describe('RefundsService.recordSettledManualRefund', () => {
  it('CMS intent: creates MANUAL refund and confirms it SUCCEEDED', async () => {
    const ctx = makeContext({ legs: ['CMS_BATCH'] });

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
  });

  it('non-CMS intent: recorded false, no refund row', async () => {
    const ctx = makeContext({ legs: ['TOSS'] });

    const result = await ctx.service.recordSettledManualRefund(INTENT_ID, { amount: 9900, reference: CONTRACT_ID });

    expect(result).toEqual({ recorded: false, refunds: [] });
    expect(ctx.createByIntent).not.toHaveBeenCalled();
    expect(ctx.confirmManual).not.toHaveBeenCalled();
    expect(ctx.stored).toHaveLength(0);
  });

  it('composite CMS + points intent: refuses and creates nothing', async () => {
    const ctx = makeContext({ legs: ['CMS_BATCH', 'POINTS'] });

    const call = ctx.service.recordSettledManualRefund(INTENT_ID, { amount: 9900, reference: CONTRACT_ID });

    await expect(call).rejects.toBeInstanceOf(BadRequestException);
    await expect(call).rejects.toMatchObject({ response: { error: 'MANUAL_TRANSFER_COMPOSITE_NOT_SUPPORTED' } });
    expect(ctx.createByIntent).not.toHaveBeenCalled();
    expect(ctx.stored).toHaveLength(0);
  });

  it('resumes pending manual refund', async () => {
    const pending = makeRefund({ id: 'refund-pending', status: 'PENDING', execution: 'MANUAL' });
    const ctx = makeContext({ legs: ['CMS_BATCH'], stored: [pending] });

    const result = await ctx.service.recordSettledManualRefund(INTENT_ID, { amount: 9900, reference: CONTRACT_ID });

    expect(ctx.createByIntent).not.toHaveBeenCalled();
    expect(ctx.confirmManual).toHaveBeenCalledTimes(1);
    expect(ctx.confirmManual).toHaveBeenCalledWith('refund-pending');
    expect(result.recorded).toBe(true);
    expect(result.refunds.map((r) => [r.id, r.status])).toEqual([['refund-pending', 'SUCCEEDED']]);
  });

  it('second call returns same SUCCEEDED rows, no new row', async () => {
    const ctx = makeContext({ legs: ['CMS_BATCH'] });

    const first = await ctx.service.recordSettledManualRefund(INTENT_ID, { amount: 9900, reference: CONTRACT_ID });
    const second = await ctx.service.recordSettledManualRefund(INTENT_ID, { amount: 9900, reference: CONTRACT_ID });

    expect(ctx.createByIntent).toHaveBeenCalledTimes(1);
    expect(ctx.confirmManual).toHaveBeenCalledTimes(1);
    expect(ctx.stored).toHaveLength(1);
    expect(second).toEqual(first);
  });

  it('two concurrent calls: the second create hits 23505, one refund, both return it', async () => {
    const ctx = makeContext({ legs: ['CMS_BATCH'] });

    const [a, b] = await Promise.all([
      ctx.service.recordSettledManualRefund(INTENT_ID, { amount: 9900, reference: CONTRACT_ID }),
      ctx.service.recordSettledManualRefund(INTENT_ID, { amount: 9900, reference: CONTRACT_ID }),
    ]);

    expect(ctx.createByIntent).toHaveBeenCalledTimes(2);
    expect(ctx.stored).toHaveLength(1);
    expect(a.refunds.map((r) => [r.id, r.status])).toEqual([['refund-new-1', 'SUCCEEDED']]);
    expect(b.refunds.map((r) => [r.id, r.status])).toEqual([['refund-new-1', 'SUCCEEDED']]);
  });

  it('propagates createByIntent refusals when no row was created', async () => {
    const ctx = makeContext({ legs: ['CMS_BATCH'] });
    ctx.createByIntent.mockRejectedValueOnce(new BadRequestException({ error: 'AMBIGUOUS_REFUND_UNRESOLVED' }));

    await expect(
      ctx.service.recordSettledManualRefund(INTENT_ID, { amount: 9900, reference: CONTRACT_ID }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(ctx.confirmManual).not.toHaveBeenCalled();
  });
});
