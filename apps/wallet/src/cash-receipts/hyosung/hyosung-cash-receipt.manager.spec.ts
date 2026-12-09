import { HyosungCashReceiptManager } from './hyosung-cash-receipt.manager';
import { cashReceipts, charges, cmsMembers, cmsWithdrawals, paymentIntents, refunds } from '../../schema';
import { CmsApiResult, HyosungCashReceipt } from '../../cms/cms-api.client';

const WITHDRAWAL_ID = '44444444-4444-4444-8444-444444444444';
const CHARGE_ID = '22222222-2222-4222-8222-222222222222';
const INTENT_ID = '11111111-1111-4111-8111-111111111111';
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

const unavailable: CmsResult = { ok: false, error: { code: 'CMS_NETWORK_ERROR', message: 'timeout' }, statusCode: 503 };
const notFound: CmsResult = { ok: false, error: { code: '404', message: 'not found' }, statusCode: 404 };
const rejected: CmsResult = { ok: false, error: { code: 'INVALID', message: 'bad number' }, statusCode: 400 };

/**
 * 테이블별로 행을 돌려주는 가짜 db. where 조건은 읽지 않는다.
 * cash_receipts: 잠금 조회(.for)는 마지막 행, 정렬 조회(.orderBy)는 PENDING 행, 그 밖은 PENDING·ISSUED 행.
 * update 는 마지막으로 잠근 행에 반영된다.
 */
function makeContext(
  opts: {
    member?: { cashReceiptNumber: string | null } | null;
    withdrawalStatus?: string;
    intentStatus?: string;
    chargeAmount?: number;
    succeededRefunds?: number[];
    receipts?: ReceiptRow[];
    insertError?: Error;
  } = {},
) {
  const receipts: ReceiptRow[] = opts.receipts ?? [];
  let locked: ReceiptRow | undefined;
  const updates: Array<Record<string, unknown>> = [];

  const withdrawal = {
    id: WITHDRAWAL_ID,
    cmsMemberId: 'm-1',
    chargeId: CHARGE_ID,
    intentId: INTENT_ID,
    amount: opts.chargeAmount ?? 4990,
    status: opts.withdrawalStatus ?? 'SUCCEEDED',
  };
  const member = opts.member === undefined ? { cmsMemberId: 'm-1', cashReceiptNumber: '01012345678' } : opts.member;

  const rowsFor = (table: unknown, mode: { locked: boolean; ordered: boolean }): unknown[] => {
    if (table === cmsWithdrawals) return [withdrawal];
    if (table === charges) return [{ id: CHARGE_ID, intentId: INTENT_ID, amount: opts.chargeAmount ?? 4990 }];
    if (table === paymentIntents)
      return [{ id: INTENT_ID, userId: 'user-1', status: opts.intentStatus ?? 'SUCCEEDED' }];
    if (table === cmsMembers) return member ? [member] : [];
    if (table === refunds) return (opts.succeededRefunds ?? []).map((amount) => ({ amount }));
    if (table === cashReceipts) {
      if (mode.locked) {
        locked = receipts[receipts.length - 1];

        return locked ? [{ ...locked }] : [];
      }
      if (mode.ordered) return receipts.filter((r) => r.status === 'PENDING').map((r) => ({ ...r }));

      return receipts.filter((r) => r.status === 'PENDING' || r.status === 'ISSUED');
    }

    return [];
  };

  const query = (table: unknown) => {
    const mode = { locked: false, ordered: false };
    const builder = {
      innerJoin: () => builder,
      where: () => builder,
      orderBy: () => {
        mode.ordered = true;

        return builder;
      },
      limit: () => builder,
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
        where: () => {
          updates.push(vals);
          if (locked) Object.assign(locked, vals);

          return Promise.resolve();
        },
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

      expect(receipts[0]).toMatchObject({ status: 'CANCELED', canceledAmount: 4990 });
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
  });
});
