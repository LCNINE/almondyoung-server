import { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { HyosungCashReceiptManager } from './hyosung-cash-receipt.manager';
import { cashReceipts, charges, cmsMembers, cmsWithdrawals, paymentIntents, refunds } from '../../schema';
import { CmsApiResult, HyosungCashReceipt } from '../../cms/cms-api.client';
import { BadGatewayException, ConflictException, HttpException } from '@nestjs/common';
import { CashReceiptsAdminController } from '../../admin/cash-receipts-admin.controller';

const WITHDRAWAL_ID = '44444444-4444-4444-8444-444444444444';
const CHARGE_ID = '22222222-2222-4222-8222-222222222222';
const INTENT_ID = '11111111-1111-4111-8111-111111111111';
const CAPTURE_ID = '55555555-5555-4555-8555-555555555555';
const DAY_MS = 24 * 60 * 60 * 1000;

type ReceiptRow = Record<string, unknown> & { id: string; status: string };
type CmsResult = CmsApiResult<{ cashReceipt: HyosungCashReceipt }>;

function issued(cashReceiptId = 'x', purpose = '현금(소득공제)'): CmsResult {
  return {
    ok: true,
    data: {
      cashReceipt: {
        cashReceiptId,
        status: '발급 완료',
        receiptApprovalNumber: 'A123',
        receiptPurpose: purpose,
        result: { flag: 'Y' },
      },
    },
  };
}

function canceledResult(cashReceiptId: string): CmsResult {
  return {
    ok: true,
    data: {
      cashReceipt: {
        cashReceiptId,
        status: '취소 완료',
        receiptApprovalNumber: 'A123',
        cancel: { approvalNumber: 'C123', reason: '현금결제취소' },
      },
    },
  };
}

const unavailable: CmsResult = { ok: false, error: { code: 'CMS_NETWORK_ERROR', message: 'timeout' }, statusCode: 503 };
const notFound: CmsResult = { ok: false, error: { code: '404', message: 'not found' }, statusCode: 404 };
const rejected: CmsResult = { ok: false, error: { code: 'INVALID', message: 'bad number' }, statusCode: 400 };

/**
 * 테이블별로 행을 돌려주는 가짜 db. where 는 SQL 로 그려 바인딩 값만 본다 — 환불·살아 있는 영수증은 chargeId 가 그 값에 든 행만 준다.
 * cash_receipts: 정렬 조회(.orderBy)는 PENDING 행, 그 밖은 matchReceipts 가 고른 행이고 잠금 조회(.for)는 그중 마지막 행.
 * charges: 한 건 조회(.limit)는 출금 charge, 그 밖은 CAPTURE 목록. cms_withdrawals: 잠금 조회는 출금, 그 밖은 줍기 쪽(sweepPages).
 * 줍기 쪽을 주지 않으면 출금 하나를 주되, 조건이 결제(intent_id) 단위 효성 행 없음을 말하고 그런 행이 있으면 빈 쪽이다.
 * update 는 마지막으로 잠근 행에 반영된다.
 */
function makeContext(
  opts: {
    member?: { cashReceiptNumber: string | null } | null;
    withdrawalStatus?: string;
    intentStatus?: string;
    chargeAmount?: number;
    succeededRefunds?: number[];
    refundRows?: Array<{ chargeId: string; amount: number }>;
    captures?: Array<Record<string, unknown>>;
    receipts?: ReceiptRow[];
    insertError?: Error;
    sweepPages?: Array<Array<{ id: string }>>;
    withdrawalCharge?: Record<string, unknown>;
  } = {},
) {
  const receipts: ReceiptRow[] = opts.receipts ?? [];
  let locked: ReceiptRow | undefined;
  const updates: Array<Record<string, unknown>> = [];
  const dialect = new PgDialect();
  const sweepPages = opts.sweepPages ? [...opts.sweepPages] : undefined;

  const withdrawal = {
    id: WITHDRAWAL_ID,
    cmsMemberId: 'm-1',
    chargeId: CHARGE_ID,
    intentId: INTENT_ID,
    amount: opts.chargeAmount ?? 4990,
    status: opts.withdrawalStatus ?? 'SUCCEEDED',
  };
  const withdrawalCharge = {
    id: CHARGE_ID,
    intentId: INTENT_ID,
    operation: 'AUTHORIZE',
    requestPayload: null,
    amount: opts.chargeAmount ?? 4990,
    ...opts.withdrawalCharge,
  };
  const refundRows =
    opts.refundRows ?? (opts.succeededRefunds ?? []).map((amount) => ({ chargeId: CHARGE_ID, amount }));
  const member = opts.member === undefined ? { cmsMemberId: 'm-1', cashReceiptNumber: '01012345678' } : opts.member;

  // id 로 고르면 그 행, 아니면 바인딩된 상태(없으면 PENDING·ISSUED)·charge·발급처·확인 사유로 고른다
  const matchReceipts = (params: unknown[]): ReceiptRow[] => {
    const named = ['PENDING', 'ISSUED', 'CANCELED', 'FAILED'].filter((s) => params.includes(s));
    const statuses = named.length > 0 ? named : ['PENDING', 'ISSUED'];

    return receipts.filter(
      (r) =>
        params.includes(r.id) ||
        (statuses.includes(r.status) &&
          params.includes(r.chargeId) &&
          (!params.includes('HYOSUNG_CMS') || r.provider === 'HYOSUNG_CMS') &&
          (!params.includes('REISSUE_PENDING') || r.attentionReason === 'REISSUE_PENDING')),
    );
  };

  type Mode = { locked: boolean; ordered: boolean; limited: boolean; params: unknown[]; text: string };
  const rowsFor = (table: unknown, mode: Mode): unknown[] => {
    if (table === cmsWithdrawals) {
      if (mode.locked) return [withdrawal];
      if (sweepPages) return sweepPages.shift() ?? [];

      const byIntent = mode.text.includes('"cash_receipts"."intent_id" = "cms_withdrawals"."intent_id"');
      const hasHyosungRow = receipts.some((r) => r.provider === 'HYOSUNG_CMS' && r.intentId === withdrawal.intentId);

      return byIntent && hasHyosungRow ? [] : [withdrawal];
    }
    if (table === charges) return mode.limited ? [withdrawalCharge] : (opts.captures ?? []);
    if (table === paymentIntents)
      return [{ id: INTENT_ID, userId: 'user-1', status: opts.intentStatus ?? 'SUCCEEDED' }];
    if (table === cmsMembers) return member ? [member] : [];
    if (table === refunds) return refundRows.filter((r) => mode.params.includes(r.chargeId));
    if (table === cashReceipts) {
      if (mode.ordered && !mode.locked) {
        return receipts.filter((r) => r.status === 'PENDING').map((r) => ({ ...r }));
      }

      const matched = matchReceipts(mode.params);
      if (mode.locked) {
        locked = matched[matched.length - 1];

        return locked ? [{ ...locked }] : [];
      }

      return matched.map((r) => ({ ...r }));
    }

    return [];
  };

  const query = (table: unknown) => {
    const mode: Mode = { locked: false, ordered: false, limited: false, params: [], text: '' };
    const builder = {
      innerJoin: () => builder,
      where: (cond: SQL | undefined) => {
        const rendered = cond ? dialect.sqlToQuery(cond) : { sql: '', params: [] };
        mode.params = rendered.params;
        mode.text = rendered.sql;

        return builder;
      },
      orderBy: () => {
        mode.ordered = true;

        return builder;
      },
      limit: () => {
        mode.limited = true;

        return builder;
      },
      for: () => {
        mode.locked = true;

        return builder;
      },
      then: (resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve(rowsFor(table, mode)).then(resolve, reject),
    };

    return builder;
  };

  const tx = {
    select: jest.fn().mockImplementation(() => ({ from: (table: unknown) => query(table) })),
    insert: jest.fn().mockImplementation(() => ({
      values: (vals: Record<string, unknown> & { id: string; status: string }) => {
        if (opts.insertError) return Promise.reject(opts.insertError);
        receipts.push({ attemptCount: 0, lastAttemptAt: null, attentionReason: null, createdAt: new Date(), ...vals });

        return Promise.resolve();
      },
    })),
    update: jest.fn().mockImplementation(() => ({
      set: (vals: Record<string, unknown>) => ({
        where: (cond: SQL | undefined) => ({
          then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
            updates.push(vals);
            if (locked) Object.assign(locked, vals);

            return Promise.resolve(undefined).then(resolve, reject);
          },
          // 보내기 전 차지: 그 id 의 PENDING 행이고 그 행을 대신하는 행이 없을 때만 돌려준다
          returning: () => {
            const params = cond ? dialect.sqlToQuery(cond).params : [];
            const row = receipts.find((r) => params.includes(r.id));
            const replaced = receipts.some((r) => row && r.replacesReceiptId === row.id);
            if (!row || row.status !== 'PENDING' || replaced) return Promise.resolve([]);

            Object.assign(row, vals);

            return Promise.resolve([{ id: row.id }]);
          },
        }),
      }),
    })),
  };
  const dbService = {
    db: tx,
    run: (fn: (t: unknown) => Promise<unknown>) => fn(tx),
  };
  const cms = {
    issueCashReceipt: jest.fn<Promise<CmsResult>, [Record<string, unknown>]>().mockResolvedValue(issued()),
    getCashReceipt: jest.fn<Promise<CmsResult>, [string]>().mockResolvedValue(notFound),
    cancelCashReceipt: jest
      .fn<Promise<CmsResult>, [string, string]>()
      .mockImplementation((id) => Promise.resolve(canceledResult(id))),
  };

  // 테스트 대역은 필요한 메서드만 갖는다 — 생성자 타입과 맞추려 unknown 을 거친다
  const manager = new HyosungCashReceiptManager(
    dbService as unknown as ConstructorParameters<typeof HyosungCashReceiptManager>[0],
    cms as unknown as ConstructorParameters<typeof HyosungCashReceiptManager>[1],
  );

  return { manager, cms, receipts, updates, tx };
}

function pendingRow(overrides: Record<string, unknown> = {}): ReceiptRow {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    chargeId: CHARGE_ID,
    provider: 'HYOSUNG_CMS',
    providerReceiptId: '20261209333333333333',
    customerIdentityNumber: '01012345678',
    type: '소득공제',
    amount: 4990,
    supplyAmount: 4536,
    vatAmount: 454,
    status: 'PENDING',
    attemptCount: 1,
    lastAttemptAt: new Date(Date.now() - 60 * 60 * 1000),
    attentionReason: null,
    createdAt: new Date(Date.now() - 60 * 60 * 1000),
    ...overrides,
  };
}

