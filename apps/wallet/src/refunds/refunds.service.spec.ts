import { BadRequestException, ConflictException, HttpException, NotFoundException } from '@nestjs/common';
import { RefundsService } from './refunds.service';
import { splitRefundOverRemaining } from './refund-plan';
import type { Refund } from '../types';

// ─── Shared fixtures ──────────────────────────────────────────────────────────

const CHARGE_ID = 'charge-001';
const INTENT_ID = 'intent-001';
const PM_ID = 'pm-001';
const REFUND_ID = 'refund-001';
const USER_ID = 'user-001';

function makeCharge(
  overrides: Partial<{
    id: string;
    status: string;
    amount: number;
    paymentMethodId: string;
    operation: 'AUTHORIZE' | 'CAPTURE';
    requestPayload: Record<string, unknown> | null;
  }> = {},
) {
  return {
    id: CHARGE_ID,
    intentId: INTENT_ID,
    paymentMethodId: PM_ID,
    status: 'SUCCEEDED',
    amount: 10000,
    currency: 'KRW',
    operation: 'CAPTURE' as 'AUTHORIZE' | 'CAPTURE',
    requestPayload: null as Record<string, unknown> | null,
    ...overrides,
  };
}

function makeMethod(type: string = 'TOSS') {
  return { id: PM_ID, type, providerData: {} };
}

function makeInsertedRefund(
  overrides: Partial<{
    amount: number;
    reasonCode: string | null;
    execution: 'AUTO' | 'MANUAL';
    kind: string | null;
    status: string;
  }> = {},
) {
  return {
    id: REFUND_ID,
    chargeId: CHARGE_ID,
    intentId: INTENT_ID,
    status: overrides.status ?? 'PENDING',
    amount: overrides.amount ?? 5000,
    currency: 'KRW',
    reasonCode: overrides.reasonCode ?? null,
    reasonMessage: null,
    providerRefundId: null,
    execution: overrides.execution ?? 'AUTO',
    kind: overrides.kind ?? null,
    failureCode: null,
    failureRetryable: null,
    createdAt: new Date(),
  };
}

/**
 * Build a fully wired mock context for RefundsService.
 * Each component is exposed for per-test customization.
 */
