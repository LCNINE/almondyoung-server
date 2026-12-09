import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { walletSchema } from '../../schema';
import { HyosungCashReceipt } from '../../cms/cms-api.client';
import { HyosungCashReceiptManager } from './hyosung-cash-receipt.manager';

/**
 * 누락 줍기 후보와 표식 맞추기 후보를 고르는 SQL 을 실 Postgres 로 본다. 효성 호출은 하지 않는다.
 *
 * 실행: 스크래치 DB 에 wallet 마이그레이션 적용 후
 *   DATABASE_URL=postgresql://postgres@localhost:5432/wallet_itest REQUIRE_WALLET_DB=1 \
 *     npx jest apps/wallet/src/cash-receipts/hyosung/hyosung-cash-receipt.integration.spec.ts
 */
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
    fields: { provider?: string; status?: string; attentionReason?: string; marker?: boolean; updatedAt?: string },
  ): Promise<void> {
    const payload = fields.marker
      ? JSON.stringify({ hyosungCancel: { requestedAt: '2026-01-01T00:00:00.000Z' } })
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