function issuedRow(overrides: Record<string, unknown> = {}): ReceiptRow {
  return pendingRow({
    status: 'ISSUED',
    intentId: INTENT_ID,
    userId: 'user-1',
    currency: 'KRW',
    receiptKey: 'A123',
    requestPayload: null,
    responsePayload: null,
    ...overrides,
  });
}

const OLD_RECEIPT_ID = '20261209333333333333';

describe('HyosungCashReceiptManager', () => {
  const ORIGINAL = process.env.HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED;

  beforeEach(() => {
    process.env.HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED = 'true';
  });

  afterAll(() => {
    process.env.HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED = ORIGINAL;
  });

  describe('issueForWithdrawal', () => {
    it('issues and settles ISSUED', async () => {
      const { manager, cms, receipts } = makeContext();

      await manager.issueForWithdrawal(WITHDRAWAL_ID);

      expect(cms.issueCashReceipt).toHaveBeenCalledTimes(1);
      const sent = cms.issueCashReceipt.mock.calls[0][0];
      expect(sent).toEqual({
        cashReceiptId: receipts[0].providerReceiptId,
        receiptNumber: '01012345678',
        supplyAmount: 4536,
        vatAmount: 454,
        serviceAmount: 0,
        totalAmount: 4990,
      });
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({
        provider: 'HYOSUNG_CMS',
        status: 'ISSUED',
        amount: 4990,
        supplyAmount: 4536,
        vatAmount: 454,
        currency: 'KRW',
        chargeId: CHARGE_ID,
        intentId: INTENT_ID,
        userId: 'user-1',
        type: '소득공제',
        receiptKey: 'A123',
      });
      expect(String(receipts[0].providerReceiptId)).toHaveLength(20);
      expect(receipts[0].issuedAt).toBeInstanceOf(Date);
    });

    it('issues the amount left after succeeded refunds', async () => {
      const { manager, cms, receipts } = makeContext({ chargeAmount: 10000, succeededRefunds: [4500] });

      await manager.issueForWithdrawal(WITHDRAWAL_ID);

      expect(cms.issueCashReceipt.mock.calls[0][0]).toMatchObject({ totalAmount: 5500, vatAmount: 500 });
      expect(receipts[0].amount).toBe(5500);
    });

    it('nothing left after refunds → no row, no call', async () => {
      const { manager, cms, receipts } = makeContext({ succeededRefunds: [4990] });

      await manager.issueForWithdrawal(WITHDRAWAL_ID);

      expect(receipts).toHaveLength(0);
      expect(cms.issueCashReceipt).not.toHaveBeenCalled();
    });

    it('no number → no row, no call', async () => {
      const { manager, cms, receipts } = makeContext({ member: { cashReceiptNumber: null } });

      await manager.issueForWithdrawal(WITHDRAWAL_ID);

      expect(receipts).toHaveLength(0);
      expect(cms.issueCashReceipt).not.toHaveBeenCalled();
    });

    it('switch off → no row, no call', async () => {
      process.env.HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED = 'false';
      const { manager, cms, receipts, tx } = makeContext();

      await manager.issueForWithdrawal(WITHDRAWAL_ID);

      expect(receipts).toHaveLength(0);
      expect(cms.issueCashReceipt).not.toHaveBeenCalled();
      expect(tx.select).not.toHaveBeenCalled();
    });

    it('withdrawal not succeeded or intent canceled → no row, no call', async () => {
      const notSettled = makeContext({ withdrawalStatus: 'PROCESSING' });
      const canceled = makeContext({ intentStatus: 'CANCELED' });

      await notSettled.manager.issueForWithdrawal(WITHDRAWAL_ID);
      await canceled.manager.issueForWithdrawal(WITHDRAWAL_ID);

      expect(notSettled.receipts).toHaveLength(0);
      expect(canceled.receipts).toHaveLength(0);
      expect(notSettled.cms.issueCashReceipt).not.toHaveBeenCalled();
      expect(canceled.cms.issueCashReceipt).not.toHaveBeenCalled();
    });

    it('rejected → FAILED with attention ISSUE_REJECTED', async () => {
      const { manager, cms, receipts } = makeContext();
      cms.issueCashReceipt.mockResolvedValue(rejected);

      await manager.issueForWithdrawal(WITHDRAWAL_ID);

      expect(receipts[0]).toMatchObject({ status: 'FAILED', attentionReason: 'ISSUE_REJECTED', errorCode: 'INVALID' });
      expect(receipts[0].attentionAt).toBeInstanceOf(Date);
    });

    it('result flag N → FAILED', async () => {
      const { manager, cms, receipts } = makeContext();
      cms.issueCashReceipt.mockResolvedValue({
        ok: true,
        data: {
          cashReceipt: { cashReceiptId: 'x', status: '발급 실패', result: { flag: 'N', code: 'E1', message: 'no' } },
        },
      });

      await manager.issueForWithdrawal(WITHDRAWAL_ID);

      expect(receipts[0]).toMatchObject({ status: 'FAILED', attentionReason: 'ISSUE_REJECTED', errorCode: 'E1' });
    });

    it('auth failure is not a rejection', async () => {
      const { manager, cms, receipts } = makeContext();
      cms.issueCashReceipt.mockResolvedValue({
        ok: false,
        error: { code: 'CMS_PROVIDER_AUTH_FAILED', message: 'auth' },
        statusCode: 401,
      });

      await manager.issueForWithdrawal(WITHDRAWAL_ID);

      expect(receipts[0]).toMatchObject({ status: 'PENDING', attemptCount: 1 });
    });

    it('unknown keeps PENDING and counts attempt', async () => {
      const { manager, cms, receipts } = makeContext();
      cms.issueCashReceipt.mockResolvedValue(unavailable);

      await manager.issueForWithdrawal(WITHDRAWAL_ID);

      expect(receipts[0]).toMatchObject({ status: 'PENDING', attemptCount: 1, attentionReason: null });
      expect(receipts[0].lastAttemptAt).toBeInstanceOf(Date);
    });

    it('a thrown send is unknown', async () => {
      const { manager, cms, receipts } = makeContext();
      cms.issueCashReceipt.mockRejectedValue(new Error('socket hang up'));

      await manager.issueForWithdrawal(WITHDRAWAL_ID);

      expect(receipts[0]).toMatchObject({ status: 'PENDING', attemptCount: 1 });
    });

    it('issueForWithdrawal twice creates one row', async () => {
      const { manager, cms, receipts } = makeContext();

      await manager.issueForWithdrawal(WITHDRAWAL_ID);
      await manager.issueForWithdrawal(WITHDRAWAL_ID);

      expect(receipts).toHaveLength(1);
      expect(cms.issueCashReceipt).toHaveBeenCalledTimes(1);
    });

    it('a concurrent insert losing the unique index ends quietly', async () => {
      const uniqueViolation = Object.assign(new Error('Failed query'), { cause: { code: '23505' } });
      const { manager, cms } = makeContext({ insertError: uniqueViolation });

      await expect(manager.issueForWithdrawal(WITHDRAWAL_ID)).resolves.toBeUndefined();

      expect(cms.issueCashReceipt).not.toHaveBeenCalled();
    });

    it('first send rejected, lookup 404 → FAILED with ISSUE_REJECTED', async () => {
      const { manager, cms, receipts } = makeContext();
      cms.issueCashReceipt.mockResolvedValue(rejected);
      cms.getCashReceipt.mockResolvedValue(notFound);

      await manager.issueForWithdrawal(WITHDRAWAL_ID);

      expect(cms.getCashReceipt).toHaveBeenCalledWith(receipts[0].providerReceiptId);
      expect(receipts[0]).toMatchObject({ status: 'FAILED', attentionReason: 'ISSUE_REJECTED' });
    });

    it('first send rejected, lookup 503 → stays PENDING', async () => {
      const { manager, cms, receipts } = makeContext();
      cms.issueCashReceipt.mockResolvedValue(rejected);
      cms.getCashReceipt.mockResolvedValue(unavailable);

      await manager.issueForWithdrawal(WITHDRAWAL_ID);

      expect(receipts[0]).toMatchObject({ status: 'PENDING', attemptCount: 1, attentionReason: null });
    });

    it('a resolver racing a slow first send cannot fail the row or cause a second ID', async () => {
      const { manager, cms, receipts } = makeContext();
      // A 의 전송이 날아가는 동안 B(크론)가 조회 404 → 같은 ID 재전송이 중복으로 거절 → 재조회 503
      cms.issueCashReceipt
        .mockImplementationOnce(async () => {
          await manager.resolvePending();

          return issued(String(receipts[0].providerReceiptId));
        })
        .mockResolvedValueOnce(rejected);
      cms.getCashReceipt.mockResolvedValueOnce(notFound).mockResolvedValueOnce(unavailable);

      await manager.issueForWithdrawal(WITHDRAWAL_ID);
      await manager.issueForWithdrawal(WITHDRAWAL_ID);

      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({ status: 'ISSUED', receiptKey: 'A123', attemptCount: 2 });
      expect(cms.issueCashReceipt).toHaveBeenCalledTimes(2);
      expect(new Set(cms.issueCashReceipt.mock.calls.map(([dto]) => dto.cashReceiptId)).size).toBe(1);
    });

    it('refunds on the CAPTURE leg reduce the amount and the row sits on the AUTHORIZE charge', async () => {
      const { manager, cms, receipts } = makeContext({
        captures: [
          {
            id: CAPTURE_ID,
            intentId: INTENT_ID,
            operation: 'CAPTURE',
            requestPayload: { authorizeChargeId: CHARGE_ID },
          },
        ],
        refundRows: [{ chargeId: CAPTURE_ID, amount: 4092 }],
      });

      await manager.issueForWithdrawal(WITHDRAWAL_ID);

      expect(cms.issueCashReceipt.mock.calls[0][0]).toMatchObject({
        totalAmount: 898,
        supplyAmount: 816,
        vatAmount: 82,
      });
      expect(receipts[0]).toMatchObject({ chargeId: CHARGE_ID, amount: 898 });
    });

    it('a withdrawal on a CAPTURE charge stores the receipt on its AUTHORIZE charge', async () => {
      const AUTHORIZE_ID = '66666666-6666-4666-8666-666666666666';
      const { manager, receipts } = makeContext({
        withdrawalCharge: { operation: 'CAPTURE', requestPayload: { authorizeChargeId: AUTHORIZE_ID } },
      });

      await manager.issueForWithdrawal(WITHDRAWAL_ID);

      expect(receipts[0]).toMatchObject({ chargeId: AUTHORIZE_ID, status: 'ISSUED' });
    });

    it('a live receipt on the CAPTURE leg → no new row', async () => {
      const { manager, cms, receipts } = makeContext({
        captures: [
          {
            id: CAPTURE_ID,
            intentId: INTENT_ID,
            operation: 'CAPTURE',
            requestPayload: { authorizeChargeId: CHARGE_ID },
          },
        ],
        receipts: [{ id: 'toss-1', chargeId: CAPTURE_ID, provider: 'TOSS', status: 'ISSUED' }],
      });

      await manager.issueForWithdrawal(WITHDRAWAL_ID);

      expect(receipts).toHaveLength(1);
      expect(cms.issueCashReceipt).not.toHaveBeenCalled();
    });

    it('settle ignores a row no longer PENDING', async () => {
      const { manager, cms, receipts, updates } = makeContext();
      cms.issueCashReceipt.mockImplementation(() => {
        Object.assign(receipts[0], { status: 'ISSUED', receiptKey: 'OTHER' });

        return Promise.resolve(unavailable);
      });

      await manager.issueForWithdrawal(WITHDRAWAL_ID);

      expect(updates).toHaveLength(0);
      expect(receipts[0]).toMatchObject({ status: 'ISSUED', receiptKey: 'OTHER', attemptCount: 0 });
    });
  });

  describe('resolvePending', () => {
    it('resolvePending: lookup found → ISSUED without resend', async () => {
      const { manager, cms, receipts } = makeContext({ receipts: [pendingRow()] });
      cms.getCashReceipt.mockResolvedValue(issued('20261209333333333333', '현금(지출증빙)'));

      const result = await manager.resolvePending();

      expect(result).toEqual({ scanned: 1 });
      expect(cms.getCashReceipt).toHaveBeenCalledWith('20261209333333333333');
      expect(cms.issueCashReceipt).not.toHaveBeenCalled();
      expect(receipts[0]).toMatchObject({ status: 'ISSUED', receiptKey: 'A123', type: '지출증빙' });
    });

    it('resolvePending: lookup canceled → CANCELED', async () => {
      const { manager, cms, receipts } = makeContext({ receipts: [pendingRow()] });
      cms.getCashReceipt.mockResolvedValue({
        ok: true,
        data: { cashReceipt: { cashReceiptId: '20261209333333333333', status: '취소 완료' } },
      });

      await manager.resolvePending();

      expect(receipts[0]).toMatchObject({
        status: 'CANCELED',
        canceledAmount: 4990,
        attentionReason: 'STATUS_MISMATCH',
      });
      expect(receipts[0].attentionAt).toBeInstanceOf(Date);
    });

    it('resolvePending: not_found → resend with the SAME cashReceiptId', async () => {
      const { manager, cms, receipts } = makeContext({ receipts: [pendingRow()] });

      await manager.resolvePending();

      expect(cms.issueCashReceipt).toHaveBeenCalledTimes(1);
      expect(cms.issueCashReceipt.mock.calls[0][0]).toEqual({
        cashReceiptId: '20261209333333333333',
        receiptNumber: '01012345678',
        supplyAmount: 4536,
        vatAmount: 454,
        serviceAmount: 0,
        totalAmount: 4990,
      });
      expect(receipts[0]).toMatchObject({ status: 'ISSUED', attemptCount: 2 });
    });

    it('resend rejected but a second lookup finds it → ISSUED', async () => {
      const { manager, cms, receipts } = makeContext({ receipts: [pendingRow()] });
      cms.getCashReceipt.mockResolvedValueOnce(notFound).mockResolvedValueOnce(issued('20261209333333333333'));
      cms.issueCashReceipt.mockResolvedValue(rejected);

      await manager.resolvePending();

      expect(receipts[0]).toMatchObject({ status: 'ISSUED' });
    });

    it('lookup ambiguous keeps pending', async () => {
      const { manager, cms, receipts } = makeContext({ receipts: [pendingRow()] });
      cms.getCashReceipt.mockResolvedValue(unavailable);

      await manager.resolvePending();

      expect(cms.issueCashReceipt).not.toHaveBeenCalled();
      expect(receipts[0]).toMatchObject({ status: 'PENDING', attemptCount: 2, attentionReason: null });
    });

    it('a lookup with flag N and an unknown status is not a rejection', async () => {
      const { manager, cms, receipts } = makeContext({ receipts: [pendingRow()] });
      cms.getCashReceipt.mockResolvedValue({
        ok: true,
        data: {
          cashReceipt: {
            cashReceiptId: '20261209333333333333',
            status: '발급 실패',
            result: { flag: 'N', code: 'E1', message: 'no' },
          },
        },
      });

      await manager.resolvePending();
      await manager.issueForWithdrawal(WITHDRAWAL_ID);

      expect(cms.issueCashReceipt).not.toHaveBeenCalled();
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({ status: 'PENDING', attemptCount: 2, attentionReason: null });
    });

    it('a lookup 4xx other than 404 is not a rejection', async () => {
      const { manager, cms, receipts } = makeContext({ receipts: [pendingRow()] });
      cms.getCashReceipt.mockResolvedValue(rejected);

      await manager.resolvePending();

      expect(cms.issueCashReceipt).not.toHaveBeenCalled();
      expect(receipts[0]).toMatchObject({ status: 'PENDING' });
    });

    it('pending over 3 days gets OUTCOME_UNKNOWN and keeps retrying', async () => {
      const { manager, cms, receipts } = makeContext({
        receipts: [pendingRow({ createdAt: new Date(Date.now() - 4 * DAY_MS) })],
      });
      cms.getCashReceipt.mockResolvedValue(unavailable);

      await manager.resolvePending();
      expect(receipts[0]).toMatchObject({ status: 'PENDING', attentionReason: 'OUTCOME_UNKNOWN' });
      const firstAttentionAt = receipts[0].attentionAt;
      expect(firstAttentionAt).toBeInstanceOf(Date);

      await manager.resolvePending();

      expect(cms.getCashReceipt).toHaveBeenCalledTimes(2);
      expect(receipts[0]).toMatchObject({ status: 'PENDING', attemptCount: 3 });
      expect(receipts[0].attentionAt).toBe(firstAttentionAt);
    });

    it('a thrown lookup counts the attempt and flags OUTCOME_UNKNOWN after 3 days', async () => {
      const fresh = makeContext({ receipts: [pendingRow()] });
      fresh.cms.getCashReceipt.mockRejectedValue(new Error('custId missing'));
      const old = makeContext({ receipts: [pendingRow({ createdAt: new Date(Date.now() - 4 * DAY_MS) })] });
      old.cms.getCashReceipt.mockRejectedValue(new Error('custId missing'));

      await fresh.manager.resolvePending();
      await old.manager.resolvePending();

      expect(fresh.receipts[0]).toMatchObject({ status: 'PENDING', attemptCount: 2, attentionReason: null });
      expect(fresh.receipts[0].lastAttemptAt).toBeInstanceOf(Date);
      expect(fresh.cms.issueCashReceipt).not.toHaveBeenCalled();
      expect(old.receipts[0]).toMatchObject({ status: 'PENDING', attentionReason: 'OUTCOME_UNKNOWN' });
    });

    it('a pending issue resolved as issued is reconciled to refunds that landed meanwhile', async () => {
      const { manager, cms, receipts } = makeContext({ receipts: [pendingRow()], succeededRefunds: [4092] });
      cms.getCashReceipt.mockResolvedValueOnce(issued(OLD_RECEIPT_ID));

      await manager.resolvePending();

      expect(cms.cancelCashReceipt).toHaveBeenCalledWith(OLD_RECEIPT_ID, '현금결제취소');
      expect(receipts[0]).toMatchObject({ status: 'CANCELED', canceledAmount: 4990 });
      expect(receipts[1]).toMatchObject({ status: 'ISSUED', amount: 898, replacesReceiptId: receipts[0].id });
    });

    it('runs with the switch off', async () => {
      process.env.HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED = 'false';
      const { manager, cms } = makeContext({ receipts: [pendingRow()] });

      await manager.resolvePending();

      expect(cms.getCashReceipt).toHaveBeenCalledTimes(1);
    });

    it('one failing row does not stop the rest', async () => {
      const { manager, cms } = makeContext({ receipts: [pendingRow(), pendingRow({ id: 'r-2' })] });
      cms.getCashReceipt.mockRejectedValueOnce(new Error('boom')).mockResolvedValue(unavailable);

      await expect(manager.resolvePending()).resolves.toEqual({ scanned: 2 });
      expect(cms.getCashReceipt).toHaveBeenCalledTimes(2);
    });
  });

  describe('sweepMissedIssues', () => {
    it('switch off → scans nothing', async () => {
      process.env.HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED = 'false';
      const { manager, cms, tx } = makeContext();

      await expect(manager.sweepMissedIssues()).resolves.toEqual({ scanned: 0 });
      expect(tx.select).not.toHaveBeenCalled();
      expect(cms.issueCashReceipt).not.toHaveBeenCalled();
    });

    it('issues found withdrawals', async () => {
      const { manager, cms, receipts } = makeContext();

      await expect(manager.sweepMissedIssues()).resolves.toEqual({ scanned: 1 });
      expect(cms.issueCashReceipt).toHaveBeenCalledTimes(1);
      expect(receipts[0]).toMatchObject({ status: 'ISSUED' });
    });

    it('a Hyosung row of any status on another charge of the intent blocks the sweep', async () => {
      const { manager, cms } = makeContext({
        receipts: [
          {
            id: 'h-1',
            chargeId: '77777777-7777-4777-8777-777777777777',
            intentId: INTENT_ID,
            provider: 'HYOSUNG_CMS',
            status: 'FAILED',
          },
        ],
      });

      await expect(manager.sweepMissedIssues()).resolves.toEqual({ scanned: 0 });
      expect(cms.issueCashReceipt).not.toHaveBeenCalled();
    });

    it('walks every page of the window in one run', async () => {
      // 예전 상한(10쪽)을 넘는 11쪽의 전액 환불 후보 뒤에 발급할 출금이 있다
      const refunded = Array.from({ length: 11 }, (_, page) => [{ id: `w-${page}-a` }, { id: `w-${page}-b` }]);
      const { manager } = makeContext({ sweepPages: [...refunded, [{ id: 'w-ok' }]] });
      const issue = jest.spyOn(manager, 'issueForWithdrawal').mockResolvedValue();

      await expect(manager.sweepMissedIssues(2)).resolves.toEqual({ scanned: 23 });

      expect(issue).toHaveBeenCalledWith('w-ok');
    });

    it('pages past non-issuable candidates to reach an issuable one', async () => {
      const blocked = Array.from({ length: 50 }, (_, i) => ({ id: `w-${i}` }));
      const { manager } = makeContext({ sweepPages: [blocked, [{ id: 'w-ok' }]] });
      const issue = jest.spyOn(manager, 'issueForWithdrawal').mockResolvedValue();

      await expect(manager.sweepMissedIssues(50)).resolves.toEqual({ scanned: 51 });

      expect(issue).toHaveBeenCalledWith('w-ok');
    });
  });

  describe('sweepMissedIssues candidate SQL', () => {
    it('leaves out withdrawals the issue path would return from without a row', async () => {
      const dialect = new PgDialect();
      let where = '';
      let params: unknown[] = [];
      const builder = {
        from: () => builder,
        innerJoin: () => builder,
        where: (cond: SQL) => {
          ({ sql: where, params } = dialect.sqlToQuery(cond));

          return builder;
        },
        orderBy: () => builder,
        limit: () => Promise.resolve([]),
      };
      const manager = new HyosungCashReceiptManager(
        { db: { select: () => builder } } as unknown as ConstructorParameters<typeof HyosungCashReceiptManager>[0],
        {} as unknown as ConstructorParameters<typeof HyosungCashReceiptManager>[1],
      );

      await manager.sweepMissedIssues();

      expect(where).toContain("r.status in ('PENDING', 'ISSUED')");
      expect(where).toContain("coalesce((select sum(f.amount) from refunds f where f.status = 'SUCCEEDED'");
      expect(where).toContain("request_payload ->> 'authorizeChargeId'");
      expect(where).toContain('"cms_members"."cash_receipt_number" is not null');
      expect(where).toMatch(/"cms_members"\."cash_receipt_number" <> \$(\d+)/);
      const placeholder = Number(/"cms_members"\."cash_receipt_number" <> \$(\d+)/.exec(where)?.[1]);
      expect(params[placeholder - 1]).toBe('');
    });
  });

  describe('reconcileCharge', () => {
    it('full refund cancels, no reissue', async () => {
      const { manager, cms, receipts } = makeContext({ receipts: [issuedRow()], succeededRefunds: [4990] });

      await manager.reconcileCharge(CHARGE_ID);

      expect(cms.cancelCashReceipt).toHaveBeenCalledTimes(1);
      expect(cms.cancelCashReceipt).toHaveBeenCalledWith(OLD_RECEIPT_ID, '현금결제취소');
      expect(cms.issueCashReceipt).not.toHaveBeenCalled();
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({ status: 'CANCELED', canceledAmount: 4990, attentionReason: null });
      expect(receipts[0].canceledAt).toBeInstanceOf(Date);
      expect(receipts[0].requestPayload).not.toHaveProperty('hyosungCancel');
    });

    it('partial refund cancels then reissues 898', async () => {
      const { manager, cms, receipts } = makeContext({ receipts: [issuedRow()], succeededRefunds: [4092] });

      await manager.reconcileCharge(CHARGE_ID);

      expect(receipts).toHaveLength(2);
      expect(receipts[0]).toMatchObject({ status: 'CANCELED', canceledAmount: 4990, attentionReason: null });
      expect(receipts[1]).toMatchObject({
        status: 'ISSUED',
        provider: 'HYOSUNG_CMS',
        amount: 898,
        supplyAmount: 816,
        vatAmount: 82,
        chargeId: CHARGE_ID,
        intentId: INTENT_ID,
        userId: 'user-1',
        replacesReceiptId: receipts[0].id,
        customerIdentityNumber: '01012345678',
      });
      expect(receipts[1].providerReceiptId).not.toBe(OLD_RECEIPT_ID);
      expect(String(receipts[1].providerReceiptId)).toHaveLength(20);
      expect(cms.issueCashReceipt).toHaveBeenCalledWith({
        cashReceiptId: receipts[1].providerReceiptId,
        receiptNumber: '01012345678',
        supplyAmount: 816,
        vatAmount: 82,
        serviceAmount: 0,
        totalAmount: 898,
      });
      expect(cms.cancelCashReceipt.mock.invocationCallOrder[0]).toBeLessThan(
        cms.issueCashReceipt.mock.invocationCallOrder[0],
      );
    });

    it('same reconcile twice does nothing second time', async () => {
      const { manager, cms, receipts } = makeContext({ receipts: [issuedRow()], succeededRefunds: [4092] });

      await manager.reconcileCharge(CHARGE_ID);
      await manager.reconcileCharge(CHARGE_ID);

      expect(cms.cancelCashReceipt).toHaveBeenCalledTimes(1);
      expect(cms.issueCashReceipt).toHaveBeenCalledTimes(1);
      expect(cms.getCashReceipt).not.toHaveBeenCalled();
      expect(receipts).toHaveLength(2);
    });

    it('a receipt already at the target is left alone', async () => {
      const { manager, cms, updates } = makeContext({
        receipts: [issuedRow({ amount: 898 })],
        succeededRefunds: [4092],
      });

      await manager.reconcileCharge(CHARGE_ID);

      expect(cms.cancelCashReceipt).not.toHaveBeenCalled();
      expect(updates).toHaveLength(0);
    });

    it('a reconcile marker on a receipt at the target is cleared without calling Hyosung', async () => {
      const { manager, cms, receipts } = makeContext({
        receipts: [
          issuedRow({ amount: 898, requestPayload: { keep: 1, hyosungReconcile: '2026-12-09T00:00:00.000Z' } }),
        ],
        succeededRefunds: [4092],
      });

      await manager.reconcileCharge(CHARGE_ID);

      expect(cms.cancelCashReceipt).not.toHaveBeenCalled();
      expect(cms.getCashReceipt).not.toHaveBeenCalled();
      expect(receipts[0].requestPayload).toEqual({ keep: 1 });
    });

    it('a reconcile marker becomes a cancel marker and is gone once the receipt is canceled', async () => {
      const { manager, cms, receipts, updates } = makeContext({
        receipts: [issuedRow({ requestPayload: { hyosungReconcile: '2026-12-09T00:00:00.000Z' } })],
        succeededRefunds: [4092],
      });

      await manager.reconcileCharge(CHARGE_ID);

      const cancelMark = updates.find((u) => (u.requestPayload as Record<string, unknown> | undefined)?.hyosungCancel);
      expect(cancelMark?.requestPayload).not.toHaveProperty('hyosungReconcile');
      expect(cms.cancelCashReceipt).toHaveBeenCalledTimes(1);
      expect(receipts[0]).toMatchObject({ status: 'CANCELED', requestPayload: {} });
      expect(receipts[1]).toMatchObject({ status: 'ISSUED', amount: 898 });
    });

    it('a rejected reconcile-marked receipt stops being picked', async () => {
      const { manager, cms, receipts } = makeContext({
        receipts: [
          issuedRow({
            attentionReason: 'CANCEL_REJECTED',
            attentionAt: new Date(),
            requestPayload: { hyosungReconcile: '2026-12-09T00:00:00.000Z' },
          }),
        ],
        succeededRefunds: [4092],
      });

      await manager.reconcileCharge(CHARGE_ID);

      expect(cms.cancelCashReceipt).not.toHaveBeenCalled();
      expect(receipts[0]).toMatchObject({ attentionReason: 'CANCEL_REJECTED', requestPayload: {} });
    });

    it('two concurrent reconciles send one cancel', async () => {
      const { manager, cms, receipts } = makeContext({ receipts: [issuedRow()], succeededRefunds: [4092] });
      cms.cancelCashReceipt.mockImplementationOnce(async (id) => {
        await manager.reconcileCharge(CHARGE_ID);

        return canceledResult(id);
      });

      await manager.reconcileCharge(CHARGE_ID);

      expect(cms.cancelCashReceipt).toHaveBeenCalledTimes(1);
      expect(cms.issueCashReceipt).toHaveBeenCalledTimes(1);
      expect(receipts).toHaveLength(2);
      expect(receipts[1]).toMatchObject({ status: 'ISSUED', amount: 898 });
    });

    it('cancel unknown keeps marker; next run looks up and settles', async () => {
      const { manager, cms, receipts } = makeContext({ receipts: [issuedRow()], succeededRefunds: [4092] });
      cms.cancelCashReceipt.mockResolvedValueOnce(unavailable);

      await manager.reconcileCharge(CHARGE_ID);

      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({ status: 'ISSUED', attemptCount: 2 });
      expect(receipts[0].requestPayload).toHaveProperty('hyosungCancel.requestedAt');
      expect(cms.issueCashReceipt).not.toHaveBeenCalled();

      cms.getCashReceipt.mockResolvedValueOnce(canceledResult(OLD_RECEIPT_ID));
      await manager.reconcileCharge(CHARGE_ID);

      expect(cms.getCashReceipt).toHaveBeenCalledWith(OLD_RECEIPT_ID);
      expect(cms.cancelCashReceipt).toHaveBeenCalledTimes(1);
      expect(receipts[0]).toMatchObject({ status: 'CANCELED', attentionReason: null });
      expect(receipts[0].requestPayload).not.toHaveProperty('hyosungCancel');
      expect(receipts[1]).toMatchObject({ status: 'ISSUED', amount: 898, replacesReceiptId: receipts[0].id });
    });

    it('a resumed cancel still issued at Hyosung is resent under the same id', async () => {
      const marker = { hyosungCancel: { requestedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString() } };
      const { manager, cms, receipts } = makeContext({
        receipts: [issuedRow({ requestPayload: { keep: 1, ...marker } })],
        succeededRefunds: [4990],
      });
      cms.getCashReceipt.mockResolvedValueOnce(issued(OLD_RECEIPT_ID));

      await manager.reconcileCharge(CHARGE_ID);

      expect(cms.cancelCashReceipt).toHaveBeenCalledTimes(1);
      expect(cms.cancelCashReceipt).toHaveBeenCalledWith(OLD_RECEIPT_ID, '현금결제취소');
      expect(receipts[0]).toMatchObject({ status: 'CANCELED', requestPayload: { keep: 1 } });
    });

    it('a fresh marker from a send still in flight makes the call back off', async () => {
      const marker = { hyosungCancel: { requestedAt: new Date().toISOString() } };
      const { manager, cms, updates } = makeContext({
        receipts: [issuedRow({ requestPayload: marker })],
        succeededRefunds: [4990],
      });

      await manager.reconcileCharge(CHARGE_ID);

      expect(cms.getCashReceipt).not.toHaveBeenCalled();
      expect(cms.cancelCashReceipt).not.toHaveBeenCalled();
      expect(updates).toHaveLength(0);
    });

    it('cancel rejected → CANCEL_REJECTED attention, no reissue', async () => {
      const { manager, cms, receipts } = makeContext({ receipts: [issuedRow()], succeededRefunds: [4092] });
      cms.cancelCashReceipt.mockResolvedValue(rejected);
      cms.getCashReceipt.mockResolvedValue(issued(OLD_RECEIPT_ID));

      await manager.reconcileCharge(CHARGE_ID);

      expect(cms.getCashReceipt).toHaveBeenCalledWith(OLD_RECEIPT_ID);
      expect(cms.issueCashReceipt).not.toHaveBeenCalled();
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({ status: 'ISSUED', attentionReason: 'CANCEL_REJECTED', errorCode: 'INVALID' });
      expect(receipts[0].attentionAt).toBeInstanceOf(Date);
      expect(receipts[0].requestPayload).not.toHaveProperty('hyosungCancel');
    });

    it('a rejected cancel is not resent by the next refund', async () => {
      const refundRows = [{ chargeId: CHARGE_ID, amount: 4092 }];
      const { manager, cms, receipts } = makeContext({ receipts: [issuedRow()], refundRows });
      cms.cancelCashReceipt.mockResolvedValue(rejected);
      cms.getCashReceipt.mockResolvedValue(issued(OLD_RECEIPT_ID));

      await manager.reconcileCharge(CHARGE_ID);
      refundRows.push({ chargeId: CHARGE_ID, amount: 898 });
      await manager.reconcileCharge(CHARGE_ID);

      expect(cms.cancelCashReceipt).toHaveBeenCalledTimes(1);
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({ status: 'ISSUED', attentionReason: 'CANCEL_REJECTED' });
      expect(receipts[0].requestPayload).not.toHaveProperty('hyosungCancel');
    });

    it('a late cancel response cannot settle over a newer marker', async () => {
      const { manager, cms, receipts } = makeContext({ receipts: [issuedRow()], succeededRefunds: [4990] });
      const newer = { requestedAt: new Date(Date.now() + 1000).toISOString() };
      cms.cancelCashReceipt.mockImplementationOnce((id) => {
        receipts[0].requestPayload = { hyosungCancel: newer };

        return Promise.resolve(canceledResult(id));
      });

      await manager.reconcileCharge(CHARGE_ID);

      expect(cms.cancelCashReceipt).toHaveBeenCalledTimes(1);
      expect(receipts[0]).toMatchObject({
        status: 'ISSUED',
        attemptCount: 1,
        requestPayload: { hyosungCancel: newer },
      });
    });

    it('cancel rejected but the lookup finds it canceled → CANCELED and reissued', async () => {
      const { manager, cms, receipts } = makeContext({ receipts: [issuedRow()], succeededRefunds: [4092] });
      cms.cancelCashReceipt.mockResolvedValue(rejected);
      cms.getCashReceipt.mockResolvedValue(canceledResult(OLD_RECEIPT_ID));

      await manager.reconcileCharge(CHARGE_ID);

      expect(receipts[0]).toMatchObject({ status: 'CANCELED', attentionReason: null });
      expect(receipts[1]).toMatchObject({ status: 'ISSUED', amount: 898 });
    });

    it('cancel rejected with an inconclusive lookup keeps the marker', async () => {
      const { manager, cms, receipts } = makeContext({ receipts: [issuedRow()], succeededRefunds: [4092] });
      cms.cancelCashReceipt.mockResolvedValue(rejected);
      cms.getCashReceipt.mockResolvedValue(unavailable);

      await manager.reconcileCharge(CHARGE_ID);

      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({ status: 'ISSUED', attentionReason: null });
      expect(receipts[0].requestPayload).toHaveProperty('hyosungCancel');
    });

    it('a thrown cancel is unknown and keeps the marker', async () => {
      const { manager, cms, receipts } = makeContext({ receipts: [issuedRow()], succeededRefunds: [4990] });
      cms.cancelCashReceipt.mockRejectedValue(new Error('socket hang up'));

      await manager.reconcileCharge(CHARGE_ID);

      expect(receipts[0]).toMatchObject({ status: 'ISSUED', attemptCount: 2 });
      expect(receipts[0].requestPayload).toHaveProperty('hyosungCancel');
    });

    it('a cancel unknown for over 3 days gets CANCEL_UNKNOWN and keeps the marker', async () => {
      const since = new Date(Date.now() - 4 * DAY_MS).toISOString();
      const marker = { hyosungCancel: { requestedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(), since } };
      const { manager, cms, receipts } = makeContext({
        receipts: [issuedRow({ requestPayload: marker })],
        succeededRefunds: [4990],
      });
      cms.getCashReceipt.mockResolvedValue(notFound);

      await manager.reconcileCharge(CHARGE_ID);

      expect(cms.cancelCashReceipt).not.toHaveBeenCalled();
      expect(receipts[0]).toMatchObject({ status: 'ISSUED', attentionReason: 'CANCEL_UNKNOWN', attemptCount: 2 });
      expect(receipts[0].attentionAt).toBeInstanceOf(Date);
      expect(receipts[0].requestPayload).toHaveProperty('hyosungCancel.since', since);
    });

    it('a cancel unknown under 3 days is not flagged', async () => {
      const since = new Date(Date.now() - 2 * DAY_MS).toISOString();
      const marker = { hyosungCancel: { requestedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(), since } };
      const { manager, receipts } = makeContext({
        receipts: [issuedRow({ requestPayload: marker })],
        succeededRefunds: [4990],
      });

      await manager.reconcileCharge(CHARGE_ID);

      expect(receipts[0]).toMatchObject({ status: 'ISSUED', attentionReason: null });
    });

    it('a first marker keeps its start time across resumes', async () => {
      const { manager, cms, receipts } = makeContext({ receipts: [issuedRow()], succeededRefunds: [4990] });
      cms.cancelCashReceipt.mockResolvedValue(unavailable);

      await manager.reconcileCharge(CHARGE_ID);
      const first = (receipts[0].requestPayload as { hyosungCancel: { requestedAt: string; since: string } })
        .hyosungCancel;
      receipts[0].lastAttemptAt = new Date(Date.parse(first.requestedAt) + 1);
      cms.getCashReceipt.mockResolvedValue(unavailable);
      await manager.reconcileCharge(CHARGE_ID);

      expect(first.since).toBe(first.requestedAt);
      expect(receipts[0].requestPayload).toHaveProperty('hyosungCancel.since', first.since);
    });

    it('a cancel settled after CANCEL_UNKNOWN clears the flag', async () => {
      const since = new Date(Date.now() - 4 * DAY_MS).toISOString();
      const marker = { hyosungCancel: { requestedAt: since, since } };
      const { manager, cms, receipts } = makeContext({
        receipts: [issuedRow({ requestPayload: marker, attentionReason: 'CANCEL_UNKNOWN', attentionAt: new Date() })],
        succeededRefunds: [4990],
      });
      cms.getCashReceipt.mockResolvedValue(canceledResult(OLD_RECEIPT_ID));

      await manager.reconcileCharge(CHARGE_ID);

      expect(receipts[0]).toMatchObject({ status: 'CANCELED', attentionReason: null, attentionAt: null });
    });

    it('pending issue then refund', async () => {
      const { manager, cms, receipts } = makeContext({ receipts: [pendingRow()], succeededRefunds: [4092] });
      cms.getCashReceipt.mockResolvedValueOnce(issued(OLD_RECEIPT_ID));

      await manager.reconcileCharge(CHARGE_ID);

      const lookupAt = cms.getCashReceipt.mock.invocationCallOrder[0];
      const cancelAt = cms.cancelCashReceipt.mock.invocationCallOrder[0];
      const issueAt = cms.issueCashReceipt.mock.invocationCallOrder[0];
      expect(lookupAt).toBeLessThan(cancelAt);
      expect(cancelAt).toBeLessThan(issueAt);
      expect(receipts[0]).toMatchObject({ status: 'CANCELED', canceledAmount: 4990 });
      expect(receipts[1]).toMatchObject({ status: 'ISSUED', amount: 898, replacesReceiptId: receipts[0].id });
    });

    it('a pending issue inside the 2 minute grace is left to its sender', async () => {
      const { manager, cms, receipts } = makeContext({
        receipts: [pendingRow({ lastAttemptAt: new Date(), createdAt: new Date() })],
        succeededRefunds: [4092],
      });

      await manager.reconcileCharge(CHARGE_ID);

      expect(cms.getCashReceipt).not.toHaveBeenCalled();
      expect(cms.issueCashReceipt).not.toHaveBeenCalled();
      expect(cms.cancelCashReceipt).not.toHaveBeenCalled();
      expect(receipts[0]).toMatchObject({ status: 'PENDING', attemptCount: 1 });
    });

    it('a pending issue that stays unknown stops before any cancel', async () => {
      const { manager, cms, receipts } = makeContext({ receipts: [pendingRow()], succeededRefunds: [4092] });
      cms.getCashReceipt.mockResolvedValue(unavailable);

      await manager.reconcileCharge(CHARGE_ID);

      expect(cms.cancelCashReceipt).not.toHaveBeenCalled();
      expect(cms.issueCashReceipt).not.toHaveBeenCalled();
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({ status: 'PENDING' });
    });

    it('cancel works after member number cleared', async () => {
      const { manager, cms, receipts } = makeContext({
        member: { cashReceiptNumber: null },
        receipts: [issuedRow({ customerIdentityNumber: '1234567890', type: '지출증빙' })],
        succeededRefunds: [4092],
      });
      cms.issueCashReceipt.mockResolvedValue(issued('x', '현금(지출증빙)'));

      await manager.reconcileCharge(CHARGE_ID);

      expect(cms.cancelCashReceipt).toHaveBeenCalledWith(OLD_RECEIPT_ID, '현금결제취소');
      expect(cms.issueCashReceipt.mock.calls[0][0]).toMatchObject({ receiptNumber: '1234567890', totalAmount: 898 });
      expect(receipts[1]).toMatchObject({
        status: 'ISSUED',
        customerIdentityNumber: '1234567890',
        type: '지출증빙',
      });
    });

    it('switch off cancels but leaves the reissue pending until a run with the switch on', async () => {
      process.env.HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED = 'false';
      const { manager, cms, receipts } = makeContext({ receipts: [issuedRow()], succeededRefunds: [4092] });

      await manager.reconcileCharge(CHARGE_ID);

      expect(cms.cancelCashReceipt).toHaveBeenCalledTimes(1);
      expect(cms.issueCashReceipt).not.toHaveBeenCalled();
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({ status: 'CANCELED', attentionReason: 'REISSUE_PENDING' });
      expect(receipts[0].attentionAt).toBeInstanceOf(Date);

      process.env.HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED = 'true';
      await manager.reconcileCharge(CHARGE_ID);

      expect(cms.cancelCashReceipt).toHaveBeenCalledTimes(1);
      expect(receipts[0]).toMatchObject({ status: 'CANCELED', attentionReason: null, attentionAt: null });
      expect(receipts[1]).toMatchObject({ status: 'ISSUED', amount: 898, replacesReceiptId: receipts[0].id });
    });

    it('a full refund with the switch off leaves no reissue pending', async () => {
      process.env.HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED = 'false';
      const { manager, receipts } = makeContext({ receipts: [issuedRow()], succeededRefunds: [4990] });

      await manager.reconcileCharge(CHARGE_ID);

      expect(receipts[0]).toMatchObject({ status: 'CANCELED', attentionReason: null });
    });

    it('a refund landing while the first issue is in flight is reconciled right after', async () => {
      const refundRows: Array<{ chargeId: string; amount: number }> = [];
      const { manager, cms, receipts } = makeContext({ refundRows });
      cms.issueCashReceipt.mockImplementationOnce((dto) => {
        refundRows.push({ chargeId: CHARGE_ID, amount: 4092 });

        return Promise.resolve(issued(String(dto.cashReceiptId)));
      });

      await manager.issueForWithdrawal(WITHDRAWAL_ID);

      expect(cms.cancelCashReceipt).toHaveBeenCalledTimes(1);
      expect(receipts[0]).toMatchObject({ status: 'CANCELED', amount: 4990 });
      expect(receipts[1]).toMatchObject({ status: 'ISSUED', amount: 898 });
    });
  });

  describe('reconcileFlagged', () => {
    afterEach(() => jest.restoreAllMocks());

    type Flagged = { chargeId: string; touchedAt: string };
    type Rendered = { sql: string; params: unknown[] };

    function makeFlagged(pages: Flagged[][]) {
      const dialect = new PgDialect();
      const render = (cond: SQL | undefined): Rendered => (cond ? dialect.sqlToQuery(cond) : { sql: '', params: [] });
      const wheres: Rendered[] = [];
      const havings: Rendered[] = [];
      const orders: string[][] = [];
      const remaining = [...pages];
      const builder = {
        from: () => builder,
        where: (cond: SQL | undefined) => {
          wheres.push(render(cond));

          return builder;
        },
        groupBy: () => builder,
        having: (cond: SQL | undefined) => {
          havings.push(render(cond));

          return builder;
        },
        orderBy: (...cols: SQL[]) => {
          orders.push(cols.map((c) => render(c).sql));

          return builder;
        },
        limit: () => Promise.resolve(remaining.shift() ?? []),
      };
      const dbService = { db: { select: jest.fn().mockReturnValue(builder) } };
      const manager = new HyosungCashReceiptManager(
        dbService as unknown as ConstructorParameters<typeof HyosungCashReceiptManager>[0],
        {} as unknown as ConstructorParameters<typeof HyosungCashReceiptManager>[1],
      );

      return { manager, wheres, havings, orders };
    }

    const flagged = (chargeId: string, touchedAt = '2026-12-01 00:00:00.123456+00'): Flagged => ({
      chargeId,
      touchedAt,
    });

    it('reconciles every flagged charge across pages and keeps going after a failure', async () => {
      const { manager, havings } = makeFlagged([
        [flagged('c-1'), flagged('c-2', '2026-12-02 00:00:00+00')],
        [flagged('c-3')],
      ]);
      const reconcile = jest
        .spyOn(manager, 'reconcileCharge')
        .mockImplementation((id) => (id === 'c-1' ? Promise.reject(new Error('boom')) : Promise.resolve()));

      await expect(manager.reconcileFlagged(2)).resolves.toEqual({ scanned: 3 });

      expect(reconcile.mock.calls.map(([id]) => id)).toEqual(['c-1', 'c-2', 'c-3']);
      expect(havings[1].params).toEqual(expect.arrayContaining(['2026-12-02 00:00:00+00', 'c-2']));
    });

    it('picks the least recently touched charges first and skips ones this run already touched', async () => {
      const { manager, havings, orders } = makeFlagged([[]]);

      await manager.reconcileFlagged();

      expect(orders[0][0]).toBe('min("cash_receipts"."updated_at") asc');
      expect(havings[0].sql).toContain('min("cash_receipts"."updated_at") <');
    });

    it('stops before the next charge once the deadline passes', async () => {
      const { manager } = makeFlagged([[flagged('c-1'), flagged('c-2')]]);
      let now = 1_000;
      jest.spyOn(Date, 'now').mockImplementation(() => now);
      const reconcile = jest.spyOn(manager, 'reconcileCharge').mockImplementation(() => {
        now = 5_000;

        return Promise.resolve();
      });

      await expect(manager.reconcileFlagged(50, 2_000)).resolves.toEqual({ scanned: 1 });

      expect(reconcile.mock.calls.map(([id]) => id)).toEqual(['c-1']);
    });

    it('picks cancel markers and deferred reissues while the switch is on', async () => {
      const { manager, wheres } = makeFlagged([[]]);

      await manager.reconcileFlagged();

      expect(wheres[0].sql).toContain('-> $');
      expect(wheres[0].params).toEqual(
        expect.arrayContaining(['hyosungCancel', 'hyosungReconcile', 'ISSUED', 'CANCELED', 'REISSUE_PENDING']),
      );
    });

    it('picks only cancel markers while the switch is off', async () => {
      process.env.HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED = 'false';
      const { manager, wheres } = makeFlagged([[]]);

      await manager.reconcileFlagged();

      expect(wheres[0].params).toContain('hyosungCancel');
      expect(wheres[0].params).toContain('hyosungReconcile');
      expect(wheres[0].params).not.toContain('REISSUE_PENDING');
    });
  });

  describe('retry guards', () => {
    const flagged = new Date(Date.now() - DAY_MS);

    it('resolvePending: an issued outcome clears an OUTCOME_UNKNOWN flag', async () => {
      const { manager, cms, receipts } = makeContext({
        receipts: [pendingRow({ attentionReason: 'OUTCOME_UNKNOWN', attentionAt: flagged })],
      });
      cms.getCashReceipt.mockResolvedValue(issued('20261209333333333333'));

      await manager.resolvePending();

      expect(receipts[0]).toMatchObject({ status: 'ISSUED', attentionReason: null, attentionAt: null });
    });

    it('retry on OUTCOME_UNKNOWN is 409 without calling Hyosung', async () => {
      const { manager, cms, updates } = makeContext({
        receipts: [pendingRow({ attentionReason: 'OUTCOME_UNKNOWN', attentionAt: flagged })],
      });

      await expect(manager.retry('33333333-3333-4333-8333-333333333333')).rejects.toBeInstanceOf(ConflictException);

      expect(cms.getCashReceipt).not.toHaveBeenCalled();
      expect(updates).toEqual([]);
    });

    it('retry on CANCEL_UNKNOWN is 409 without calling Hyosung and the list shows it auto retrying', async () => {
      const marker = { hyosungCancel: { requestedAt: flagged.toISOString(), since: flagged.toISOString() } };
      const { manager, cms, updates } = makeContext({
        receipts: [issuedRow({ requestPayload: marker, attentionReason: 'CANCEL_UNKNOWN', attentionAt: flagged })],
      });

      await expect(manager.retry('33333333-3333-4333-8333-333333333333')).rejects.toMatchObject({
        response: { error: 'CASH_RECEIPT_AUTO_RETRYING' },
      });

      expect(cms.getCashReceipt).not.toHaveBeenCalled();
      expect(updates).toEqual([]);
    });

    it('retry on a reissue waiting for the switch is 409', async () => {
      const { manager, cms } = makeContext({
        receipts: [issuedRow({ status: 'CANCELED', attentionReason: 'REISSUE_PENDING', attentionAt: flagged })],
      });

      await expect(manager.retry('33333333-3333-4333-8333-333333333333')).rejects.toBeInstanceOf(ConflictException);
      expect(cms.getCashReceipt).not.toHaveBeenCalled();
    });

    it('retry keeps the flag when the Hyosung lookup is inconclusive', async () => {
      const { manager, cms, receipts, updates } = makeContext({
        receipts: [issuedRow({ attentionReason: 'CANCEL_REJECTED', attentionAt: flagged })],
      });
      cms.getCashReceipt.mockResolvedValue(unavailable);

      await expect(manager.retry('33333333-3333-4333-8333-333333333333')).rejects.toBeInstanceOf(BadGatewayException);

      expect(updates).toEqual([]);
      expect(receipts[0].attentionReason).toBe('CANCEL_REJECTED');
    });

    it('the admin route answers 409, 502 and 404 rather than 500', async () => {
      const statusOf = async (receipt: ReceiptRow, lookup: CmsResult, id = receipt.id) => {
        const { manager, cms } = makeContext({ receipts: [receipt] });
        cms.getCashReceipt.mockResolvedValue(lookup);
        const controller = new CashReceiptsAdminController({
          retryHyosungReceipt: (receiptId: string) => manager.retry(receiptId),
        } as never);
        const error: unknown = await controller.retry(id).catch((e: unknown) => e);

        return error instanceof HttpException ? error.getStatus() : error;
      };

      expect(await statusOf(pendingRow({ attentionReason: 'OUTCOME_UNKNOWN', attentionAt: flagged }), notFound)).toBe(
        409,
      );
      expect(await statusOf(issuedRow({ attentionReason: 'CANCEL_REJECTED', attentionAt: flagged }), unavailable)).toBe(
        502,
      );
      expect(await statusOf(issuedRow({ attentionAt: flagged }), notFound, 'missing')).toBe(404);
    });

    it('a stale resend is not sent once the row has been replaced', async () => {
      const failed = pendingRow({ status: 'FAILED', attentionReason: null });
      const stale = pendingRow();
      const { manager, cms } = makeContext({
        receipts: [
          failed,
          { ...pendingRow({ id: 'replacement', providerReceiptId: 'B' }), replacesReceiptId: failed.id },
        ],
      });

      await (manager as unknown as { resolveOne(row: unknown): Promise<unknown> }).resolveOne(stale);

      expect(cms.issueCashReceipt).not.toHaveBeenCalled();
    });

    it('retry on a row without a flag is 409', async () => {
      const { manager } = makeContext({ receipts: [issuedRow({ attentionAt: null })] });

      await expect(manager.retry('33333333-3333-4333-8333-333333333333')).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('run deadline', () => {
    afterEach(() => jest.restoreAllMocks());

    it('resolvePending stops before the next row once the deadline passes', async () => {
      const { manager, cms } = makeContext({
        receipts: [pendingRow(), pendingRow({ id: 'second', providerReceiptId: '20261209444444444444' })],
      });
      let now = Date.now();
      const deadline = now + 1_000;
      jest.spyOn(Date, 'now').mockImplementation(() => now);
      cms.getCashReceipt.mockImplementation(() => {
        now = deadline + 1;

        return Promise.resolve(unavailable);
      });

      await expect(manager.resolvePending(50, deadline)).resolves.toEqual({ scanned: 1 });

      expect(cms.getCashReceipt).toHaveBeenCalledTimes(1);
    });

    it('sweepMissedIssues stops before the next withdrawal once the deadline passes', async () => {
      const { manager } = makeContext({ sweepPages: [[{ id: 'w-1' }, { id: 'w-2' }]] });
      let now = 1_000;
      jest.spyOn(Date, 'now').mockImplementation(() => now);
      const issue = jest.spyOn(manager, 'issueForWithdrawal').mockImplementation(() => {
        now = 5_000;

        return Promise.resolve();
      });

      await expect(manager.sweepMissedIssues(50, 2_000)).resolves.toEqual({ scanned: 1 });

      expect(issue.mock.calls.map(([id]) => id)).toEqual(['w-1']);
    });
  });
});