function makeContext(
  options: {
    charge?: ReturnType<typeof makeCharge>;
    method?: ReturnType<typeof makeMethod>;
    refundableCharges?: ReturnType<typeof makeCharge>[];
    existingSucceededRefunds?: ReturnType<typeof makeInsertedRefund>[];
    priorRefundedAmount?: number; // SUCCEEDED+PENDING total in the insert-phase transaction
    succeededRefundedAmount?: number; // SUCCEEDED-only total in the post-SUCCEEDED transaction
    providerResult?: {
      status: string;
      errorCode?: string;
      errorMessage?: string;
      providerRefundId?: string;
      retryable?: boolean;
    };
    pendingRefund?: ReturnType<typeof makeInsertedRefund>; // for confirmManual tests
    ambiguousRefund?: ReturnType<typeof makeInsertedRefund>; // 되살릴 응답 끊긴 행
    intentMetadata?: Record<string, unknown>; // payment_intents.metadata for assertRefundable/getIntentUserId
  } = {},
) {
  const intentMetadata = options.intentMetadata ?? {};
  const charge = options.charge ?? makeCharge();
  const method = options.method ?? makeMethod();
  const refundableCharges = options.refundableCharges ?? [charge];
  const existingSucceededRefunds = options.existingSucceededRefunds ?? [];
  const priorRefundedAmount = options.priorRefundedAmount ?? 0;
  const succeededRefundedAmount = options.succeededRefundedAmount ?? 0;
  const providerResult = options.providerResult ?? { status: 'SUCCEEDED', providerRefundId: 'prov-rf-001' };
  const pendingRefund = options.pendingRefund;
  const ambiguousRefund = options.ambiguousRefund;

  // Track update calls
  const updateCalls: Array<{ set: Record<string, unknown> }> = [];
  const insertCalls: Array<Record<string, unknown>> = [];

  // tx used inside transactions
  // txIndex distinguishes the insert transaction (1st) from the SUCCEEDED/confirmManual transaction (2nd+).
  // confirmManual has only one tx call — detected via pendingRefund presence — and uses succeededRefundedAmount.
  let txIndex = 0;
  const makeTx = () => {
    txIndex++;
    const isInsertTx = !pendingRefund && txIndex === 1;
    const selectAmount = isInsertTx ? priorRefundedAmount : succeededRefundedAmount;
    return {
      execute: jest.fn().mockResolvedValue([]),
      select: jest.fn().mockImplementation(() => ({
        from: () => ({
          // 되살릴 «응답 끊긴» 행 조회(orderBy().limit()) 는 없다고 답한다
          where: () =>
            Object.assign([{ amount: selectAmount }], {
              orderBy: () => ({ limit: () => Promise.resolve(ambiguousRefund ? [ambiguousRefund] : []) }),
              for: () => ({ limit: () => Promise.resolve(pendingRefund ? [pendingRefund] : []) }),
            }),
        }),
      })),
      insert: jest.fn().mockImplementation(() => ({
        values: (vals: any) => {
          insertCalls.push(vals);
          return {
            returning: jest
              .fn()
              .mockResolvedValue([
                makeInsertedRefund({
                  amount: vals.amount,
                  reasonCode: vals.reasonCode,
                  execution: vals.execution,
                  kind: vals.kind,
                }),
              ]),
          };
        },
      })),
      update: jest.fn().mockImplementation(() => ({
        set: (setValues: Record<string, unknown>) => ({
          where: () => {
            updateCalls.push({ set: setValues });
            return Promise.resolve();
          },
        }),
      })),
    };
  };

  const db = {
    db: {
      // top-level select: used for findByIdOrThrow (refunds/paymentIntents)
      select: jest.fn().mockImplementation(() => ({
        from: (table: any) => ({
          where: () => ({
            orderBy: () => Promise.resolve(existingSucceededRefunds),
            limit: () => ({
              then: (cb: any) => {
                // For paymentIntents query (getIntentUserId / assertRefundable)
                return Promise.resolve(cb([{ userId: USER_ID, metadata: intentMetadata }]));
              },
            }),
          }),
        }),
      })),
      // top-level update: used outside transactions
      update: jest.fn().mockImplementation(() => ({
        set: (setValues: Record<string, unknown>) => ({
          where: () => {
            updateCalls.push({ set: setValues });
            return Promise.resolve();
          },
        }),
      })),
      transaction: jest.fn().mockImplementation(async (fn: any) => fn(makeTx())),
    },
  };

  const chargesService = {
    findById: jest.fn().mockResolvedValue(charge),
    findRefundableByIntent: jest.fn().mockResolvedValue(refundableCharges),
  };
  const paymentMethodsService = { findById: jest.fn().mockResolvedValue(method) };
  const provider = { refund: jest.fn().mockResolvedValue(providerResult) };
  const providerRegistry = { getProviderOrThrow: jest.fn().mockReturnValue(provider) };
  const stateTransitionService = {
    transitionRefund: jest
      .fn()
      .mockResolvedValue({ entityId: REFUND_ID, previousStatus: 'PENDING', newStatus: 'SUCCEEDED' }),
    transitionCharge: jest
      .fn()
      .mockResolvedValue({ entityId: CHARGE_ID, previousStatus: 'SUCCEEDED', newStatus: 'REFUNDED' }),
  };

  // For confirmManual: select is called twice:
  //   1st call → findByIdOrThrow (returns pendingRefund)
  //   2nd call → getIntentUserId (returns userId)
  if (pendingRefund) {
    let callCount = 0;
    db.db.select = jest.fn().mockImplementation(() => ({
      from: () => ({
        where: () => ({
          limit: () => ({
            then: (cb: any) => {
              callCount++;
              if (callCount === 1) return Promise.resolve(cb([pendingRefund]));
              return Promise.resolve(cb([{ userId: USER_ID, metadata: intentMetadata }]));
            },
          }),
        }),
      }),
    }));
  }

  const cashReceiptsService = {
    cancelForRefund: async () => undefined,
    markHyosungReconcile: jest.fn().mockResolvedValue(undefined),
  };
  const service = new RefundsService(
    db as any,
    chargesService as any,
    cashReceiptsService as any,
    paymentMethodsService as any,
    providerRegistry as any,
    stateTransitionService as any,
  );

  return {
    service,
    db,
    cashReceiptsService,
    chargesService,
    paymentMethodsService,
    provider,
    providerRegistry,
    stateTransitionService,
    updateCalls,
    insertCalls,
  };
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('RefundsService', () => {
  describe('환불 종류 kind (#1016 40번)', () => {
    it('create: kind 를 insert 에 남긴다', async () => {
      const { service, insertCalls } = makeContext();
      await service.create({ chargeId: CHARGE_ID, amount: 5000, kind: 'RETURN' });
      expect(insertCalls).toEqual([expect.objectContaining({ kind: 'RETURN' })]);
    });

    it('create: kind 가 없으면 null — 모름', async () => {
      const { service, insertCalls } = makeContext();
      await service.create({ chargeId: CHARGE_ID, amount: 5000 });
      expect(insertCalls).toEqual([expect.objectContaining({ kind: null })]);
    });

    it('createByIntent: 결제분마다 같은 kind 로 create 한다', async () => {
      const { service, chargesService } = makeContext();
      (chargesService as any).findRefundableByIntent = jest.fn().mockResolvedValue([{ id: 'c1' }, { id: 'c2' }]);
      const svc = service as any;
      svc.planIntentRefund = jest.fn().mockResolvedValue([
        { chargeId: 'c1', amount: 3000, methodType: 'TOSS', execution: 'AUTO' },
        { chargeId: 'c2', amount: 2000, methodType: 'POINTS', execution: 'AUTO' },
      ]);
      svc.settleAmbiguousBeforePlan = jest.fn().mockResolvedValue(undefined);
      const create = jest
        .spyOn(service, 'create')
        .mockResolvedValue({ id: 'r', status: 'SUCCEEDED', amount: 1 } as unknown as Refund);

      await service.createByIntent(INTENT_ID, { amount: 5000, kind: 'ITEM_CANCEL' });

      expect(create).toHaveBeenCalledTimes(2);
      expect(create.mock.calls.map(([dto]) => dto.kind)).toEqual(['ITEM_CANCEL', 'ITEM_CANCEL']);
    });
  });

  describe('수동 실행 create() (#1016 36번 PR 1)', () => {
    it('MANUAL 은 provider 를 부르지 않고 PENDING·MANUAL 행을 돌려준다', async () => {
      const { service, provider, insertCalls, stateTransitionService } = makeContext({ method: makeMethod('TOSS') });

      const refund = await service.create({ chargeId: CHARGE_ID, amount: 5000 }, { execution: 'MANUAL' });

      expect(provider.refund).not.toHaveBeenCalled();
      expect(insertCalls).toEqual([expect.objectContaining({ status: 'PENDING', execution: 'MANUAL', amount: 5000 })]);
      expect(refund).toMatchObject({ status: 'PENDING', execution: 'MANUAL' });
      expect(stateTransitionService.transitionRefund).not.toHaveBeenCalled();
    });

    it('MANUAL 은 무통장에 환불 계좌가 같이 와도 토스를 부르지 않는다 — 사람이 송금한다', async () => {
      const { service, provider } = makeContext({ method: makeMethod('BANK_TRANSFER') });

      await service.create(
        {
          chargeId: CHARGE_ID,
          amount: 5000,
          refundReceiveAccount: { bank: '06', accountNumber: '1234567890', holderName: '홍길동' },
        },
        { execution: 'MANUAL' },
      );

      expect(provider.refund).not.toHaveBeenCalled();
    });

    it('MANUAL 은 포인트 결제분에 거절 — 원장 환불(REDEEM_CANCEL) 없이 완료 처리되면 고객이 포인트를 못 받는다', async () => {
      const { service, provider, insertCalls } = makeContext({ method: makeMethod('POINTS') });

      await expect(service.create({ chargeId: CHARGE_ID, amount: 5000 }, { execution: 'MANUAL' })).rejects.toThrow(
        '포인트 결제분은 수동 실행할 수 없다',
      );
      expect(provider.refund).not.toHaveBeenCalled();
      expect(insertCalls).toEqual([]);
    });

    it('MANUAL 도 검증은 같다 — 남은 금액을 넘으면 400', async () => {
      const { service, provider } = makeContext({ priorRefundedAmount: 8000 });

      await expect(service.create({ chargeId: CHARGE_ID, amount: 5000 }, { execution: 'MANUAL' })).rejects.toThrow(
        BadRequestException,
      );
      expect(provider.refund).not.toHaveBeenCalled();
    });

    it('기본은 AUTO — 행에 execution AUTO, provider 를 부른다', async () => {
      const { service, provider, insertCalls } = makeContext();

      await service.create({ chargeId: CHARGE_ID, amount: 5000 });

      expect(insertCalls).toEqual([expect.objectContaining({ execution: 'AUTO' })]);
      expect(provider.refund).toHaveBeenCalledTimes(1);
    });
  });

  describe('실패 분류 (#1016 36번 PR 1)', () => {
    async function refusalOf(p: Promise<unknown>): Promise<unknown> {
      try {
        await p;
      } catch (e) {
        expect(e).toBeInstanceOf(HttpException);
        return (e as HttpException).getResponse();
      }
      throw new Error('expected rejection');
    }

    it('provider 영구 실패(retryable=false) → FAILED 행에 failureCode·failureRetryable=false, 토스 메시지는 reasonMessage', async () => {
      const { service, updateCalls } = makeContext({
        providerResult: {
          status: 'FAILED',
          errorCode: 'ALREADY_CANCELED_PAYMENT',
          errorMessage: '이미 취소된 결제 입니다.',
          retryable: false,
        },
      });

      await service.create({ chargeId: CHARGE_ID, amount: 5000 });

      expect(updateCalls).toContainEqual({
        set: expect.objectContaining({
          reasonMessage: '이미 취소된 결제 입니다.',
          failureCode: 'ALREADY_CANCELED_PAYMENT',
          failureRetryable: false,
        }),
      });
    });

    it('provider 가 retryable 을 안 주면 일시(true), 코드가 없으면 REFUND_FAILED', async () => {
      const { service, updateCalls } = makeContext({ providerResult: { status: 'FAILED' } });

      await service.create({ chargeId: CHARGE_ID, amount: 5000 });

      expect(updateCalls).toContainEqual({
        set: expect.objectContaining({ failureCode: 'REFUND_FAILED', failureRetryable: true }),
      });
    });

    it('provider 가 던지면 PROVIDER_EXCEPTION · 일시(true)', async () => {
      const { service, providerRegistry, updateCalls } = makeContext();
      providerRegistry.getProviderOrThrow.mockReturnValue({
        refund: jest.fn().mockRejectedValue(new Error('socket hang up')),
      });

      await service.create({ chargeId: CHARGE_ID, amount: 5000 });

      expect(updateCalls).toContainEqual({
        set: expect.objectContaining({ failureCode: 'PROVIDER_EXCEPTION', failureRetryable: true }),
      });
    });

    it('금액 초과 거절 본문은 옛 error·message 에 retryable=true 만 더한다', async () => {
      const { service } = makeContext({ priorRefundedAmount: 8000 });

      expect(await refusalOf(service.create({ chargeId: CHARGE_ID, amount: 5000 }))).toEqual({
        error: 'REFUND_AMOUNT_EXCEEDS_AVAILABLE',
        message: '환불 금액이 환불할 수 있는 남은 금액보다 큽니다.',
        detail: 'Refund amount (5000) exceeds available refundable amount (2000)',
        retryable: true,
      });
    });

    it('멤버십 결제 거절은 retryable=false', async () => {
      const { service } = makeContext({ intentMetadata: { type: 'MEMBERSHIP_FEE' } });

      expect(await refusalOf(service.create({ chargeId: CHARGE_ID, amount: 5000 }))).toEqual({
        error: 'MEMBERSHIP_REFUND_NOT_ALLOWED',
        message: '멤버십 결제는 환불할 수 없습니다.',
        detail: '멤버십 결제는 환불할 수 없습니다.',
        retryable: false,
      });
    });

    it('charge 없음(404)도 retryable=false 를 싣는다', async () => {
      const { service, chargesService } = makeContext();
      chargesService.findById.mockResolvedValue(null);

      expect(await refusalOf(service.create({ chargeId: 'missing', amount: 5000 }))).toEqual({
        error: 'CHARGE_NOT_FOUND',
        message: '환불할 결제 내역을 찾을 수 없습니다.',
        detail: 'Charge not found: missing',
        retryable: false,
      });
    });
  });

  describe('PG 취소 사유 (#1016 40번)', () => {
    it("kind 가 있는 행은 종류 이름('반품')을 cancelReason 으로 보낸다", async () => {
      const { service, provider } = makeContext();

      await service.create({ chargeId: CHARGE_ID, amount: 5000, reasonCode: 'MEDUSA_REFUND', kind: 'RETURN' });

      expect(provider.refund).toHaveBeenCalledWith(expect.objectContaining({ cancelReason: '반품' }));
    });

    it('kind 가 없으면 reasonCode 를 그대로 보낸다', async () => {
      const { service, provider } = makeContext();

      await service.create({ chargeId: CHARGE_ID, amount: 5000, reasonCode: '엘라 품절' });

      expect(provider.refund).toHaveBeenCalledWith(expect.objectContaining({ cancelReason: '엘라 품절' }));
    });

    it('응답 끊긴 행을 되살리면 그 행의 종류가 PG 사유가 된다 — 이번 요청의 kind 가 아니다', async () => {
      const ambiguous = makeInsertedRefund({ kind: 'RETURN', status: 'FAILED' });
      const { service, provider, insertCalls } = makeContext({ ambiguousRefund: ambiguous });
      jest.spyOn(service, 'findByIdOrThrow').mockResolvedValue(ambiguous as never);

      await service.create({ chargeId: CHARGE_ID, amount: 5000, kind: 'PRICE_ADJUSTMENT' });

      expect(provider.refund).toHaveBeenCalledWith(expect.objectContaining({ cancelReason: '반품' }));
      expect(insertCalls).toHaveLength(0);
    });
  });

  describe('provider 원장 키 (#1016 36번 PR 0)', () => {
    it('확정 결제분 환불은 provider 에 승인 결제분 id 를 authorizeChargeId 로 넘긴다', async () => {
      const { service, provider } = makeContext({
        charge: makeCharge({
          operation: 'CAPTURE',
          requestPayload: { intentId: INTENT_ID, authorizeChargeId: 'auth-001' },
        }),
        method: makeMethod('POINTS'),
      });

      await service.create({ chargeId: CHARGE_ID, amount: 5000 });

      expect(provider.refund).toHaveBeenCalledWith(
        expect.objectContaining({ chargeId: CHARGE_ID, authorizeChargeId: 'auth-001' }),
      );
    });

    it('승인 결제분 환불은 자기 id 를 넘긴다', async () => {
      const { service, provider } = makeContext({
        charge: makeCharge({ operation: 'AUTHORIZE', requestPayload: null }),
        method: makeMethod('POINTS'),
      });

      await service.create({ chargeId: CHARGE_ID, amount: 5000 });

      expect(provider.refund).toHaveBeenCalledWith(
        expect.objectContaining({ chargeId: CHARGE_ID, authorizeChargeId: CHARGE_ID }),
      );
    });
  });

  describe('멤버십 결제 환불 차단', () => {
    it('create: MEMBERSHIP_FEE intent 는 환불 거절 (MEMBERSHIP_REFUND_NOT_ALLOWED)', async () => {
      const { service } = makeContext({ intentMetadata: { type: 'MEMBERSHIP_FEE' } });
      await expect(service.create({ chargeId: CHARGE_ID, amount: 5000 })).rejects.toThrow(
        '멤버십 결제는 환불할 수 없습니다',
      );
    });

    it('create: allowMembershipRefund=true (admin 강제취소 예외) 면 통과', async () => {
      const { service } = makeContext({ intentMetadata: { type: 'MEMBERSHIP_FEE' } });
      await expect(
        service.create({ chargeId: CHARGE_ID, amount: 5000, allowMembershipRefund: true }),
      ).resolves.toBeDefined();
    });

    it('confirmManual: 차단은 create() 길목에서만 — 이미 PENDING 인 건은 완료 허용', async () => {
      const { service } = makeContext({
        method: makeMethod('BANK_TRANSFER'),
        pendingRefund: makeInsertedRefund({ execution: 'MANUAL' }),
        intentMetadata: { type: 'MEMBERSHIP_FEE' },
      });
      await expect(service.confirmManual(REFUND_ID)).resolves.toBeDefined();
    });

    it('일반 결제(metadata.type 없음)는 정상 환불', async () => {
      const { service } = makeContext({ priorRefundedAmount: 0 });
      await expect(service.create({ chargeId: CHARGE_ID, amount: 5000 })).resolves.toBeDefined();
    });
  });

  describe('중복/초과 환불 방지', () => {
    it('charge amount보다 큰 금액 환불 시 BadRequestException', async () => {
      const { service } = makeContext({ charge: makeCharge({ amount: 10000 }) });
      await expect(service.create({ chargeId: CHARGE_ID, amount: 15000 })).rejects.toThrow(BadRequestException);
    });

    it('charge intentId 불일치 시 BadRequestException (CHARGE_INTENT_MISMATCH)', async () => {
      const { service } = makeContext({ charge: makeCharge() });
      await expect(service.create({ chargeId: CHARGE_ID, amount: 1000, intentId: 'wrong-intent' })).rejects.toThrow(
        '환불할 결제 내역이 이 결제와 맞지 않습니다',
      );
    });

    it('기존 SUCCEEDED 환불 합계를 초과하는 금액은 거절 (REFUND_AMOUNT_EXCEEDS_AVAILABLE)', async () => {
      // priorRefundedAmount = 8000, charge.amount = 10000, available = 2000
      const { service } = makeContext({ priorRefundedAmount: 8000 });
      await expect(
        service.create({ chargeId: CHARGE_ID, amount: 5000 }), // 5000 > 2000
      ).rejects.toThrow('환불할 수 있는 남은 금액보다 큽니다');
    });

    it('available 금액 이내의 환불은 정상 처리', async () => {
      const { service } = makeContext({ priorRefundedAmount: 3000 }); // available = 7000
      await expect(service.create({ chargeId: CHARGE_ID, amount: 5000 })).resolves.toBeDefined();
    });

    it('provider 성공 시 status 직접 업데이트 없이 PENDING -> SUCCEEDED 전이로 완료한다', async () => {
      const { service, updateCalls, stateTransitionService } = makeContext({
        providerResult: { status: 'SUCCEEDED', providerRefundId: 'prov-rf-001' },
      });

      await service.create({ chargeId: CHARGE_ID, amount: 5000 });

      expect(updateCalls).toContainEqual({
        set: expect.objectContaining({ providerRefundId: 'prov-rf-001' }),
      });
      expect(updateCalls.some((c) => c.set.status === 'SUCCEEDED')).toBe(false);
      expect(stateTransitionService.transitionRefund).toHaveBeenCalledWith(
        REFUND_ID,
        'SUCCEEDED',
        expect.objectContaining({ reasonCode: 'REFUND_SUCCEEDED' }),
        'PENDING',
        expect.anything(),
      );
    });

    it('provider 성공을 확정하는 트랜잭션 안에서 효성 영수증 맞추기 표식을 찍는다', async () => {
      const { service, cashReceiptsService, stateTransitionService } = makeContext({
        providerResult: { status: 'SUCCEEDED', providerRefundId: 'prov-rf-001' },
      });

      await service.create({ chargeId: CHARGE_ID, amount: 5000 });

      const transitionTx = stateTransitionService.transitionRefund.mock.calls[0][4];
      expect(transitionTx).toBeDefined();
      expect(cashReceiptsService.markHyosungReconcile).toHaveBeenCalledWith(CHARGE_ID, transitionTx);
    });

    it('charge가 SUCCEEDED 아닌 상태면 환불 불가 (CHARGE_NOT_REFUNDABLE)', async () => {
      const { service } = makeContext({ charge: makeCharge({ status: 'PENDING' }) });
      await expect(service.create({ chargeId: CHARGE_ID, amount: 1000 })).rejects.toThrow(
        '아직 환불할 수 있는 상태의 결제가 아닙니다',
      );
    });

    it('intent가 이미 전액 환불되어 환불 가능 charge가 없으면 기존 성공 환불을 반환한다', async () => {
      const existingRefund = { ...makeInsertedRefund({ amount: 10000 }), status: 'SUCCEEDED' };
      const { service, chargesService, provider, db } = makeContext({
        refundableCharges: [],
        existingSucceededRefunds: [existingRefund],
      });

      await expect(service.createByIntent(INTENT_ID, { amount: 10000 })).resolves.toEqual([existingRefund]);
      expect(chargesService.findRefundableByIntent).toHaveBeenCalledWith(INTENT_ID);
      expect(provider.refund).not.toHaveBeenCalled();
      expect(db.db.transaction).not.toHaveBeenCalled();
    });

    it('환불 가능 charge가 없고 기존 성공 환불도 부족하면 REFUNDABLE_CHARGE_NOT_FOUND', async () => {
      const existingRefund = { ...makeInsertedRefund({ amount: 3000 }), status: 'SUCCEEDED' };
      const { service, provider } = makeContext({
        refundableCharges: [],
        existingSucceededRefunds: [existingRefund],
      });

      await expect(service.createByIntent(INTENT_ID, { amount: 10000 })).rejects.toThrow(
        '환불할 수 있는 결제 내역이 없습니다',
      );
      expect(provider.refund).not.toHaveBeenCalled();
    });
  });

  describe('provider 실패 처리', () => {
    it('provider 예외 시 reasonMessage에 PG 오류 저장, reasonCode는 보존', async () => {
      const { service, updateCalls, stateTransitionService } = makeContext({
        providerResult: undefined as any, // will be overridden
      });
      // Override provider to throw
      const providerWithError = { refund: jest.fn().mockRejectedValue(new Error('PG_TIMEOUT: Connection refused')) };
      const { service: svc, updateCalls: uc, stateTransitionService: sts } = makeContext({});
      (svc as any).providerRegistry = { getProviderOrThrow: jest.fn().mockReturnValue(providerWithError) };

      // Use a fresh context with throwing provider
      const {
        service: service2,
        updateCalls: uc2,
        stateTransitionService: sts2,
      } = makeContext({
        providerResult: undefined as any,
      });
      const throwingProvider = { refund: jest.fn().mockRejectedValue(new Error('PG_TIMEOUT: Connection refused')) };
      jest.spyOn(service2['providerRegistry' as any], 'getProviderOrThrow').mockReturnValue(throwingProvider);

      await service2.create({ chargeId: CHARGE_ID, amount: 5000, reasonCode: 'CUSTOMER_REQUEST' });

      // stateTransitionService called with FAILED + PROVIDER_EXCEPTION
      expect(sts2.transitionRefund).toHaveBeenCalledWith(
        REFUND_ID,
        'FAILED',
        expect.objectContaining({ reasonCode: 'PROVIDER_EXCEPTION' }),
      );
      // The update call should set reasonMessage but NOT reasonCode
      const updateCall = uc2.find((c) => c.set.reasonMessage !== undefined);
      expect(updateCall?.set.reasonMessage).toContain('PG_TIMEOUT');
      expect(updateCall?.set.reasonCode).toBeUndefined(); // admin reasonCode 보존
    });

    it('provider가 FAILED status 반환 시 reasonMessage 저장, transition 호출', async () => {
      const { service, updateCalls, stateTransitionService } = makeContext({
        providerResult: { status: 'FAILED', errorCode: 'CARD_DECLINED', errorMessage: 'Insufficient funds' },
      });

      await service.create({ chargeId: CHARGE_ID, amount: 5000 });

      expect(stateTransitionService.transitionRefund).toHaveBeenCalledWith(
        REFUND_ID,
        'FAILED',
        expect.objectContaining({ reasonCode: 'CARD_DECLINED' }),
      );
      const updateCall = updateCalls.find((c) => c.set.reasonMessage !== undefined);
      expect(updateCall?.set.reasonMessage).toBe('Insufficient funds');
      expect(updateCall?.set.reasonCode).toBeUndefined(); // admin reasonCode 보존
    });
  });

  describe('BANK_TRANSFER provider', () => {
    it('BANK_TRANSFER 환불은 PENDING status 반환 (provider.refund 호출됨)', async () => {
      const { service, provider } = makeContext({
        method: makeMethod('BANK_TRANSFER'),
        providerResult: { status: 'PENDING' },
      });

      const result = await service.create({ chargeId: CHARGE_ID, amount: 5000 });

      expect(provider.refund).toHaveBeenCalled();
      // PENDING path: no SUCCEEDED transition call
      expect(result).toBeDefined();
    });

    it('confirmManual: BANK_TRANSFER가 아닌 결제수단은 거절', async () => {
      const { service, db, chargesService, paymentMethodsService } = makeContext({
        method: makeMethod('TOSS'),
        pendingRefund: makeInsertedRefund(),
      });
      chargesService.findById = jest.fn().mockResolvedValue(makeCharge());
      paymentMethodsService.findById = jest.fn().mockResolvedValue(makeMethod('TOSS'));

      await expect(service.confirmManual(REFUND_ID)).rejects.toThrow('MANUAL PENDING');
    });

    it('confirmManual: 카드 결제분이라도 MANUAL 행이면 받는다 (#1016 36번 PR 1)', async () => {
      const { service, chargesService, paymentMethodsService, stateTransitionService } = makeContext({
        method: makeMethod('TOSS'),
        pendingRefund: makeInsertedRefund({ execution: 'MANUAL' }),
      });
      chargesService.findById = jest.fn().mockResolvedValue(makeCharge());
      paymentMethodsService.findById = jest.fn().mockResolvedValue(makeMethod('TOSS'));

      await service.confirmManual(REFUND_ID);

      expect(stateTransitionService.transitionRefund).toHaveBeenCalledWith(
        REFUND_ID,
        'SUCCEEDED',
        expect.objectContaining({ reasonCode: 'MANUAL_CONFIRM' }),
        'PENDING',
        expect.anything(),
      );
    });

    it('confirmManual: 카드 AUTO PENDING 은 400 REFUND_NOT_MANUALLY_CONFIRMABLE', async () => {
      const { service, chargesService, paymentMethodsService } = makeContext({
        method: makeMethod('TOSS'),
        pendingRefund: makeInsertedRefund({ execution: 'AUTO' }),
      });
      chargesService.findById = jest.fn().mockResolvedValue(makeCharge());
      paymentMethodsService.findById = jest.fn().mockResolvedValue(makeMethod('TOSS'));

      const error = await service.confirmManual(REFUND_ID).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({ error: 'REFUND_NOT_MANUALLY_CONFIRMABLE' });
    });

    it('confirmManual: BANK_TRANSFER는 SUCCEEDED + REFUND_SUCCEEDED outbox 발행', async () => {
      const { service, chargesService, paymentMethodsService, stateTransitionService } = makeContext({
        method: makeMethod('BANK_TRANSFER'),
        pendingRefund: makeInsertedRefund({ execution: 'MANUAL' }),
      });
      chargesService.findById = jest.fn().mockResolvedValue(makeCharge());
      paymentMethodsService.findById = jest.fn().mockResolvedValue(makeMethod('BANK_TRANSFER'));

      await service.confirmManual(REFUND_ID);

      expect(stateTransitionService.transitionRefund).toHaveBeenCalledWith(
        REFUND_ID,
        'SUCCEEDED',
        expect.objectContaining({
          reasonCode: 'MANUAL_CONFIRM',
          outboxEvent: expect.objectContaining({
            eventType: 'gateway.refund.succeeded', // GatewayEventType.REFUND_SUCCEEDED
          }),
        }),
        'PENDING',
        expect.anything(), // tx — confirmManual now wraps in a transaction
      );
    });

    it('confirmManual: 환불 확정 트랜잭션 안에서 효성 영수증 맞추기 표식을 찍는다', async () => {
      const { service, chargesService, paymentMethodsService, cashReceiptsService, stateTransitionService } =
        makeContext({
          method: makeMethod('BANK_TRANSFER'),
          pendingRefund: makeInsertedRefund({ execution: 'MANUAL' }),
        });
      chargesService.findById = jest.fn().mockResolvedValue(makeCharge());
      paymentMethodsService.findById = jest.fn().mockResolvedValue(makeMethod('BANK_TRANSFER'));

      await service.confirmManual(REFUND_ID);

      const transitionTx = stateTransitionService.transitionRefund.mock.calls[0][4];
      expect(transitionTx).toBeDefined();
      expect(cashReceiptsService.markHyosungReconcile).toHaveBeenCalledWith(CHARGE_ID, transitionTx);
    });

    it('confirmManual: PENDING 아닌 환불은 거절', async () => {
      const { service } = makeContext({
        pendingRefund: { ...makeInsertedRefund(), status: 'SUCCEEDED' },
      });

      await expect(service.confirmManual(REFUND_ID)).rejects.toThrow('PENDING 상태가 아닙니다');
    });

    it('confirmManual: 존재하지 않는 환불 ID는 NotFoundException', async () => {
      const { service, db } = makeContext({});
      db.db.select = jest.fn().mockImplementation(() => ({
        from: () => ({
          where: () => ({
            limit: () => ({ then: (cb: any) => Promise.resolve(cb([])) }),
          }),
        }),
      }));

      await expect(service.confirmManual('nonexistent')).rejects.toThrow(NotFoundException);
    });
  });

  describe('P0.3: charge REFUNDED 전환 (환불 완료 후)', () => {
    describe('create() — provider SUCCEEDED', () => {
      it('전액 환불 완료 시 transitionCharge(SUCCEEDED → REFUNDED) 호출', async () => {
        const { service, stateTransitionService } = makeContext({
          charge: makeCharge({ amount: 10000 }),
          succeededRefundedAmount: 10000, // tx-2에서 SUCCEEDED 합계가 charge.amount 이상
        });

        await service.create({ chargeId: CHARGE_ID, amount: 10000 });

        expect(stateTransitionService.transitionCharge).toHaveBeenCalledWith(
          CHARGE_ID,
          'REFUNDED',
          expect.objectContaining({ reasonCode: 'FULLY_REFUNDED' }),
          'SUCCEEDED',
          expect.anything(),
        );
      });

      it('부분 환불 시 transitionCharge 호출하지 않음', async () => {
        const { service, stateTransitionService } = makeContext({
          charge: makeCharge({ amount: 10000 }),
          succeededRefundedAmount: 5000, // 5000 < 10000 → 부분 환불
        });

        await service.create({ chargeId: CHARGE_ID, amount: 5000 });

        expect(stateTransitionService.transitionCharge).not.toHaveBeenCalled();
      });

      it('provider FAILED 시 transitionCharge 호출하지 않음', async () => {
        const { service, stateTransitionService } = makeContext({
          providerResult: { status: 'FAILED', errorCode: 'CARD_DECLINED' },
          succeededRefundedAmount: 10000, // 값이 있어도 FAILED path에서는 체크 안 함
        });

        await service.create({ chargeId: CHARGE_ID, amount: 5000 });

        expect(stateTransitionService.transitionCharge).not.toHaveBeenCalled();
      });

      it('provider PENDING 시 transitionCharge 호출하지 않음', async () => {
        const { service, stateTransitionService } = makeContext({
          providerResult: { status: 'PENDING' },
          succeededRefundedAmount: 10000,
        });

        await service.create({ chargeId: CHARGE_ID, amount: 5000 });

        expect(stateTransitionService.transitionCharge).not.toHaveBeenCalled();
      });

      it('provider 예외 발생 시 transitionCharge 호출하지 않음', async () => {
        const { service, stateTransitionService } = makeContext({ succeededRefundedAmount: 10000 });
        const throwingProvider = { refund: jest.fn().mockRejectedValue(new Error('PG_TIMEOUT')) };
        jest.spyOn((service as any).providerRegistry, 'getProviderOrThrow').mockReturnValue(throwingProvider);

        await service.create({ chargeId: CHARGE_ID, amount: 5000 });

        expect(stateTransitionService.transitionCharge).not.toHaveBeenCalled();
      });
    });

    describe('confirmManual() — BANK_TRANSFER', () => {
      it('전액 환불 완료 시 transitionCharge(SUCCEEDED → REFUNDED) 호출', async () => {
        const { service, chargesService, paymentMethodsService, stateTransitionService } = makeContext({
          charge: makeCharge({ amount: 5000 }),
          method: makeMethod('BANK_TRANSFER'),
          pendingRefund: makeInsertedRefund({ amount: 5000, execution: 'MANUAL' }),
          succeededRefundedAmount: 5000, // 환불 후 SUCCEEDED 합계 = charge.amount
        });
        chargesService.findById = jest.fn().mockResolvedValue(makeCharge({ amount: 5000 }));
        paymentMethodsService.findById = jest.fn().mockResolvedValue(makeMethod('BANK_TRANSFER'));

        await service.confirmManual(REFUND_ID);

        expect(stateTransitionService.transitionCharge).toHaveBeenCalledWith(
          CHARGE_ID,
          'REFUNDED',
          expect.objectContaining({ reasonCode: 'FULLY_REFUNDED' }),
          'SUCCEEDED',
          expect.anything(),
        );
      });

      it('부분 환불 시 transitionCharge 호출하지 않음', async () => {
        const { service, chargesService, paymentMethodsService, stateTransitionService } = makeContext({
          charge: makeCharge({ amount: 10000 }),
          method: makeMethod('BANK_TRANSFER'),
          pendingRefund: makeInsertedRefund({ amount: 5000, execution: 'MANUAL' }),
          succeededRefundedAmount: 5000, // 5000 < 10000
        });
        chargesService.findById = jest.fn().mockResolvedValue(makeCharge({ amount: 10000 }));
        paymentMethodsService.findById = jest.fn().mockResolvedValue(makeMethod('BANK_TRANSFER'));

        await service.confirmManual(REFUND_ID);

        expect(stateTransitionService.transitionCharge).not.toHaveBeenCalled();
      });
    });
  });

  describe('createByIntent — 복합결제: 남은 금액으로 계획·검증한 뒤 외부 결제 먼저, 포인트 마지막', () => {
    type LegOutcome = Refund['status'] | 'THROW';
    type ChargeSpec = { id: string; amount: number; type: string };

    /**
     * charge 여럿을 가진 intent. create() 는 charge 별 결과(outcome)를 돌려주는 가짜로 바꾼다 —
     * 여기서 보는 것은 «무엇을 어떤 순서로 얼마씩 부르는가»이고, create() 자체의 계약은 위 블록들이 지킨다.
     */
    function makeMultiChargeContext(opts: {
      charges: ChargeSpec[];
      refunded?: Record<string, number>; // charge 별 SUCCEEDED+PENDING 환불 합
      outcomes?: Record<string, LegOutcome>;
    }) {
      const ctx = makeContext({
        refundableCharges: opts.charges.map((c) =>
          makeCharge({ id: c.id, amount: c.amount, paymentMethodId: `pm-${c.id}` }),
        ),
      });
      ctx.paymentMethodsService.findById.mockImplementation(async (pmId: string) => {
        const c = opts.charges.find((x) => `pm-${x.id}` === pmId);
        return c ? { id: pmId, type: c.type, providerData: {} } : null;
      });
      const refundedTotals = jest
        .spyOn(ctx.service as any, 'getActiveRefundedTotalsByCharge')
        .mockResolvedValue(new Map(Object.entries(opts.refunded ?? {})));

      const calls: Array<{ chargeId: string; amount: number }> = [];
      const executions: Record<string, string> = {};
      const createSpy = jest.spyOn(ctx.service, 'create').mockImplementation(async (dto, options) => {
        calls.push({ chargeId: dto.chargeId, amount: dto.amount });
        executions[dto.chargeId] = options?.execution ?? 'AUTO';
        const outcome = opts.outcomes?.[dto.chargeId] ?? 'SUCCEEDED';
        if (outcome === 'THROW') throw new Error(`boom:${dto.chargeId}`);
        const row: Refund = {
          id: `rf-${dto.chargeId}`,
          chargeId: dto.chargeId,
          intentId: INTENT_ID,
          amount: dto.amount,
          currency: 'KRW',
          status: outcome,
          reasonCode: null,
          reasonMessage: null,
          providerRefundId: null,
          execution: options?.execution ?? 'AUTO',
          kind: dto.kind ?? null,
          failureCode: null,
          failureRetryable: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        return row;
      });
      const errorLog = jest.spyOn((ctx.service as any).logger, 'error').mockImplementation(() => undefined);
      return { ...ctx, calls, executions, createSpy, errorLog, refundedTotals };
    }

    function manualReconcileLog(errorLog: jest.SpyInstance): string | undefined {
      const call = errorLog.mock.calls.find((c) => String(c[0]).includes('수동 대사'));
      return call ? String(call[0]) : undefined;
    }

    async function catchResponse(p: Promise<unknown>): Promise<Record<string, unknown>> {
      try {
        await p;
      } catch (e) {
        expect(e).toBeInstanceOf(BadRequestException);
        return (e as BadRequestException).getResponse() as Record<string, unknown>;
      }
      throw new Error('expected rejection');
    }

    // createdAt 순서: 포인트가 먼저 생긴다(실제 checkout 순서). 실행 순서는 그와 무관하게 외부 결제가 먼저다.
    const POINTS_THEN_CARD: ChargeSpec[] = [
      { id: 'P1', amount: 3000, type: 'POINTS' },
      { id: 'C1', amount: 7000, type: 'TOSS' },
    ];

    it('전액: 카드를 먼저, 포인트를 마지막에 — 비례 분할, 합 = 요청액', async () => {
      const { service, calls } = makeMultiChargeContext({ charges: POINTS_THEN_CARD });

      const result = await service.createByIntent(INTENT_ID, { amount: 10000 });

      expect(calls).toEqual([
        { chargeId: 'C1', amount: 7000 },
        { chargeId: 'P1', amount: 3000 },
      ]);
      expect(result.map((r) => r.id)).toEqual(['rf-C1', 'rf-P1']);
    });

    it('앞선 비례 부분환불 뒤의 부분환불은 «남은 금액»으로 나눈다 (옛 원금 분할과 같은 결과)', async () => {
      // 앞서 3000 을 비례(포인트 900 / 카드 2100)로 환불 → 남은 2100 / 4900
      const { service, calls, refundedTotals } = makeMultiChargeContext({
        charges: POINTS_THEN_CARD,
        refunded: { P1: 900, C1: 2100 },
      });

      await service.createByIntent(INTENT_ID, { amount: 3000 });

      expect(refundedTotals).toHaveBeenCalledWith(['P1', 'C1']);
      expect(calls).toEqual([
        { chargeId: 'C1', amount: 2100 },
        { chargeId: 'P1', amount: 900 },
      ]);
    });

    it('관리자가 카드 charge 만 따로 환불한 뒤: 각 leg 의 몫이 그 leg 의 남은 금액을 넘지 않는다', async () => {
      // 남은: 포인트 3000, 카드 2000. 옛 원금 분할이면 카드 몫 2800 > 2000 → 포인트가 나간 뒤 400.
      const { service, calls } = makeMultiChargeContext({ charges: POINTS_THEN_CARD, refunded: { C1: 5000 } });

      await service.createByIntent(INTENT_ID, { amount: 4000 });

      expect(calls).toEqual([
        { chargeId: 'C1', amount: 1600 },
        { chargeId: 'P1', amount: 2400 },
      ]);
    });

    it('남은 금액 합보다 큰 요청은 돈을 움직이기 전에 REFUND_AMOUNT_EXCEEDS_TOTAL', async () => {
      const { service, createSpy, provider } = makeMultiChargeContext({
        charges: POINTS_THEN_CARD,
        refunded: { C1: 5000 },
      });

      const response = await catchResponse(service.createByIntent(INTENT_ID, { amount: 6000 }));

      expect(response.error).toBe('REFUND_AMOUNT_EXCEEDS_TOTAL');
      expect(String(response.detail)).toContain('5000');
      expect(createSpy).not.toHaveBeenCalled();
      expect(provider.refund).not.toHaveBeenCalled();
    });

    it('남은 금액이 0 인 charge 는 계획에서 빠진다', async () => {
      const { service, calls } = makeMultiChargeContext({ charges: POINTS_THEN_CARD, refunded: { C1: 7000 } });

      await service.createByIntent(INTENT_ID, { amount: 3000 });

      expect(calls).toEqual([{ chargeId: 'P1', amount: 3000 }]);
    });

    it('카드가 FAILED 면 포인트는 부르지 않고 [FAILED 카드 행] 만 돌려준다', async () => {
      const { service, calls, errorLog } = makeMultiChargeContext({
        charges: POINTS_THEN_CARD,
        outcomes: { C1: 'FAILED' },
      });

      const result = await service.createByIntent(INTENT_ID, { amount: 10000 });

      expect(calls).toEqual([{ chargeId: 'C1', amount: 7000 }]);
      expect(result.map((r) => [r.id, r.status])).toEqual([['rf-C1', 'FAILED']]);
      // 아무 돈도 안 나갔다 — 수동 대사 대상이 아니다
      expect(manualReconcileLog(errorLog)).toBeUndefined();
    });

    it('카드 SUCCEEDED 뒤 포인트 FAILED → 두 행을 돌려주고 수동 대사 error 로그', async () => {
      const { service, errorLog } = makeMultiChargeContext({
        charges: POINTS_THEN_CARD,
        outcomes: { P1: 'FAILED' },
      });

      const result = await service.createByIntent(INTENT_ID, { amount: 10000 });

      expect(result.map((r) => [r.id, r.status])).toEqual([
        ['rf-C1', 'SUCCEEDED'],
        ['rf-P1', 'FAILED'],
      ]);
      const message = manualReconcileLog(errorLog);
      expect(message).toContain(INTENT_ID);
      expect(message).toContain('rf-C1:7000:SUCCEEDED');
      expect(message).toContain('P1');
    });

    it('앞 leg 가 나간 뒤 다음 leg 가 throw → 다시 던지고, 나간 leg 를 error 로그에 남긴다', async () => {
      const { service, errorLog } = makeMultiChargeContext({
        charges: POINTS_THEN_CARD,
        outcomes: { P1: 'THROW' },
      });

      await expect(service.createByIntent(INTENT_ID, { amount: 10000 })).rejects.toThrow('boom:P1');

      const message = manualReconcileLog(errorLog);
      expect(message).toContain('rf-C1:7000:SUCCEEDED');
      expect(message).toContain('boom:P1');
    });

    it('첫 leg 가 throw 하면 그대로 다시 던지고 뒤 leg 는 부르지 않는다', async () => {
      const { service, calls, errorLog } = makeMultiChargeContext({
        charges: POINTS_THEN_CARD,
        outcomes: { C1: 'THROW' },
      });

      await expect(service.createByIntent(INTENT_ID, { amount: 10000 })).rejects.toThrow('boom:C1');
      expect(calls).toEqual([{ chargeId: 'C1', amount: 7000 }]);
      expect(manualReconcileLog(errorLog)).toBeUndefined();
    });

    it('무통장 PENDING 은 나간 것으로 보고 포인트로 이어 간다', async () => {
      const { service, calls } = makeMultiChargeContext({
        charges: [
          { id: 'P1', amount: 3000, type: 'POINTS' },
          { id: 'B1', amount: 7000, type: 'BANK_TRANSFER' },
        ],
        outcomes: { B1: 'PENDING' },
      });

      const result = await service.createByIntent(INTENT_ID, { amount: 10000 });

      expect(calls.map((c) => c.chargeId)).toEqual(['B1', 'P1']);
      expect(result.map((r) => r.status)).toEqual(['PENDING', 'SUCCEEDED']);
    });

    it('효성 CMS leg 가 계획에 있으면 어떤 환불도 하기 전에 400 REFUND_NOT_AUTOMATABLE', async () => {
      const { service, createSpy } = makeMultiChargeContext({
        charges: [
          { id: 'P1', amount: 3000, type: 'POINTS' },
          { id: 'M1', amount: 7000, type: 'CMS_BATCH' },
        ],
      });

      const response = await catchResponse(service.createByIntent(INTENT_ID, { amount: 10000 }));

      expect(response.error).toBe('REFUND_NOT_AUTOMATABLE');
      expect(String(response.detail)).toContain('CMS_BATCH');
      expect(createSpy).not.toHaveBeenCalled();
    });

    it('효성 CMS 단독 결제도 FAILED 행을 만들지 않고 400 REFUND_NOT_AUTOMATABLE', async () => {
      const { service, createSpy } = makeMultiChargeContext({
        charges: [{ id: 'M1', amount: 10000, type: 'CMS_BATCH' }],
      });

      const response = await catchResponse(service.createByIntent(INTENT_ID, { amount: 10000 }));

      expect(response.error).toBe('REFUND_NOT_AUTOMATABLE');
      expect(createSpy).not.toHaveBeenCalled();
    });

    it('REFUND_NOT_AUTOMATABLE 은 retryable=false, REFUND_AMOUNT_EXCEEDS_TOTAL 은 retryable=true', async () => {
      const cms = makeMultiChargeContext({ charges: [{ id: 'M1', amount: 10000, type: 'CMS_BATCH' }] });
      expect((await catchResponse(cms.service.createByIntent(INTENT_ID, { amount: 10000 }))).retryable).toBe(false);

      const over = makeMultiChargeContext({ charges: POINTS_THEN_CARD });
      const response = await catchResponse(over.service.createByIntent(INTENT_ID, { amount: 10001 }));
      expect(response.error).toBe('REFUND_AMOUNT_EXCEEDS_TOTAL');
      expect(response.retryable).toBe(true);
    });

    it('몫이 0 인 leg 는 부르지 않는다', async () => {
      const { service, calls } = makeMultiChargeContext({ charges: POINTS_THEN_CARD });

      await service.createByIntent(INTENT_ID, { amount: 1 });

      expect(calls).toEqual([{ chargeId: 'C1', amount: 1 }]);
    });

    it('반올림이 마지막 leg 의 남은 금액을 넘기면 넘친 만큼 앞 leg 로 옮긴다 (4-way)', async () => {
      // 남은 [2,2,2,1], 요청 5 → Math.round 몫 [1,1,1] + 마지막 2 > 1
      const { service, calls } = makeMultiChargeContext({
        charges: [
          { id: 'A', amount: 2, type: 'TOSS' },
          { id: 'B', amount: 2, type: 'TOSS' },
          { id: 'C', amount: 2, type: 'TOSS' },
          { id: 'D', amount: 1, type: 'TOSS' },
        ],
      });

      await service.createByIntent(INTENT_ID, { amount: 5 });

      expect(calls).toEqual([
        { chargeId: 'A', amount: 2 },
        { chargeId: 'B', amount: 1 },
        { chargeId: 'C', amount: 1 },
        { chargeId: 'D', amount: 1 },
      ]);
    });

    it('MANUAL: 카드 몫은 MANUAL, 포인트 몫은 AUTO — 순서·분할은 AUTO 와 같다', async () => {
      const { service, calls, executions } = makeMultiChargeContext({ charges: POINTS_THEN_CARD });

      await service.createByIntent(INTENT_ID, { amount: 10000, execution: 'MANUAL' });

      expect(calls).toEqual([
        { chargeId: 'C1', amount: 7000 },
        { chargeId: 'P1', amount: 3000 },
      ]);
      expect(executions).toEqual({ C1: 'MANUAL', P1: 'AUTO' });
    });

    it('MANUAL 은 자동 환불 못 하는 수단(효성 CMS)도 받는다 — REFUND_NOT_AUTOMATABLE 로 막지 않는다', async () => {
      const { service, calls, executions } = makeMultiChargeContext({
        charges: [
          { id: 'P1', amount: 3000, type: 'POINTS' },
          { id: 'M1', amount: 7000, type: 'CMS_BATCH' },
        ],
      });

      await service.createByIntent(INTENT_ID, { amount: 10000, execution: 'MANUAL' });

      expect(calls.map((c) => c.chargeId)).toEqual(['M1', 'P1']);
      expect(executions).toEqual({ M1: 'MANUAL', P1: 'AUTO' });
    });

    it('execution 없으면 전부 AUTO(지금과 같다)', async () => {
      const { service, executions } = makeMultiChargeContext({ charges: POINTS_THEN_CARD });

      await service.createByIntent(INTENT_ID, { amount: 10000 });

      expect(executions).toEqual({ C1: 'AUTO', P1: 'AUTO' });
    });
  });

  describe('splitRefundOverRemaining', () => {
    const legs = (...remaining: number[]) => remaining.map((r) => ({ remaining: r }));

    it('남은 금액 비례 + Math.round, 마지막 leg 가 나머지를 흡수한다 (기존 정책)', () => {
      expect(splitRefundOverRemaining(legs(3000, 7000), 10000)).toEqual([3000, 7000]);
      expect(splitRefundOverRemaining(legs(3000, 7000), 3333)).toEqual([1000, 2333]);
      expect(splitRefundOverRemaining(legs(1, 1, 1), 2)).toEqual([1, 1, 0]);
    });

    it('마지막 몫이 남은 금액을 넘으면 잘라서 앞에서부터 여유 있는 leg 로 옮긴다', () => {
      expect(splitRefundOverRemaining(legs(2, 2, 2, 1), 5)).toEqual([2, 1, 1, 1]);
    });

    it('마지막 몫이 음수가 되면 0 으로 자르고 뒤에서부터 덜어낸다', () => {
      // Math.round(0.5)=1 이 세 번 → 마지막 = 2 - 3 = -1. 옛 코드는 이 leg 를 건너뛰고 3 을 환불했다(과환불).
      expect(splitRefundOverRemaining(legs(1, 1, 1, 1), 2)).toEqual([1, 1, 0, 0]);
    });

    it('어떤 입력에서도 합 = 요청액, 0 ≤ 몫 ≤ 남은 금액', () => {
      const violations: string[] = [];
      for (let a = 1; a <= 6; a++)
        for (let b = 1; b <= 6; b++)
          for (let c = 1; c <= 6; c++)
            for (let d = 1; d <= 6; d++) {
              const rem = [a, b, c, d];
              const total = a + b + c + d;
              for (let amount = 0; amount <= total; amount++) {
                const shares = splitRefundOverRemaining(legs(...rem), amount);
                const sum = shares.reduce((s, x) => s + x, 0);
                if (sum !== amount || shares.some((s, i) => s < 0 || s > rem[i] || !Number.isInteger(s))) {
                  violations.push(`${JSON.stringify(rem)} ${amount} → ${JSON.stringify(shares)}`);
                }
              }
            }
      expect(violations).toEqual([]);
    });
  });
});

describe('RefundsService.changeKind — 관리자가 종류를 고친다 (#1016 40번)', () => {
  /**
   * `ambiguous` = 「응답 끊긴 환불」 조건(`ambiguousWhere`)에 이 행이 걸리는가. 목 DB 는 SQL 을 평가하지 못하니 그 질의의
   * 결과를 테스트가 정한다 — 첫 select(…for('update')) 는 행 잠금, 그 밖의 select(…limit) 는 이 조건 질의다.
   */
  function setup(
    row: { status: string; kind: string | null; execution?: 'AUTO' | 'MANUAL'; failureCode?: string | null } | null,
    { ambiguous = false }: { ambiguous?: boolean } = {},
  ) {
    const updates: Array<Record<string, unknown>> = [];
    const inserts: Array<Record<string, unknown>> = [];
    const stored = row ? { id: REFUND_ID, execution: 'AUTO', failureCode: null, ...row } : null;
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({
            for: () => ({ limit: () => Promise.resolve(stored ? [stored] : []) }),
            limit: () => Promise.resolve(ambiguous && stored ? [{ id: stored.id }] : []),
          }),
        }),
      }),
      update: () => ({
        set: (v: Record<string, unknown>) => ({
          where: () => ({
            returning: () => {
              updates.push(v);
              return Promise.resolve([{ ...stored, ...v }]);
            },
          }),
        }),
      }),
      insert: () => ({
        values: (v: Record<string, unknown>) => {
          inserts.push(v);
          return Promise.resolve();
        },
      }),
    };
    const db = { db: { transaction: jest.fn().mockImplementation(async (fn: (t: unknown) => unknown) => fn(tx)) } };
    const service = new RefundsService(db as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    return { service, updates, inserts };
  }

  it('ITEM_CANCEL → PRICE_ADJUSTMENT: 행을 바꾸고 이력에 fromKind/toKind 와 사람을 남긴다', async () => {
    const { service, updates, inserts } = setup({ status: 'SUCCEEDED', kind: 'ITEM_CANCEL' });
    const out = await service.changeKind(REFUND_ID, 'PRICE_ADJUSTMENT', 'admin-7');
    expect(updates).toEqual([expect.objectContaining({ kind: 'PRICE_ADJUSTMENT' })]);
    expect(out.kind).toBe('PRICE_ADJUSTMENT');
    expect(inserts).toEqual([
      expect.objectContaining({
        entityType: 'REFUND',
        entityId: REFUND_ID,
        previousStatus: 'SUCCEEDED',
        newStatus: 'SUCCEEDED',
        reasonCode: 'KIND_CHANGED',
        triggeredByType: 'ADMIN',
        triggeredById: 'admin-7',
        payload: { fromKind: 'ITEM_CANCEL', toKind: 'PRICE_ADJUSTMENT' },
        correlationId: expect.stringMatching(new RegExp(`^kind-change:${REFUND_ID}:\\d+$`)),
      }),
    ]);
  });

  it('RETURN → null(비우기)도 허용하고 기록한다', async () => {
    const { service, updates, inserts } = setup({ status: 'FAILED', kind: 'RETURN' });
    await service.changeKind(REFUND_ID, null, 'admin-7');
    expect(updates).toEqual([expect.objectContaining({ kind: null })]);
    expect(inserts[0]).toMatchObject({ payload: { fromKind: 'RETURN', toKind: null }, previousStatus: 'FAILED' });
  });

  it('같은 값이면 아무것도 쓰지 않는다 — PG 로 다시 나갈 수 있는 행(AUTO PENDING)이어도 거절하지 않는다', async () => {
    const { service, updates, inserts } = setup({ status: 'PENDING', kind: 'RETURN', execution: 'AUTO' });
    const out = await service.changeKind(REFUND_ID, 'RETURN', 'admin-7');
    expect(out.kind).toBe('RETURN');
    expect(updates).toHaveLength(0);
    expect(inserts).toHaveLength(0);
  });

  describe('PG 로 다시 나갈 수 있는 행은 409 — 같은 토스 키로 사유가 달라지면 안 된다(스펙 §5.1)', () => {
    it('AUTO PENDING(멈추면 refund-stuck-resend 가 다시 보낸다) → 409, 쓰지 않는다', async () => {
      const { service, updates, inserts } = setup({ status: 'PENDING', kind: 'ITEM_CANCEL', execution: 'AUTO' });
      const err = await service.changeKind(REFUND_ID, 'RETURN', 'admin-7').catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect((err as ConflictException).getStatus()).toBe(409);
      expect((err as ConflictException).getResponse()).toMatchObject({
        message: expect.stringContaining('PG 결과가 확정된 뒤 종류를 고칠 수 있습니다'),
      });
      expect(updates).toHaveLength(0);
      expect(inserts).toHaveLength(0);
    });

    it('응답 끊긴 FAILED(ambiguousWhere 에 걸림 — 요청 경로가 같은 키로 되살린다) → 409, 쓰지 않는다', async () => {
      const { service, updates, inserts } = setup(
        { status: 'FAILED', kind: null, execution: 'AUTO', failureCode: 'PROVIDER_EXCEPTION' },
        { ambiguous: true },
      );
      await expect(service.changeKind(REFUND_ID, 'RETURN', 'admin-7')).rejects.toBeInstanceOf(ConflictException);
      expect(updates).toHaveLength(0);
      expect(inserts).toHaveLength(0);
    });

    it('MANUAL PENDING(PG 를 부르지 않는다) → 허용', async () => {
      const { service, updates, inserts } = setup({ status: 'PENDING', kind: null, execution: 'MANUAL' });
      const out = await service.changeKind(REFUND_ID, 'RETURN', 'admin-7');
      expect(out.kind).toBe('RETURN');
      expect(updates).toHaveLength(1);
      expect(inserts).toHaveLength(1);
    });

    it('SUCCEEDED(PG 결과 확정) → 허용', async () => {
      const { service, updates } = setup({ status: 'SUCCEEDED', kind: null, execution: 'AUTO' });
      await service.changeKind(REFUND_ID, 'PAYMENT_ERROR', 'admin-7');
      expect(updates).toEqual([expect.objectContaining({ kind: 'PAYMENT_ERROR' })]);
    });

    it('다시 나가지 않는 FAILED(ambiguousWhere 에 안 걸림 — 영구 실패·14일 지남 등) → 허용', async () => {
      const { service, updates } = setup(
        { status: 'FAILED', kind: null, execution: 'AUTO', failureCode: 'REFUND_FAILED' },
        { ambiguous: false },
      );
      await service.changeKind(REFUND_ID, 'RETURN', 'admin-7');
      expect(updates).toHaveLength(1);
    });
  });

  it('없는 id 는 NotFoundException', async () => {
    const { service } = setup(null);
    await expect(service.changeKind('nope', 'RETURN', 'a')).rejects.toBeInstanceOf(NotFoundException);
  });
});
