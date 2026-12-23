import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { ConflictException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { cashReceipts, charges, cmsWithdrawals, refunds, walletSchema } from '../../schema';
import { HyosungCashReceipt } from '../../cms/cms-api.client';
import { HyosungCashReceiptManager } from './hyosung-cash-receipt.manager';

// 실행: wallet 마이그레이션을 적용한 스크래치 DB 로 DATABASE_URL=… REQUIRE_WALLET_DB=1 npx jest <이 파일>
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

if (process.env.REQUIRE_WALLET_DB === '1' && !DATABASE_URL) {
  throw new Error('REQUIRE_WALLET_DB=1 인데 DATABASE_URL 이 없습니다');
}

describeIfDb('HyosungCashReceiptManager 후보 SQL (실 Postgres)', () => {
  jest.setTimeout(60_000);

  const ORIGINAL = process.env.HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED;
  let sql: postgres.Sql;
  let manager: HyosungCashReceiptManager;
  const intentIds: string[] = [];
  const memberIds: string[] = [];
  let methodId: string;
  let billingMethodId: string;

  beforeAll(async () => {
    process.env.HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED = 'true';
    sql = postgres(DATABASE_URL as string, { max: 1, onnotice: () => undefined });
    const db = drizzle(sql, { schema: walletSchema });
    const dbService = { db, run: (fn: (tx: unknown) => Promise<unknown>) => db.transaction(fn) };
    manager = new HyosungCashReceiptManager(
      dbService as unknown as ConstructorParameters<typeof HyosungCashReceiptManager>[0],
      {} as unknown as ConstructorParameters<typeof HyosungCashReceiptManager>[1],
    );

    methodId = randomUUID();
    billingMethodId = randomUUID();
    await sql`insert into payment_methods (id, user_id, type) values (${methodId}, 'itest-user', 'CMS_BATCH')`;
    await sql`insert into billing_methods (id, user_id, provider_type) values (${billingMethodId}, 'itest-user', 'HYOSUNG_CMS')`;
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    if (intentIds.length === 0) return;

    await sql`delete from cash_receipts where intent_id in ${sql(intentIds)}`;
    await sql`delete from refunds where intent_id in ${sql(intentIds)}`;
    await sql`delete from cms_withdrawals where intent_id in ${sql(intentIds)}`;
    await sql`delete from charges where intent_id in ${sql(intentIds)}`;
    await sql`delete from payment_intents where id in ${sql(intentIds)}`;
    intentIds.length = 0;
    if (memberIds.length > 0) await sql`delete from cms_members where cms_member_id in ${sql(memberIds)}`;
    memberIds.length = 0;
  });

  afterAll(async () => {
    process.env.HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED = ORIGINAL;
    await sql`delete from billing_methods where id = ${billingMethodId}`;
    await sql`delete from payment_methods where id = ${methodId}`;
    await sql.end();
  });

  async function intent(status = 'AUTHORIZED'): Promise<string> {
    const id = randomUUID();
    intentIds.push(id);
    await sql`
      insert into payment_intents (id, user_id, payable_amount, currency, status, client_secret, expires_at)
      values (${id}, 'itest-user', 10000, 'KRW', ${status}, ${randomUUID()}, now() + interval '1 day')`;

    return id;
  }

  async function charge(
    intentId: string,
    operation: 'AUTHORIZE' | 'CAPTURE' = 'AUTHORIZE',
    requestPayload: Record<string, unknown> | null = null,
  ): Promise<string> {
    const id = randomUUID();
    await sql`
      insert into charges (id, intent_id, payment_method_id, amount, currency, operation, status, provider_idempotency_key, request_payload)
      values (${id}, ${intentId}, ${methodId}, 10000, 'KRW', ${operation}, 'SUCCEEDED', ${randomUUID()}, ${requestPayload ? JSON.stringify(requestPayload) : null}::jsonb)`;

    return id;
  }

  async function refund(intentId: string, chargeId: string, amount: number, status = 'SUCCEEDED'): Promise<void> {
    await sql`
      insert into refunds (id, charge_id, intent_id, amount, currency, status)
      values (${randomUUID()}, ${chargeId}, ${intentId}, ${amount}, 'KRW', ${status})`;
  }

  async function receipt(
    intentId: string,
    chargeId: string,
    fields: {
      provider?: string;
      status?: string;
      attentionReason?: string;
      marker?: boolean;
      reconcile?: boolean;
      updatedAt?: string;
    },
  ): Promise<void> {
    const payload = fields.marker
      ? JSON.stringify({ hyosungCancel: { requestedAt: '2026-01-01T00:00:00.000Z' } })
      : fields.reconcile
        ? JSON.stringify({ hyosungReconcile: '2026-01-01T00:00:00.000Z' })
        : null;
    await sql`
      insert into cash_receipts (id, charge_id, intent_id, user_id, type, customer_identity_number, amount, currency, status, provider, provider_receipt_id, attention_reason, request_payload, updated_at)
      values (${randomUUID()}, ${chargeId}, ${intentId}, 'itest-user', '소득공제', '01012345678', 10000, 'KRW',
        ${fields.status ?? 'ISSUED'}, ${fields.provider ?? 'HYOSUNG_CMS'}, ${randomUUID().replace(/-/g, '').slice(0, 20)},
        ${fields.attentionReason ?? null}, ${payload}::jsonb, ${fields.updatedAt ?? '2026-01-01 00:00:00+00'}::timestamptz)`;
  }

  /** 출금 성공 한 건. id 를 정해 주면 그 순서로 줍는다. */
  async function withdrawal(
    opts: {
      id?: string;
      status?: string;
      intentStatus?: string;
      receiptNumber?: string | null;
    } = {},
  ): Promise<{ id: string; intentId: string; chargeId: string }> {
    const intentId = await intent(opts.intentStatus);
    const chargeId = await charge(intentId);
    const memberId = `it-${randomUUID().slice(0, 16)}`;
    memberIds.push(memberId);
    await sql`
      insert into cms_members (billing_method_id, user_id, cms_member_id, payment_company, payer_name, payer_number, cash_receipt_number)
      values (${billingMethodId}, 'itest-user', ${memberId}, '004', '홍길동', '900101', ${opts.receiptNumber === undefined ? '01012345678' : opts.receiptNumber})`;
    const id = opts.id ?? randomUUID();
    await sql`
      insert into cms_withdrawals (id, cms_member_id, transaction_id, charge_id, intent_id, payment_date, amount, status)
      values (${id}, ${memberId}, ${randomUUID().slice(0, 30)}, ${chargeId}, ${intentId}, '20261209', 10000, ${opts.status ?? 'SUCCEEDED'})`;

    return { id, intentId, chargeId };
  }

  async function swept(limit = 50, deadline?: number): Promise<string[]> {
    const issue = jest.spyOn(manager, 'issueForWithdrawal').mockResolvedValue();
    await manager.sweepMissedIssues(limit, deadline);

    return issue.mock.calls.map(([id]) => id);
  }

  describe('sweepMissedIssues 후보', () => {
    it('picks a plain SUCCEEDED withdrawal and a partially refunded one', async () => {
      const plain = await withdrawal();
      const partial = await withdrawal();
      await refund(partial.intentId, partial.chargeId, 4000);
      await refund(partial.intentId, partial.chargeId, 6000, 'FAILED');

      expect(await swept()).toEqual(expect.arrayContaining([plain.id, partial.id]));
    });

    it('skips a withdrawal that is not SUCCEEDED', async () => {
      const w = await withdrawal({ status: 'PROCESSING' });

      expect(await swept()).not.toContain(w.id);
    });

    it('skips a member without a cash receipt number', async () => {
      const w = await withdrawal({ receiptNumber: null });

      expect(await swept()).not.toContain(w.id);
    });

    it('skips a member whose cash receipt number is an empty string', async () => {
      const w = await withdrawal({ receiptNumber: '' });

      expect(await swept()).not.toContain(w.id);
    });

    it('skips a canceled or failed intent', async () => {
      const canceled = await withdrawal({ intentStatus: 'CANCELED' });
      const failed = await withdrawal({ intentStatus: 'FAILED' });

      const ids = await swept();

      expect(ids).not.toContain(canceled.id);
      expect(ids).not.toContain(failed.id);
    });

    it('skips an intent that already has a Hyosung row of any status', async () => {
      const w = await withdrawal();
      await receipt(w.intentId, w.chargeId, { status: 'FAILED' });

      expect(await swept()).not.toContain(w.id);
    });

    it('skips a charge fully refunded on the authorize charge', async () => {
      const w = await withdrawal();
      await refund(w.intentId, w.chargeId, 6000);
      await refund(w.intentId, w.chargeId, 4000);

      expect(await swept()).not.toContain(w.id);
    });

    it('skips a charge fully refunded on its capture charge', async () => {
      const w = await withdrawal();
      const captureId = await charge(w.intentId, 'CAPTURE', { authorizeChargeId: w.chargeId });
      await refund(w.intentId, captureId, 10000);

      expect(await swept()).not.toContain(w.id);
    });

    it('skips a charge whose leg already has a live receipt of another provider', async () => {
      const w = await withdrawal();
      const captureId = await charge(w.intentId, 'CAPTURE', { authorizeChargeId: w.chargeId });
      await receipt(w.intentId, captureId, { provider: 'TOSS', status: 'ISSUED' });

      expect(await swept()).not.toContain(w.id);
    });

    it('a fully refunded withdrawal ahead of a real target does not use up the run', async () => {
      const refunded = await withdrawal({ id: '00000000-0000-4000-8000-000000000001' });
      await refund(refunded.intentId, refunded.chargeId, 10000);
      const target = await withdrawal({ id: '00000000-0000-4000-8000-000000000002' });
      let now = Date.now();
      const deadline = now + 1_000;
      jest.spyOn(Date, 'now').mockImplementation(() => now);
      const issue = jest.spyOn(manager, 'issueForWithdrawal').mockImplementation(() => {
        now = deadline + 1;

        return Promise.resolve();
      });

      await manager.sweepMissedIssues(1, deadline);

      expect(issue.mock.calls.map(([id]) => id)).toEqual([target.id]);
    });
  });

  describe('reconcileFlagged 후보', () => {
    it('walks least recently touched first through microsecond ties without repeats', async () => {
      const make = async () => {
        const intentId = await intent();

        return { intentId, chargeId: await charge(intentId) };
      };
      const a = await make();
      const b = await make();
      const tieX = await make();
      const tieY = await make();
      const deferred = await make();
      const unmarked = await make();
      const touchedThisRun = await make();

      await receipt(a.intentId, a.chargeId, { marker: true, updatedAt: '2026-01-01 00:00:00.000002+00' });
      await receipt(b.intentId, b.chargeId, { marker: true, updatedAt: '2026-01-01 00:00:00.000001+00' });
      await receipt(tieX.intentId, tieX.chargeId, { marker: true, updatedAt: '2026-01-01 00:00:00.000003+00' });
      await receipt(tieY.intentId, tieY.chargeId, { marker: true, updatedAt: '2026-01-01 00:00:00.000003+00' });
      // 같은 결제분의 더 늦은 행은 그 결제분을 한 번만, 가장 이른 시각으로 세운다
      await receipt(tieY.intentId, tieY.chargeId, {
        status: 'CANCELED',
        attentionReason: 'REISSUE_PENDING',
        updatedAt: '2026-01-01 00:00:09+00',
      });
      await receipt(deferred.intentId, deferred.chargeId, {
        status: 'CANCELED',
        attentionReason: 'REISSUE_PENDING',
        updatedAt: '2026-01-01 00:00:00.000004+00',
      });
      await receipt(unmarked.intentId, unmarked.chargeId, { updatedAt: '2026-01-01 00:00:00+00' });
      await receipt(touchedThisRun.intentId, touchedThisRun.chargeId, {
        marker: true,
        updatedAt: new Date(Date.now() + 60_000).toISOString(),
      });
      const ours = new Set([a, b, tieX, tieY, deferred, unmarked, touchedThisRun].map((x) => x.chargeId));
      const reconcile = jest.spyOn(manager, 'reconcileCharge').mockResolvedValue();

      await manager.reconcileFlagged(1);

      const ties = [tieX.chargeId, tieY.chargeId].sort();
      const seen = reconcile.mock.calls.map(([id]) => id).filter((id) => ours.has(id));
      expect(seen).toEqual([b.chargeId, a.chargeId, ...ties, deferred.chargeId]);
    });

    it('picks receipts marked for reconcile even while the switch is off', async () => {
      process.env.HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED = 'false';
      const intentId = await intent();
      const chargeId = await charge(intentId);
      const canceledIntent = await intent();
      const canceledCharge = await charge(canceledIntent);
      await receipt(intentId, chargeId, { reconcile: true });
      await receipt(canceledIntent, canceledCharge, { status: 'CANCELED', reconcile: true });
      const reconcile = jest.spyOn(manager, 'reconcileCharge').mockResolvedValue();

      await manager.reconcileFlagged();
      process.env.HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED = 'true';

      const seen = reconcile.mock.calls.map(([id]) => id);
      expect(seen).toContain(chargeId);
      expect(seen).not.toContain(canceledCharge);
    });

    it('leaves deferred reissues alone while the switch is off', async () => {
      process.env.HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED = 'false';
      const intentId = await intent();
      const chargeId = await charge(intentId);
      await receipt(intentId, chargeId, { status: 'CANCELED', attentionReason: 'REISSUE_PENDING' });
      const reconcile = jest.spyOn(manager, 'reconcileCharge').mockResolvedValue();

      await manager.reconcileFlagged();
      process.env.HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED = 'true';

      expect(reconcile.mock.calls.map(([id]) => id)).not.toContain(chargeId);
    });
  });

  describe('관리자 확인 필요 목록·다시 맞추기', () => {
    const auditIds: string[] = [];
    const AUDIT_CRON = 'hyosung-cash-receipt-audit';
    let hyosung: Map<string, HyosungCashReceipt>;
    let sent: Array<{ cashReceiptId: string; receiptNumber: string; totalAmount: number }>;
    let rejectIds: Set<string>;
    let client: Record<string, jest.Mock>;
    let admin: HyosungCashReceiptManager;

    beforeEach(() => {
      hyosung = new Map();
      sent = [];
      rejectIds = new Set();
      client = {
        getCashReceipt: jest.fn((id: string) => {
          const found = hyosung.get(id);

          return Promise.resolve(
            found
              ? { ok: true, data: { cashReceipt: found } }
              : { ok: false, statusCode: 404, error: { code: 'NOT_FOUND', message: '' } },
          );
        }),
        issueCashReceipt: jest.fn((dto: { cashReceiptId: string; receiptNumber: string; totalAmount: number }) => {
          sent.push(dto);
          if (rejectIds.has(dto.cashReceiptId)) {
            return Promise.resolve({
              ok: false,
              statusCode: 400,
              error: { code: 'INVALID', message: '010-1234-5678 번호가 올바르지 않습니다' },
            });
          }
          const issued = { cashReceiptId: dto.cashReceiptId, status: '발급 완료', totalAmount: dto.totalAmount };
          hyosung.set(dto.cashReceiptId, issued);

          return Promise.resolve({ ok: true, data: { cashReceipt: issued } });
        }),
        cancelCashReceipt: jest.fn((id: string) => {
          const canceled = { ...hyosung.get(id), cashReceiptId: id, status: '취소 완료' };
          hyosung.set(id, canceled);

          return Promise.resolve({ ok: true, data: { cashReceipt: canceled } });
        }),
      };
      const db = drizzle(sql, { schema: walletSchema });
      admin = new HyosungCashReceiptManager(
        { db, run: (fn: (tx: unknown) => Promise<unknown>) => db.transaction(fn) } as unknown as ConstructorParameters<
          typeof HyosungCashReceiptManager
        >[0],
        client as unknown as ConstructorParameters<typeof HyosungCashReceiptManager>[1],
      );
    });

    afterEach(async () => {
      if (auditIds.length > 0) {
        await sql`delete from hyosung_cash_receipt_audits where provider_receipt_id in ${sql(auditIds)}`;
      }
      auditIds.length = 0;
      await sql`delete from cron_runs where name = ${AUDIT_CRON}`;
    });

    function providerId(): string {
      const id = randomUUID().replace(/-/g, '').slice(0, 20);
      auditIds.push(id);

      return id;
    }

    async function flagged(
      intentId: string,
      chargeId: string,
      fields: {
        status: string;
        amount?: number;
        reason?: string | null;
        attentionAt?: string;
        errorMessage?: string;
        response?: Record<string, unknown>;
      },
    ): Promise<{ id: string; providerReceiptId: string }> {
      const id = randomUUID();
      const providerReceiptId = providerId();
      await sql`
        insert into cash_receipts (id, charge_id, intent_id, user_id, type, customer_identity_number, amount, currency, status, provider,
          provider_receipt_id, attention_reason, attention_at, error_message, response_payload, attempt_count, last_attempt_at)
        values (${id}, ${chargeId}, ${intentId}, 'itest-user', '소득공제', '01012345678', ${fields.amount ?? 10000}, 'KRW', ${fields.status},
          'HYOSUNG_CMS', ${providerReceiptId}, ${fields.reason ?? null}, ${fields.reason ? (fields.attentionAt ?? '2026-12-01 00:00:00+00') : null}::timestamptz,
          ${fields.errorMessage ?? null}, ${fields.response ? JSON.stringify(fields.response) : null}::jsonb, 2, '2026-12-01 00:00:00+00')`;

      return { id, providerReceiptId };
    }

    async function openAudit(providerReceiptId: string, receiptId: string | null, reason: string, foundAt: string) {
      if (!auditIds.includes(providerReceiptId)) auditIds.push(providerReceiptId);
      await sql`
        insert into hyosung_cash_receipt_audits (provider_receipt_id, receipt_id, reason, hyosung_status, hyosung_amount, found_at)
        values (${providerReceiptId}, ${receiptId}, ${reason}, '발급 완료', 4990, ${foundAt}::timestamptz)`;
    }

    async function rowsOf(intentId: string) {
      return sql<
        Array<{
          id: string;
          status: string;
          amount: number;
          attention_reason: string | null;
          customer_identity_number: string;
          replaces_receipt_id: string | null;
        }>
      >`select id, status, amount, attention_reason, customer_identity_number, replaces_receipt_id
        from cash_receipts where intent_id = ${intentId} order by created_at`;
    }

    async function auditResolvedAt(providerReceiptId: string) {
      const [row] = await sql<Array<{ resolved_at: string | null }>>`
        select resolved_at from hyosung_cash_receipt_audits where provider_receipt_id = ${providerReceiptId}`;

      return row.resolved_at;
    }

    it('lists only flagged rows and open findings, newest first, with payment and refund amounts', async () => {
      const w = await withdrawal();
      await refund(w.intentId, w.chargeId, 3000);
      const rejected = await flagged(w.intentId, w.chargeId, {
        status: 'FAILED',
        reason: 'ISSUE_REJECTED',
        attentionAt: '2026-12-03 00:00:00+00',
        errorMessage: '010-1234-5678 번호가 올바르지 않습니다',
      });
      await flagged(w.intentId, w.chargeId, { status: 'CANCELED', reason: null });
      const other = await withdrawal();
      const pending = await flagged(other.intentId, other.chargeId, {
        status: 'PENDING',
        reason: 'OUTCOME_UNKNOWN',
        attentionAt: '2026-12-02 00:00:00+00',
      });
      const stranger = providerId();
      await openAudit(stranger, null, 'ONLY_AT_HYOSUNG', '2026-12-04 00:00:00+00');
      const closed = providerId();
      await openAudit(closed, null, 'ONLY_AT_HYOSUNG', '2026-12-05 00:00:00+00');
      await sql`update hyosung_cash_receipt_audits set resolved_at = now() where provider_receipt_id = ${closed}`;

      const { data } = await admin.listAttention();

      expect(data.map((d) => d.providerReceiptId)).toEqual([
        stranger,
        rejected.providerReceiptId,
        pending.providerReceiptId,
      ]);
      expect(data[0]).toMatchObject({
        source: 'AUDIT',
        receiptId: null,
        userId: null,
        ours: null,
        theirs: { status: '발급 완료', amount: 4990 },
        reason: 'ONLY_AT_HYOSUNG',
        autoRetrying: false,
      });
      expect(data[1]).toMatchObject({
        source: 'RECEIPT',
        receiptId: rejected.id,
        userId: 'itest-user',
        paymentDate: '20261209',
        chargeAmount: 10000,
        refundedAmount: 3000,
        ours: { status: 'FAILED', amount: 10000 },
        theirs: null,
        reason: 'ISSUE_REJECTED',
        reasonMessage: '효성이 발급을 거절했어요',
        attemptCount: 2,
        autoRetrying: false,
      });
      expect(data[2]).toMatchObject({ reason: 'OUTCOME_UNKNOWN', autoRetrying: true });
      expect(JSON.stringify(data)).not.toContain('01012345678');
      expect(JSON.stringify(data)).not.toContain('010-1234-5678');

      const filtered = await admin.listAttention('ISSUE_REJECTED');
      expect(filtered.data.map((d) => d.receiptId)).toEqual([rejected.id]);
      await expect(admin.countAttention()).resolves.toEqual({ count: data.length });
    });

    it('reports the last successful audit run, not a later failed one', async () => {
      await expect(admin.listAttention()).resolves.toMatchObject({ lastAuditAt: null });

      await sql`
        insert into cron_runs (name, period_at, claimed_by, finished_at, outcome) values
          (${AUDIT_CRON}, '2026-12-07 21:00:00+00', 'itest', '2026-12-07 21:03:00+00', 'ok'),
          (${AUDIT_CRON}, '2026-12-08 21:00:00+00', 'itest', '2026-12-08 21:01:00+00', 'error')`;

      await expect(admin.listAttention()).resolves.toMatchObject({ lastAuditAt: '2026-12-07T21:03:00.000Z' });
    });

    it('retry clears a rejected cancel and reconciles to the refunded target', async () => {
      const w = await withdrawal();
      await refund(w.intentId, w.chargeId, 3000);
      const live = await flagged(w.intentId, w.chargeId, { status: 'ISSUED', reason: 'CANCEL_REJECTED' });
      hyosung.set(live.providerReceiptId, {
        cashReceiptId: live.providerReceiptId,
        status: '발급 완료',
        totalAmount: 10000,
      });

      await expect(admin.retry(live.id)).resolves.toEqual({
        receiptId: live.id,
        status: 'CANCELED',
        attentionReason: null,
      });

      const rows = await rowsOf(w.intentId);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ id: live.id, status: 'CANCELED', attention_reason: null });
      expect(rows[1]).toMatchObject({ status: 'ISSUED', amount: 7000, replaces_receipt_id: live.id });
      expect(client.cancelCashReceipt).toHaveBeenCalledWith(live.providerReceiptId, '현금결제취소');
    });

    it('retry on a rejected issue reissues with a new id and the member number of now', async () => {
      const w = await withdrawal();
      const failed = await flagged(w.intentId, w.chargeId, { status: 'FAILED', reason: 'ISSUE_REJECTED' });
      await sql`update cms_members set cash_receipt_number = '01099998888' where cms_member_id = (
        select cms_member_id from cms_withdrawals where id = ${w.id})`;

      const result = await admin.retry(failed.id);

      expect(result.receiptId).not.toBe(failed.id);
      expect(result).toMatchObject({ status: 'ISSUED', attentionReason: null });
      const rows = await rowsOf(w.intentId);
      expect(rows[0]).toMatchObject({ id: failed.id, status: 'FAILED', attention_reason: null });
      expect(rows[1]).toMatchObject({
        id: result.receiptId,
        status: 'ISSUED',
        amount: 10000,
        customer_identity_number: '01099998888',
        replaces_receipt_id: failed.id,
      });
      expect(sent).toHaveLength(1);
      expect(sent[0].receiptNumber).toBe('01099998888');
      expect(sent[0].cashReceiptId).not.toBe(failed.providerReceiptId);
    });

    it('retry on a rejected issue that Hyosung actually issued adopts it instead of issuing again', async () => {
      const w = await withdrawal();
      const failed = await flagged(w.intentId, w.chargeId, { status: 'FAILED', reason: 'ISSUE_REJECTED' });
      hyosung.set(failed.providerReceiptId, {
        cashReceiptId: failed.providerReceiptId,
        status: '발급 완료',
        totalAmount: 10000,
      });

      await expect(admin.retry(failed.id)).resolves.toEqual({
        receiptId: failed.id,
        status: 'ISSUED',
        attentionReason: null,
      });
      expect(client.issueCashReceipt).not.toHaveBeenCalled();
      expect(await rowsOf(w.intentId)).toHaveLength(1);
    });

    it('audit retry adopts a cancel done at Hyosung, reissues the amount still owed and resolves', async () => {
      const w = await withdrawal();
      const live = await flagged(w.intentId, w.chargeId, { status: 'ISSUED', reason: null });
      await openAudit(live.providerReceiptId, live.id, 'STATUS_MISMATCH', '2026-12-08 21:00:00+00');
      hyosung.set(live.providerReceiptId, {
        cashReceiptId: live.providerReceiptId,
        status: '취소 완료',
        totalAmount: 10000,
      });

      await expect(admin.retryAudit(live.providerReceiptId)).resolves.toEqual({
        providerReceiptId: live.providerReceiptId,
        resolved: true,
      });

      const rows = await rowsOf(w.intentId);
      expect(rows.map((r) => [r.status, r.amount, r.attention_reason])).toEqual([
        ['CANCELED', 10000, null],
        ['ISSUED', 10000, null],
      ]);
      expect(rows[1].replaces_receipt_id).toBe(live.id);
      expect(await auditResolvedAt(live.providerReceiptId)).not.toBeNull();
    });

    it('with the switch off a Hyosung cancel waits as REISSUE_PENDING, the finding stays open and nothing claims auto retry', async () => {
      process.env.HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED = 'false';
      try {
        const w = await withdrawal();
        const live = await flagged(w.intentId, w.chargeId, { status: 'ISSUED', reason: null });
        await openAudit(live.providerReceiptId, live.id, 'STATUS_MISMATCH', '2026-12-08 21:00:00+00');
        hyosung.set(live.providerReceiptId, {
          cashReceiptId: live.providerReceiptId,
          status: '취소 완료',
          totalAmount: 10000,
        });

        await expect(admin.retryAudit(live.providerReceiptId)).resolves.toEqual({
          providerReceiptId: live.providerReceiptId,
          resolved: false,
        });

        expect(await rowsOf(w.intentId)).toEqual([
          expect.objectContaining({ status: 'CANCELED', attention_reason: 'REISSUE_PENDING' }),
        ]);
        expect(await auditResolvedAt(live.providerReceiptId)).toBeNull();
        const { data } = await admin.listAttention('REISSUE_PENDING');
        expect(data.find((d) => d.receiptId === live.id)).toMatchObject({ autoRetrying: false });
        await expect(admin.retry(live.id)).rejects.toThrow('발급 스위치가 켜지면');
      } finally {
        process.env.HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED = 'true';
      }
    });

    it('audit retry clears a rejected cancel and runs the reconciliation before resolving an amount finding', async () => {
      const w = await withdrawal();
      await refund(w.intentId, w.chargeId, 3000);
      const live = await flagged(w.intentId, w.chargeId, { status: 'ISSUED', reason: 'CANCEL_REJECTED' });
      await openAudit(live.providerReceiptId, live.id, 'AMOUNT_MISMATCH', '2026-12-08 21:00:00+00');
      hyosung.set(live.providerReceiptId, {
        cashReceiptId: live.providerReceiptId,
        status: '발급 완료',
        totalAmount: 10000,
      });

      await expect(admin.retryAudit(live.providerReceiptId)).resolves.toMatchObject({ resolved: true });

      const rows = await rowsOf(w.intentId);
      expect(rows.map((r) => [r.status, r.amount, r.attention_reason])).toEqual([
        ['CANCELED', 10000, null],
        ['ISSUED', 7000, null],
      ]);
      expect(await auditResolvedAt(live.providerReceiptId)).not.toBeNull();
    });

    async function pendingFoundCanceled(): Promise<{ intentId: string; id: string }> {
      const w = await withdrawal();
      await refund(w.intentId, w.chargeId, 3000);
      const a = await flagged(w.intentId, w.chargeId, { status: 'PENDING', reason: null });
      hyosung.set(a.providerReceiptId, { cashReceiptId: a.providerReceiptId, status: '취소 완료', totalAmount: 10000 });

      await admin.resolvePending();
      expect(await rowsOf(w.intentId)).toEqual([
        expect.objectContaining({ id: a.id, status: 'CANCELED', attention_reason: 'STATUS_MISMATCH' }),
      ]);

      return { intentId: w.intentId, id: a.id };
    }

    it('retry on a pending receipt found canceled reissues the amount still owed', async () => {
      const { intentId, id } = await pendingFoundCanceled();

      await admin.retry(id);

      const rows = await rowsOf(intentId);
      expect(rows.map((r) => [r.status, r.amount, r.attention_reason])).toEqual([
        ['CANCELED', 10000, null],
        ['ISSUED', 7000, null],
      ]);
      expect(rows[1].replaces_receipt_id).toBe(id);
    });

    it('retry on a pending receipt found canceled leaves REISSUE_PENDING while the switch is off', async () => {
      const { intentId, id } = await pendingFoundCanceled();
      process.env.HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED = 'false';
      try {
        await admin.retry(id);
      } finally {
        process.env.HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED = 'true';
      }

      expect(await rowsOf(intentId)).toEqual([
        expect.objectContaining({ id, status: 'CANCELED', attention_reason: 'REISSUE_PENDING' }),
      ]);

      await admin.reconcileFlagged();

      const rows = await rowsOf(intentId);
      expect(rows.map((r) => [r.status, r.amount, r.attention_reason])).toEqual([
        ['CANCELED', 10000, null],
        ['ISSUED', 7000, null],
      ]);
    });

    it('retry keeps the flag and points to the replacement when the replacement failed and money is still owed', async () => {
      const w = await withdrawal();
      await refund(w.intentId, w.chargeId, 3000);
      const a = await flagged(w.intentId, w.chargeId, { status: 'CANCELED', reason: 'STATUS_MISMATCH' });
      const b = await flagged(w.intentId, w.chargeId, { status: 'FAILED', reason: 'ISSUE_REJECTED', amount: 7000 });
      await sql`update cash_receipts set replaces_receipt_id = ${a.id} where id = ${b.id}`;
      hyosung.set(a.providerReceiptId, { cashReceiptId: a.providerReceiptId, status: '취소 완료', totalAmount: 10000 });

      const error: unknown = await admin.retry(a.id).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect(error instanceof ConflictException && error.getResponse()).toMatchObject({
        error: 'CASH_RECEIPT_REPLACEMENT_NOT_LIVE',
        replacementReceiptId: b.id,
      });
      const rows = await rowsOf(w.intentId);
      expect(rows.find((r) => r.id === a.id)).toMatchObject({
        status: 'CANCELED',
        attention_reason: 'STATUS_MISMATCH',
      });
      expect(rows).toHaveLength(2);
      const { data } = await admin.listAttention();
      expect(data.find((d) => d.receiptId === b.id)).toMatchObject({
        source: 'RECEIPT',
        reason: 'ISSUE_REJECTED',
        autoRetrying: false,
      });
    });

    async function markersOf(intentId: string) {
      return sql<Array<{ status: string; amount: number; request_payload: Record<string, unknown> | null }>>`
        select status, amount, request_payload from cash_receipts where intent_id = ${intentId} order by created_at`;
    }

    // 같은 밀리초에 찍힌 행은 회차 시작 시각보다 늦게 보여 다음 회차로 밀린다
    async function backdate(intentId: string): Promise<void> {
      await sql`update cash_receipts set updated_at = updated_at - interval '1 minute' where intent_id = ${intentId}`;
    }

    async function refundAndMark(intentId: string, chargeId: string, amount: number): Promise<void> {
      const db = drizzle(sql, { schema: walletSchema });
      await db.transaction(async (tx) => {
        await tx
          .insert(refunds)
          .values({ id: randomUUID(), chargeId, intentId, amount, currency: 'KRW', status: 'SUCCEEDED' });
        await admin.markForReconcile(tx, chargeId);
      });
    }

    it('a refund whose task died before reconciling is picked by the cron through its marker', async () => {
      const w = await withdrawal();
      const live = await flagged(w.intentId, w.chargeId, { status: 'ISSUED', reason: null });
      hyosung.set(live.providerReceiptId, {
        cashReceiptId: live.providerReceiptId,
        status: '발급 완료',
        totalAmount: 10000,
      });

      await refundAndMark(w.intentId, w.chargeId, 3000);

      const [marked] = await markersOf(w.intentId);
      expect(marked.request_payload).toHaveProperty('hyosungReconcile');
      expect(client.cancelCashReceipt).not.toHaveBeenCalled();

      await backdate(w.intentId);
      await admin.reconcileFlagged();

      const rows = await markersOf(w.intentId);
      expect(rows.map((r) => [r.status, r.amount])).toEqual([
        ['CANCELED', 10000],
        ['ISSUED', 7000],
      ]);
      expect(rows.every((r) => !r.request_payload || !('hyosungReconcile' in r.request_payload))).toBe(true);

      await admin.reconcileFlagged();
      expect(client.cancelCashReceipt).toHaveBeenCalledTimes(1);
    });

    it('a marker on a receipt already at the target is cleared without calling Hyosung', async () => {
      const w = await withdrawal();
      await refund(w.intentId, w.chargeId, 3000);
      await flagged(w.intentId, w.chargeId, { status: 'ISSUED', reason: null, amount: 7000 });
      await sql`update cash_receipts set request_payload = '{"keep": 1}'::jsonb where intent_id = ${w.intentId}`;
      const db = drizzle(sql, { schema: walletSchema });
      await db.transaction((tx) => admin.markForReconcile(tx, w.chargeId));
      expect((await markersOf(w.intentId))[0].request_payload).toHaveProperty('hyosungReconcile');

      await backdate(w.intentId);
      await admin.reconcileFlagged();

      const [row] = await markersOf(w.intentId);
      expect(row.request_payload).toEqual({ keep: 1 });
      expect(client.cancelCashReceipt).not.toHaveBeenCalled();
      expect(client.getCashReceipt).not.toHaveBeenCalled();
    });

    it('refunds landing past the three-round cap leave a marker the cron finishes', async () => {
      const w = await withdrawal();
      await refund(w.intentId, w.chargeId, 1000);
      const live = await flagged(w.intentId, w.chargeId, { status: 'ISSUED', reason: null });
      hyosung.set(live.providerReceiptId, {
        cashReceiptId: live.providerReceiptId,
        status: '발급 완료',
        totalAmount: 10000,
      });
      const issue = client.issueCashReceipt.getMockImplementation() as (dto: {
        cashReceiptId: string;
        receiptNumber: string;
        totalAmount: number;
      }) => Promise<unknown>;
      let landing = 3;
      client.issueCashReceipt.mockImplementation(
        async (dto: { cashReceiptId: string; receiptNumber: string; totalAmount: number }) => {
          if (landing > 0) {
            landing--;
            await refund(w.intentId, w.chargeId, 1000);
          }

          return issue(dto);
        },
      );

      await admin.reconcileCharge(w.chargeId);

      const afterCap = await markersOf(w.intentId);
      const capLive = afterCap.filter((r) => r.status === 'ISSUED');
      expect(capLive).toHaveLength(1);
      expect(capLive[0].amount).toBe(7000);
      expect(capLive[0].request_payload).toHaveProperty('hyosungReconcile');

      await backdate(w.intentId);
      await admin.reconcileFlagged();

      const rows = await markersOf(w.intentId);
      const finalLive = rows.filter((r) => r.status === 'ISSUED');
      expect(finalLive).toHaveLength(1);
      expect(finalLive[0].amount).toBe(6000);
      expect(rows.every((r) => !r.request_payload || !('hyosungReconcile' in r.request_payload))).toBe(true);
    });

    it('a refund stamping its marker while reconcile settles a cancel on the same charge both finish', async () => {
      const w = await withdrawal();
      await refund(w.intentId, w.chargeId, 1000);
      const live = await flagged(w.intentId, w.chargeId, { status: 'ISSUED', reason: null });
      hyosung.set(live.providerReceiptId, {
        cashReceiptId: live.providerReceiptId,
        status: '발급 완료',
        totalAmount: 10000,
      });

      const options = { max: 1, onnotice: () => undefined, connection: { lock_timeout: 5000 } };
      const reconcileSql = postgres(DATABASE_URL as string, options);
      const refundSql = postgres(DATABASE_URL as string, options);
      try {
        const reconcileDb = drizzle(reconcileSql, { schema: walletSchema });
        const refundDb = drizzle(refundSql, { schema: walletSchema });
        const reconciler = new HyosungCashReceiptManager(
          {
            db: reconcileDb,
            run: (fn: (tx: unknown) => Promise<unknown>) => reconcileDb.transaction(fn),
          } as unknown as ConstructorParameters<typeof HyosungCashReceiptManager>[0],
          client as unknown as ConstructorParameters<typeof HyosungCashReceiptManager>[1],
        );
        const [{ pid }] = await reconcileSql<Array<{ pid: number }>>`select pg_backend_pid() as pid`;

        let release!: () => void;
        const stamp = new Promise<void>((resolve) => (release = resolve));
        let refunding: Promise<unknown> | undefined;
        const cancel = client.cancelCashReceipt.getMockImplementation() as (id: string) => Promise<unknown>;
        client.cancelCashReceipt.mockImplementation(async (id: string) => {
          let chargeLocked!: () => void;
          const held = new Promise<void>((resolve) => (chargeLocked = resolve));
          refunding = refundDb.transaction(async (tx) => {
            await tx.select({ id: charges.id }).from(charges).where(eq(charges.id, w.chargeId)).for('update');
            await tx.insert(refunds).values({
              id: randomUUID(),
              chargeId: w.chargeId,
              intentId: w.intentId,
              amount: 3000,
              currency: 'KRW',
              status: 'SUCCEEDED',
            });
            chargeLocked();
            await stamp;
            await reconciler.markForReconcile(tx, w.chargeId);
          });
          await held;

          return cancel(id);
        });

        const reconciling = reconciler.reconcileCharge(w.chargeId);
        await waitForLockWait(pid);
        release();

        const results = await Promise.allSettled([reconciling, refunding]);
        expect(results.map((r) => (r.status === 'rejected' ? causeOf(r.reason) : r.status))).toEqual([
          'fulfilled',
          'fulfilled',
        ]);

        const rows = await markersOf(w.intentId);
        expect(rows.map((r) => [r.status, r.amount])).toEqual([
          ['CANCELED', 10000],
          ['ISSUED', 6000],
        ]);
      } finally {
        await reconcileSql.end();
        await refundSql.end();
      }
    });

    it('an admin replacement retry and a settlement-shaped withdrawal then charge update on the same payment both finish', async () => {
      const w = await withdrawal();
      const failed = await flagged(w.intentId, w.chargeId, { status: 'FAILED', reason: 'ISSUE_REJECTED' });

      const options = { max: 1, onnotice: () => undefined, connection: { lock_timeout: 5000 } };
      const retrySql = postgres(DATABASE_URL as string, options);
      const pollerSql = postgres(DATABASE_URL as string, options);
      try {
        const retryDb = drizzle(retrySql, { schema: walletSchema });
        const pollerDb = drizzle(pollerSql, { schema: walletSchema });
        const retrier = new HyosungCashReceiptManager(
          {
            db: retryDb,
            run: (fn: (tx: unknown) => Promise<unknown>) => retryDb.transaction(fn),
          } as unknown as ConstructorParameters<typeof HyosungCashReceiptManager>[0],
          client as unknown as ConstructorParameters<typeof HyosungCashReceiptManager>[1],
        );
        const [{ pid }] = await retrySql<Array<{ pid: number }>>`select pg_backend_pid() as pid`;

        let release!: () => void;
        const chargeTurn = new Promise<void>((resolve) => (release = resolve));
        let polling: Promise<unknown> | undefined;
        const lookup = client.getCashReceipt.getMockImplementation() as (id: string) => Promise<unknown>;
        client.getCashReceipt.mockImplementationOnce(async (id: string) => {
          let withdrawalLocked!: () => void;
          const held = new Promise<void>((resolve) => (withdrawalLocked = resolve));
          polling = pollerDb.transaction(async (tx) => {
            await tx.update(cmsWithdrawals).set({ updatedAt: new Date() }).where(eq(cmsWithdrawals.id, w.id));
            withdrawalLocked();
            await chargeTurn;
            await tx.update(charges).set({ updatedAt: new Date() }).where(eq(charges.id, w.chargeId));
          });
          await held;

          return lookup(id);
        });

        const retrying = retrier.retry(failed.id);
        await waitForLockWait(pid);
        release();

        const results = await Promise.allSettled([retrying, polling]);
        expect(results.map((r) => (r.status === 'rejected' ? causeOf(r.reason) : r.status))).toEqual([
          'fulfilled',
          'fulfilled',
        ]);

        const rows = await markersOf(w.intentId);
        expect(rows.map((r) => [r.status, r.amount])).toEqual([
          ['FAILED', 10000],
          ['ISSUED', 10000],
        ]);
      } finally {
        await retrySql.end();
        await pollerSql.end();
      }
    });

    function causeOf(reason: unknown): string {
      const cause = reason instanceof Error && reason.cause instanceof Error ? reason.cause : reason;

      return cause instanceof Error ? cause.message : String(cause);
    }

    async function waitForLockWait(pid: number): Promise<void> {
      for (let i = 0; i < 100; i++) {
        const [row] = await sql<Array<{ wait: string | null }>>`
          select wait_event_type as wait from pg_stat_activity where pid = ${pid}`;
        if (row?.wait === 'Lock') return;

        await new Promise((resolve) => setTimeout(resolve, 50));
      }

      throw new Error(`backend ${pid} never waited on a lock`);
    }

    it('a cancel unknown for over 3 days is flagged CANCEL_UNKNOWN, stays auto retrying and blocks admin retry', async () => {
      const w = await withdrawal();
      await refund(w.intentId, w.chargeId, 10000);
      const live = await flagged(w.intentId, w.chargeId, { status: 'ISSUED', reason: null });
      const since = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString();
      await sql`update cash_receipts set request_payload = ${JSON.stringify({ hyosungCancel: { requestedAt: since, since } })}::jsonb
        where id = ${live.id}`;
      client.getCashReceipt.mockResolvedValue({ ok: false, statusCode: 503, error: { code: 'DOWN', message: '' } });

      await backdate(w.intentId);
      await admin.reconcileFlagged();

      const { data } = await admin.listAttention('CANCEL_UNKNOWN');
      const item = data.find((d) => d.receiptId === live.id);
      expect(item).toMatchObject({ reason: 'CANCEL_UNKNOWN', autoRetrying: true });
      await expect(admin.retry(live.id)).rejects.toThrow('자동 재시도 중인 영수증이에요');
      const [row] = await markersOf(w.intentId);
      expect(row.request_payload).toHaveProperty('hyosungCancel.since', since);
    });

    it('retry clears the flag when the replacement is live', async () => {
      const w = await withdrawal();
      await refund(w.intentId, w.chargeId, 3000);
      const a = await flagged(w.intentId, w.chargeId, { status: 'CANCELED', reason: 'STATUS_MISMATCH' });
      const b = await flagged(w.intentId, w.chargeId, { status: 'ISSUED', reason: null, amount: 7000 });
      await sql`update cash_receipts set replaces_receipt_id = ${a.id} where id = ${b.id}`;
      hyosung.set(a.providerReceiptId, { cashReceiptId: a.providerReceiptId, status: '취소 완료', totalAmount: 10000 });

      await expect(admin.retry(a.id)).resolves.toMatchObject({ status: 'CANCELED', attentionReason: null });
      expect(await rowsOf(w.intentId)).toHaveLength(2);
    });

    it('a stale resolver does not resend an id the admin already replaced', async () => {
      const w = await withdrawal();
      const a = await flagged(w.intentId, w.chargeId, { status: 'PENDING', reason: null });
      const db = drizzle(sql, { schema: walletSchema });
      const [staleRow] = await db.select().from(cashReceipts).where(eq(cashReceipts.id, a.id));
      rejectIds.add(a.providerReceiptId);

      await admin.reconcileCharge(w.chargeId);
      expect((await rowsOf(w.intentId))[0]).toMatchObject({ status: 'FAILED', attention_reason: 'ISSUE_REJECTED' });

      const retried = await admin.retry(a.id);
      expect(retried).toMatchObject({ status: 'ISSUED' });
      rejectIds.clear();

      await (admin as unknown as { resolveOne(row: unknown): Promise<unknown> }).resolveOne(staleRow);

      expect(sent.map((d) => d.cashReceiptId)).toEqual([
        a.providerReceiptId,
        expect.not.stringMatching(a.providerReceiptId),
      ]);
      expect([...hyosung.values()].filter((r) => r.status === '발급 완료')).toHaveLength(1);
      const rows = await rowsOf(w.intentId);
      expect(rows.map((r) => r.status)).toEqual(['FAILED', 'ISSUED']);
    });

    it('a second replacement of the same rejected receipt is refused', async () => {
      const w = await withdrawal();
      const failed = await flagged(w.intentId, w.chargeId, { status: 'FAILED', reason: 'ISSUE_REJECTED' });
      await admin.retry(failed.id);
      await sql`update cash_receipts set attention_reason = 'ISSUE_REJECTED', attention_at = now() where id = ${failed.id}`;
      await sql`update cash_receipts set status = 'CANCELED' where replaces_receipt_id = ${failed.id}`;

      await expect(admin.retry(failed.id)).rejects.toThrow('이미 다시 발급한 영수증이에요');
      expect(await rowsOf(w.intentId)).toHaveLength(2);
    });

    it('audit retry resolves an amount finding when Hyosung matches and reconciles to the target', async () => {
      const w = await withdrawal();
      await refund(w.intentId, w.chargeId, 3000);
      const live = await flagged(w.intentId, w.chargeId, { status: 'ISSUED', reason: null });
      await openAudit(live.providerReceiptId, live.id, 'AMOUNT_MISMATCH', '2026-12-08 21:00:00+00');
      hyosung.set(live.providerReceiptId, {
        cashReceiptId: live.providerReceiptId,
        status: '발급 완료',
        totalAmount: 10000,
      });

      await admin.retryAudit(live.providerReceiptId);

      expect(await auditResolvedAt(live.providerReceiptId)).not.toBeNull();
      const rows = await rowsOf(w.intentId);
      expect(rows.map((r) => [r.status, r.amount])).toEqual([
        ['CANCELED', 10000],
        ['ISSUED', 7000],
      ]);
    });

    it('audit retry keeps a finding only at Hyosung open until Hyosung shows it canceled', async () => {
      const stranger = providerId();
      await openAudit(stranger, null, 'ONLY_AT_HYOSUNG', '2026-12-08 21:00:00+00');
      hyosung.set(stranger, { cashReceiptId: stranger, status: '발급 완료', totalAmount: 4990 });

      await expect(admin.retryAudit(stranger)).rejects.toThrow('효성에만 발급된 영수증이에요');
      expect(await auditResolvedAt(stranger)).toBeNull();

      hyosung.set(stranger, { cashReceiptId: stranger, status: '취소 완료', totalAmount: 4990 });
      await admin.retryAudit(stranger);

      expect(await auditResolvedAt(stranger)).not.toBeNull();
    });

    it('audit retry leaves the finding open when Hyosung says issued but our row is canceled', async () => {
      const w = await withdrawal();
      const row = await flagged(w.intentId, w.chargeId, { status: 'CANCELED', reason: null });
      await openAudit(row.providerReceiptId, row.id, 'STATUS_MISMATCH', '2026-12-08 21:00:00+00');
      hyosung.set(row.providerReceiptId, {
        cashReceiptId: row.providerReceiptId,
        status: '발급 완료',
        totalAmount: 10000,
      });

      await expect(admin.retryAudit(row.providerReceiptId)).rejects.toThrow(
        '우리 기록은 취소인데 효성은 발급 완료예요',
      );
      expect(await auditResolvedAt(row.providerReceiptId)).toBeNull();
      expect((await rowsOf(w.intentId))[0]).toMatchObject({ status: 'CANCELED' });
    });
  });

  describe('auditAgainstHyosung', () => {
    const auditIds: string[] = [];
    let listed: HyosungCashReceipt[];
    let totalCount: number | null | undefined;
    let lookups: Map<string, HyosungCashReceipt>;
    let auditor: HyosungCashReceiptManager;

    beforeEach(() => {
      listed = [];
      totalCount = undefined;
      lookups = new Map();
      const client = {
        listCashReceipts: jest.fn(() =>
          Promise.resolve({
            ok: true,
            data: { cashReceipts: listed, totalCount: totalCount === undefined ? listed.length : totalCount },
          }),
        ),
        getCashReceipt: jest.fn((id: string) => {
          const found = lookups.get(id) ?? listed.find((r) => r.cashReceiptId === id);

          return Promise.resolve(
            found
              ? { ok: true, data: { cashReceipt: found } }
              : { ok: false, statusCode: 404, error: { code: 'NOT_FOUND', message: '' } },
          );
        }),
      };
      const db = drizzle(sql, { schema: walletSchema });
      auditor = new HyosungCashReceiptManager(
        { db, run: (fn: (tx: unknown) => Promise<unknown>) => db.transaction(fn) } as unknown as ConstructorParameters<
          typeof HyosungCashReceiptManager
        >[0],
        client as unknown as ConstructorParameters<typeof HyosungCashReceiptManager>[1],
      );
    });

    afterEach(async () => {
      if (auditIds.length > 0)
        await sql`delete from hyosung_cash_receipt_audits where provider_receipt_id in ${sql(auditIds)}`;
      auditIds.length = 0;
    });

    function providerId(): string {
      const id = randomUUID().replace(/-/g, '').slice(0, 20);
      auditIds.push(id);

      return id;
    }

    async function hyosungRow(
      intentId: string,
      chargeId: string,
      providerReceiptId: string,
      amount: number,
      status = 'ISSUED',
    ) {
      await sql`
        insert into cash_receipts (id, charge_id, intent_id, user_id, type, customer_identity_number, amount, currency, status, provider, provider_receipt_id)
        values (${randomUUID()}, ${chargeId}, ${intentId}, 'itest-user', '소득공제', '01012345678', ${amount}, 'KRW', ${status}, 'HYOSUNG_CMS', ${providerReceiptId})`;
    }

    async function audits() {
      return sql<Array<{ provider_receipt_id: string; reason: string; found_at: string; resolved_at: string | null }>>`
        select provider_receipt_id, reason, found_at, resolved_at from hyosung_cash_receipt_audits
        where provider_receipt_id in ${sql(auditIds)} order by provider_receipt_id`;
    }

    it('records findings, keeps found_at on a repeat, and resolves one that disappears next run', async () => {
      const intentId = await intent();
      const chargeId = await charge(intentId);
      const live = providerId();
      const stranger = providerId();
      await hyosungRow(intentId, chargeId, live, 10000);
      await refund(intentId, chargeId, 3000);
      listed = [
        { cashReceiptId: live, status: '발급 완료', totalAmount: 10000 },
        { cashReceiptId: stranger, status: '발급 완료', totalAmount: 4990 },
      ];

      await auditor.auditAgainstHyosung();
      const first = new Map((await audits()).map((a) => [a.provider_receipt_id, a]));
      expect(first.get(live)).toMatchObject({ reason: 'AMOUNT_MISMATCH', resolved_at: null });
      expect(first.get(stranger)).toMatchObject({ reason: 'ONLY_AT_HYOSUNG', resolved_at: null });

      await sql`update cash_receipts set amount = 7000 where provider_receipt_id = ${live}`;
      listed = [
        { cashReceiptId: live, status: '발급 완료', totalAmount: 7000 },
        { cashReceiptId: stranger, status: '발급 완료', totalAmount: 4990 },
      ];

      await auditor.auditAgainstHyosung();
      const second = new Map((await audits()).map((a) => [a.provider_receipt_id, a]));
      expect(second.get(live)?.resolved_at).not.toBeNull();
      expect(second.get(stranger)?.resolved_at).toBeNull();
      expect(second.get(stranger)?.found_at).toEqual(first.get(stranger)?.found_at);

      listed = [{ cashReceiptId: live, status: '발급 완료', totalAmount: 6000 }];
      await auditor.auditAgainstHyosung();
      const third = new Map((await audits()).map((a) => [a.provider_receipt_id, a]));
      expect(third.get(live)).toMatchObject({ reason: 'AMOUNT_MISMATCH', resolved_at: null });
      expect(third.get(live)?.found_at).not.toEqual(first.get(live)?.found_at);
    });

    async function statusMismatchOutsideWindow(): Promise<void> {
      await statusMismatchOutsideWindowId();
    }

    async function statusMismatchOutsideWindowId(): Promise<string> {
      const intentId = await intent();
      const chargeId = await charge(intentId);
      const id = providerId();
      await hyosungRow(intentId, chargeId, id, 10000);
      listed = [{ cashReceiptId: id, status: '취소 완료', totalAmount: 10000 }];
      await auditor.auditAgainstHyosung();
      expect((await audits()).map((a) => a.reason)).toEqual(['STATUS_MISMATCH']);

      await sql`update cash_receipts set status = 'CANCELED' where provider_receipt_id = ${id}`;
      Object.assign(Reflect.get(auditor, 'cmsApiClient'), {
        listCashReceipts: jest.fn(() => Promise.resolve({ ok: true, data: { cashReceipts: [], totalCount: null } })),
      });

      return id;
    }

    it('re-checks an open finding that left the listing window by single lookup', async () => {
      await statusMismatchOutsideWindow();

      await auditor.auditAgainstHyosung();

      const [row] = await audits();
      expect(row.resolved_at).not.toBeNull();
    });

    it('leaves an open finding open when its receipt cannot be looked up', async () => {
      await statusMismatchOutsideWindow();
      listed = [];

      await auditor.auditAgainstHyosung();

      const [row] = await audits();
      expect(row.resolved_at).toBeNull();
    });

    async function amountMismatchOpen(): Promise<string> {
      const intentId = await intent();
      const chargeId = await charge(intentId);
      const id = providerId();
      await hyosungRow(intentId, chargeId, id, 10000);
      await refund(intentId, chargeId, 3000);
      listed = [{ cashReceiptId: id, status: '발급 완료', totalAmount: 10000 }];
      await auditor.auditAgainstHyosung();
      expect((await audits()).map((a) => a.reason)).toEqual(['AMOUNT_MISMATCH']);

      return id;
    }

    it('does not close the finding of a row that went pending', async () => {
      const id = await amountMismatchOpen();
      await sql`update cash_receipts set status = 'PENDING' where provider_receipt_id = ${id}`;

      await auditor.auditAgainstHyosung();

      const [row] = await audits();
      expect(row.resolved_at).toBeNull();
    });

    it('does not close the finding of a row with a cancel in flight', async () => {
      const id = await amountMismatchOpen();
      await sql`update cash_receipts set request_payload = '{"hyosungCancel":{"requestedAt":"2026-12-09T00:00:00.000Z"}}'::jsonb where provider_receipt_id = ${id}`;
      listed = [{ cashReceiptId: id, status: '취소 완료', totalAmount: 10000 }];

      await auditor.auditAgainstHyosung();

      const [row] = await audits();
      expect(row.resolved_at).toBeNull();
    });

    it('keeps an amount finding open when Hyosung gives no amount', async () => {
      const id = await amountMismatchOpen();
      await sql`delete from refunds where charge_id in (select charge_id from cash_receipts where provider_receipt_id = ${id})`;
      listed = [{ cashReceiptId: id, status: '발급 완료' }];

      await auditor.auditAgainstHyosung();

      const [row] = await audits();
      expect(row.resolved_at).toBeNull();
    });

    it('records the rest and still resolves when one finding cannot be written, then fails the run', async () => {
      const fixed = await amountMismatchOpen();
      await sql`delete from refunds where charge_id in (select charge_id from cash_receipts where provider_receipt_id = ${fixed})`;
      const stranger = providerId();
      const tooLong = 'X'.repeat(21);
      listed = [
        { cashReceiptId: fixed, status: '발급 완료', totalAmount: 10000 },
        { cashReceiptId: stranger, status: '발급 완료', totalAmount: 4990 },
        { cashReceiptId: stranger, status: '발급 완료', totalAmount: 4990 },
        { cashReceiptId: tooLong, status: '발급 완료', totalAmount: 4990 },
      ];

      await expect(auditor.auditAgainstHyosung()).rejects.toThrow('could not record 1');

      const rows = new Map((await audits()).map((a) => [a.provider_receipt_id, a]));
      expect(rows.get(fixed)?.resolved_at).not.toBeNull();
      expect(rows.get(stranger)).toMatchObject({ reason: 'ONLY_AT_HYOSUNG', resolved_at: null });
    });

    it('with an incomplete list records findings but closes nothing that the lookup does not confirm', async () => {
      const id = await statusMismatchOutsideWindowId();
      const stranger = providerId();
      listed = [{ cashReceiptId: stranger, status: '발급 완료', totalAmount: 4990 }];
      totalCount = 5;
      const warn = jest.spyOn(Reflect.get(auditor, 'logger'), 'warn').mockImplementation(() => undefined);
      Object.assign(Reflect.get(auditor, 'cmsApiClient'), {
        listCashReceipts: jest.fn(() => Promise.resolve({ ok: true, data: { cashReceipts: listed, totalCount } })),
      });

      await auditor.auditAgainstHyosung();

      const rows = new Map((await audits()).map((a) => [a.provider_receipt_id, a]));
      expect(rows.get(id)?.resolved_at).toBeNull();
      expect(rows.get(stranger)).toMatchObject({ reason: 'ONLY_AT_HYOSUNG', resolved_at: null });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('incomplete'));
    });

    it('with an incomplete list still closes a finding its single lookup confirms', async () => {
      const id = await statusMismatchOutsideWindowId();
      listed = [{ cashReceiptId: id, status: '취소 완료', totalAmount: 10000 }];
      totalCount = 5;
      Object.assign(Reflect.get(auditor, 'cmsApiClient'), {
        listCashReceipts: jest.fn(() => Promise.resolve({ ok: true, data: { cashReceipts: listed, totalCount } })),
      });

      await auditor.auditAgainstHyosung();

      const [row] = await audits();
      expect(row.resolved_at).not.toBeNull();
    });

    it('a single lookup replaces the stale list item for its id before comparing', async () => {
      const intentId = await intent();
      const chargeId = await charge(intentId);
      const id = providerId();
      await hyosungRow(intentId, chargeId, id, 10000, 'CANCELED');
      listed = [{ cashReceiptId: id, status: '발급 완료', totalAmount: 10000 }];
      await auditor.auditAgainstHyosung();
      expect((await audits()).map((a) => a.reason)).toEqual(['STATUS_MISMATCH']);

      totalCount = 5;
      lookups.set(id, { cashReceiptId: id, status: '취소 완료', totalAmount: 10000 });
      await auditor.auditAgainstHyosung();

      const [row] = await audits();
      expect(row.resolved_at).not.toBeNull();
    });

    it('a single lookup fills an amount the list left out', async () => {
      const id = await amountMismatchOpen();
      await sql`delete from refunds where charge_id in (select charge_id from cash_receipts where provider_receipt_id = ${id})`;
      listed = [{ cashReceiptId: id, status: '발급 완료' }];
      totalCount = 5;
      lookups.set(id, { cashReceiptId: id, status: '발급 완료', totalAmount: 10000 });

      await auditor.auditAgainstHyosung();

      const [row] = await audits();
      expect(row.resolved_at).not.toBeNull();
    });

    it('a receipt only Hyosung has that Hyosung shows canceled is not flagged and its open finding resolves', async () => {
      const stranger = providerId();
      await sql`
        insert into hyosung_cash_receipt_audits (provider_receipt_id, reason, hyosung_status, hyosung_amount)
        values (${stranger}, 'ONLY_AT_HYOSUNG', '발급 완료', 4990)`;
      listed = [{ cashReceiptId: stranger, status: '취소 완료', totalAmount: 4990 }];

      await auditor.auditAgainstHyosung();

      const [row] = await audits();
      expect(row.resolved_at).not.toBeNull();
    });

    it('a list without a count closes nothing on the list alone', async () => {
      const id = await amountMismatchOpen();
      await sql`delete from refunds where charge_id in (select charge_id from cash_receipts where provider_receipt_id = ${id})`;
      listed = [{ cashReceiptId: id, status: '발급 완료', totalAmount: 10000 }];
      totalCount = null;
      lookups.set(id, { cashReceiptId: id, status: '대기', totalAmount: 10000 });

      await auditor.auditAgainstHyosung();

      const [row] = await audits();
      expect(row.resolved_at).toBeNull();
    });
  });
});
