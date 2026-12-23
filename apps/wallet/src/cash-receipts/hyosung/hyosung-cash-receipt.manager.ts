import { randomUUID } from 'crypto';
import { BadGatewayException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DbService, TxFor } from '@app/db';
import { cronRuns } from '@app/cron-once';
import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, notInArray, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  CashReceiptType,
  WalletSchema,
  cashReceipts,
  charges,
  cmsMembers,
  cmsWithdrawals,
  hyosungCashReceiptAudits,
  paymentIntents,
  refunds,
} from '../../schema';
import { CmsApiClient, CmsApiResult, HyosungCashReceipt, IssueCashReceiptDto } from '../../cms/cms-api.client';
import { ledgerLegChargeId, legChargeIds } from '../../charges/ledger-leg';
import { HyosungAuditFinding, auditReceipts, settlingElsewhere, uncheckedIds } from './hyosung-cash-receipt-audit';
import {
  CANCEL_MARKER,
  RECONCILE_MARKER,
  auditWindow,
  cancelMarkerOf,
  newHyosungReceiptId,
  receiptTypeFromNumber,
  splitVat,
} from './hyosung-receipt-values';

export type HyosungOutcome =
  | { kind: 'issued' | 'canceled'; data: HyosungCashReceipt }
  | { kind: 'rejected'; code: string; message: string }
  | { kind: 'unknown' }
  | { kind: 'not_found' };

type HyosungReceiptResult = CmsApiResult<{ cashReceipt: HyosungCashReceipt }>;
type ReceiptRow = typeof cashReceipts.$inferSelect;
type IssueStep = { kind: 'issue'; receiptId: string; dto: IssueCashReceiptDto };
type CancelStep = {
  kind: 'cancel';
  receiptId: string;
  providerReceiptId: string;
  resumed: boolean;
  requestedAt: string;
};

const OUTCOME_UNKNOWN_AFTER_MS = 3 * 24 * 60 * 60 * 1000;
const SWEEP_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const AUDIT_CHUNK = 500;
// 첫 전송이 아직 날아가는 중인 행을 조회 404 로 오판해 다시 보내지 않게
const RESOLVE_GRACE_MS = 2 * 60 * 1000;
const INACTIVE_INTENT_STATUSES: Array<'CANCELED' | 'FAILED'> = ['CANCELED', 'FAILED'];
const REISSUE_PENDING = 'REISSUE_PENDING';

type FlaggedCharge = { chargeId: string; touchedAt: string };
type PaymentSummary = { paymentDate: string | null; chargeAmount: number; refundedAmount: number };

export const CASH_RECEIPT_ATTENTION_REASONS = [
  'ISSUE_REJECTED',
  'CANCEL_REJECTED',
  'OUTCOME_UNKNOWN',
  'CANCEL_UNKNOWN',
  'STATUS_MISMATCH',
  'REISSUE_PENDING',
  'ONLY_AT_HYOSUNG',
  'AMOUNT_MISMATCH',
] as const;

export type CashReceiptAttentionReason = (typeof CASH_RECEIPT_ATTENTION_REASONS)[number];

export function isCashReceiptAttentionReason(value: string): value is CashReceiptAttentionReason {
  return CASH_RECEIPT_ATTENTION_REASONS.some((reason) => reason === value);
}

export type CashReceiptAttentionItem = {
  source: 'RECEIPT' | 'AUDIT';
  receiptId: string | null;
  providerReceiptId: string;
  userId: string | null;
  paymentDate: string | null;
  chargeAmount: number | null;
  refundedAmount: number | null;
  ours: { status: string; amount: number } | null;
  theirs: { status: string; amount: number | null } | null;
  reason: string;
  reasonMessage: string | null;
  attentionAt: string;
  lastAttemptAt: string | null;
  attemptCount: number;
  autoRetrying: boolean;
};

export type CashReceiptRetryResult = { receiptId: string; status: string; attentionReason: string | null };

export type CashReceiptAuditRetryResult = { providerReceiptId: string; resolved: boolean };

// 효성이 보낸 자유 문구에는 고객 번호가 섞일 수 있어 응답에는 사유별 고정 문구만 싣는다
const REASON_MESSAGES: Record<CashReceiptAttentionReason, string> = {
  ISSUE_REJECTED: '효성이 발급을 거절했어요',
  CANCEL_REJECTED: '효성이 취소를 거절했어요',
  OUTCOME_UNKNOWN: '효성 발급 결과를 3일 넘게 확인하지 못했어요',
  CANCEL_UNKNOWN: '효성 취소 결과를 3일 넘게 확인하지 못했어요',
  STATUS_MISMATCH: '효성 기록과 상태가 달라요',
  REISSUE_PENDING: '발급 스위치가 켜지면 남은 금액으로 다시 발급해요',
  ONLY_AT_HYOSUNG: '효성에만 있는 영수증이에요',
  AMOUNT_MISMATCH: '영수증 금액이 받은 금액과 달라요',
};

const AUDIT_CRON_NAME = 'hyosung-cash-receipt-audit';

function chunks<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += AUDIT_CHUNK) out.push(items.slice(i, i + AUDIT_CHUNK));

  return out;
}

const sweepCharge = alias(charges, 'sweep_charge');

/** ledgerLegChargeId 의 SQL 판 */
function legAuthorizeId(table: string) {
  return `case when ${table}.operation = 'CAPTURE' and coalesce(${table}.request_payload ->> 'authorizeChargeId', '') <> '' then ${table}.request_payload ->> 'authorizeChargeId' else ${table}.id::text end`;
}

/** legChargeIds 의 SQL 판 — column 이 출금 charge 와 같은 결제분(승인과 그 확정들)에 달렸는가 */
function inSweepLeg(column: string) {
  const authorizeId = legAuthorizeId('sweep_charge');

  return sql.raw(
    `(${column} = sweep_charge.id or ${column}::text = ${authorizeId} or ${column} in (select k.id from charges k where k.intent_id = sweep_charge.intent_id and k.operation = 'CAPTURE' and ${legAuthorizeId('k')} = ${authorizeId}))`,
  );
}

/** 인증 오류·5xx·네트워크는 모름이고, 조회는 발급 완료·취소 완료·404 만 확정이다 */
export function classifyHyosung(result: HyosungReceiptResult, lookup: boolean): HyosungOutcome {
  if (result.ok) {
    const data = result.data?.cashReceipt;
    if (!data) return { kind: 'unknown' };
    if (data.status === '발급 완료') return { kind: 'issued', data };
    if (data.status === '취소 완료') return { kind: 'canceled', data };
    if (lookup) return { kind: 'unknown' };
    if (data.result?.flag === 'N') {
      return { kind: 'rejected', code: data.result.code ?? 'FLAG_N', message: data.result.message ?? '' };
    }

    return { kind: 'unknown' };
  }

  if (lookup) return result.statusCode === 404 ? { kind: 'not_found' } : { kind: 'unknown' };

  const clientError = result.statusCode >= 400 && result.statusCode < 500;
  if (clientError && result.error.code !== 'CMS_PROVIDER_AUTH_FAILED') {
    return { kind: 'rejected', code: result.error.code, message: result.error.message };
  }

  return { kind: 'unknown' };
}

function typeFromPurpose(purpose: string | null | undefined, fallback: CashReceiptType): CashReceiptType {
  if (purpose?.includes('소득공제')) return '소득공제';
  if (purpose?.includes('지출증빙')) return '지출증빙';

  return fallback;
}

function isUniqueViolation(error: unknown): boolean {
  const codeOf = (e: unknown) => (typeof e === 'object' && e !== null && 'code' in e ? e.code : undefined);
  const cause = typeof error === 'object' && error !== null && 'cause' in error ? error.cause : undefined;

  return codeOf(error) === '23505' || codeOf(cause) === '23505';
}

function issueEnabled(): boolean {
  return process.env.HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED === 'true';
}

function withoutMarkers(
  payload: Record<string, unknown> | null,
  markers: string[] = [CANCEL_MARKER, RECONCILE_MARKER],
): Record<string, unknown> | null {
  if (!payload) return payload;

  const rest = { ...payload };
  for (const marker of markers) delete rest[marker];

  return rest;
}

/** 첫 전송이 아직 날아가는 중일 수 있는 PENDING 행 — resolvePending 과 같은 유예로 고르지 않는다 */
function issueInFlight(row: ReceiptRow, now: Date): boolean {
  const since = row.lastAttemptAt ?? row.createdAt;

  return now.getTime() - since.getTime() < RESOLVE_GRACE_MS;
}

/** 표식을 남긴 호출이 아직 취소를 보내는 중이다 — 표식 뒤로 시도 기록이 없고 표식이 막 찍혔다 */
function cancelInFlight(row: ReceiptRow, marker: { requestedAt: string }, now: Date): boolean {
  const requestedAt = Date.parse(marker.requestedAt);
  const attemptedSince = row.lastAttemptAt !== null && row.lastAttemptAt.getTime() >= requestedAt;

  return !attemptedSince && now.getTime() - requestedAt < RESOLVE_GRACE_MS;
}

/** 크론이 지금 스스로 다시 보는 행 — 결과 모르는 발급, 보내는 중인 취소, 스위치가 켜진 동안의 미룬 재발급 */
function autoRetrying(row: ReceiptRow): boolean {
  return settlingElsewhere(row) || (row.attentionReason === REISSUE_PENDING && issueEnabled());
}

function conflict(error: string, message: string): ConflictException {
  return new ConflictException({ error, message });
}

function notFound(error: string, message: string): NotFoundException {
  return new NotFoundException({ error, message });
}

/** 크론이 맡은 행과 스위치를 기다리는 재발급은 관리자가 건드리지 않는다 — 미룬 재발급 표시를 지우면 재발급이 사라진다 */
function assertRetryable(row: ReceiptRow): void {
  if (settlingElsewhere(row)) throw conflict('CASH_RECEIPT_AUTO_RETRYING', '자동 재시도 중인 영수증이에요');
  if (row.attentionReason === REISSUE_PENDING) {
    throw conflict('CASH_RECEIPT_REISSUE_WAITING', '발급 스위치가 켜지면 자동으로 다시 발급해요');
  }
}

/** 효성에는 멱등 키가 없어 행마다 고정한 영수증 ID 로만 다시 보낸다 — 없다고 확인될 때만 같은 ID 로 */
@Injectable()
export class HyosungCashReceiptManager {
  private readonly logger = new Logger(HyosungCashReceiptManager.name);

  constructor(
    private readonly dbService: DbService<WalletSchema>,
    private readonly cmsApiClient: CmsApiClient,
  ) {}

  async issueForWithdrawal(withdrawalId: string): Promise<void> {
    if (!issueEnabled()) return;

    const prepared = await this.record(withdrawalId);
    if (!prepared) return;

    const outcome = await this.claimAndSend(prepared.receiptId, prepared.dto, false);
    if (!outcome) return;

    await this.settle(prepared.receiptId, outcome);

    // 금액을 읽은 뒤 확정 전에 성공한 환불은 그 환불의 맞추기가 결과 모르는 발급 앞에서 물러났다 — 확정 직후 한 번 더 맞춘다
    if (outcome.kind === 'issued') await this.reconcileCharge(prepared.chargeId);
  }

  /** 이 결제분의 효성 영수증을 목표 금액(출금액 − 성공한 환불)에 맞춘다. 취소가 CANCELED 로 확정된 뒤에만 새로 발급한다 */
  async reconcileCharge(chargeId: string): Promise<void> {
    const [charge] = await this.dbService.db.select().from(charges).where(eq(charges.id, chargeId)).limit(1);
    if (!charge) return;

    const legIds = await legChargeIds(this.dbService.db, charge);

    // 결과를 모르는 발급을 둔 채 목표에 맞추면 두 장이 살아날 수 있다 — 그 발급부터 확정한다
    const [pending] = await this.dbService.db
      .select()
      .from(cashReceipts)
      .where(
        and(
          eq(cashReceipts.provider, 'HYOSUNG_CMS'),
          eq(cashReceipts.status, 'PENDING'),
          inArray(cashReceipts.chargeId, legIds),
        ),
      )
      .limit(1);
    if (pending) {
      // 막 보낸 발급은 그 호출(또는 크론)이 확정하고 확정 뒤 다시 맞춘다 — 여기서 조회·재전송하지 않는다
      if (issueInFlight(pending, new Date())) return;

      await this.resolveOne(pending);

      const [after] = await this.dbService.db
        .select({ status: cashReceipts.status })
        .from(cashReceipts)
        .where(eq(cashReceipts.id, pending.id))
        .limit(1);
      if (after?.status === 'PENDING') return;
    }

    // ponytail: 라운드 상한 3 — 다 돌고도 남은 몫은 맞추기 표식을 찍어 10분 크론이 이어서 맞춘다
    for (let round = 0; round < 3; round++) {
      const step = await this.dbService.run((tx) => this.prepareReconcile(tx, charge.amount, legIds));
      if (!step) return;

      const issue = step.kind === 'issue' ? step : await this.cancel(step, charge.amount, legIds);
      if (!issue) return;

      const outcome = await this.claimAndSend(issue.receiptId, issue.dto, false);
      if (!outcome) return;

      await this.settle(issue.receiptId, outcome);
    }

    await this.dbService.run(async (tx) => {
      await this.lockCharges(tx, legIds);
      await this.markLegsForReconcile(tx, legIds);
    });
  }

  /** 환불을 성공으로 확정하는 트랜잭션 안에서 부른다. 부르는 쪽이 결제 건을 먼저 잠근다. 효성은 부르지 않고 이 결제분의 효성 영수증에 맞추기 표식만 찍는다. */
  async markForReconcile(tx: TxFor<WalletSchema>, chargeId: string): Promise<void> {
    const [charge] = await tx.select().from(charges).where(eq(charges.id, chargeId)).limit(1);
    if (!charge) return;

    await this.markLegsForReconcile(tx, await legChargeIds(tx, charge));
  }

  async resolvePending(limit = 50, deadline = Number.POSITIVE_INFINITY): Promise<{ scanned: number }> {
    const cutoff = new Date(Date.now() - RESOLVE_GRACE_MS);
    const rows = await this.dbService.db
      .select()
      .from(cashReceipts)
      .where(
        and(
          eq(cashReceipts.provider, 'HYOSUNG_CMS'),
          eq(cashReceipts.status, 'PENDING'),
          isNotNull(cashReceipts.providerReceiptId),
          or(
            lt(cashReceipts.lastAttemptAt, cutoff),
            and(isNull(cashReceipts.lastAttemptAt), lt(cashReceipts.createdAt, cutoff)),
          ),
        ),
      )
      .orderBy(sql`${cashReceipts.lastAttemptAt} asc nulls first`)
      .limit(limit);

    let scanned = 0;
    for (const row of rows) {
      if (Date.now() >= deadline) break;

      scanned++;
      try {
        // 결과를 모르는 사이 성공한 환불은 맞추기가 이 행 앞에서 멈췄다 — 발급으로 확정되면 그 자리에서 다시 맞춘다
        if ((await this.resolveOne(row)) === 'issued') await this.reconcileCharge(row.chargeId);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`Hyosung cash receipt resolve failed: receipt=${row.id}, error=${message}`);
      }
    }

    return { scanned };
  }

  async sweepMissedIssues(limit = 50, deadline = Number.POSITIVE_INFINITY): Promise<{ scanned: number }> {
    if (!issueEnabled()) return { scanned: 0 };

    // 발급 못 하는 후보가 앞을 막지 않게 id 순으로 쪽을 넘겨 기간 끝까지 본다
    let scanned = 0;
    let after: string | null = null;
    while (Date.now() < deadline) {
      const rows = await this.sweepPage(limit, after);

      for (const row of rows) {
        if (Date.now() >= deadline) return { scanned };

        scanned++;
        await this.issueForWithdrawal(row.id).catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          this.logger.error(`Hyosung cash receipt sweep issue failed: withdrawal=${row.id}, error=${message}`);
        });
      }

      if (rows.length < limit) break;
      after = rows[rows.length - 1].id;
    }

    return { scanned };
  }

  /** 취소·맞추기 표식이 남은 영수증과(스위치가 켜져 있으면) 재발급을 미룬 영수증의 결제분을 오래 안 본 것부터 다시 맞춘다 */
  async reconcileFlagged(limit = 50, deadline = Number.POSITIVE_INFINITY): Promise<{ scanned: number }> {
    const runStartedAt = new Date().toISOString();
    let scanned = 0;
    let after: FlaggedCharge | null = null;
    while (Date.now() < deadline) {
      const rows = await this.flaggedPage(limit, runStartedAt, after);

      for (const row of rows) {
        if (Date.now() >= deadline) return { scanned };

        scanned++;
        await this.reconcileCharge(row.chargeId).catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          this.logger.error(`Hyosung cash receipt reconcile failed: charge=${row.chargeId}, error=${message}`);
        });
      }

      if (rows.length < limit) break;
      after = rows[rows.length - 1];
    }

    return { scanned };
  }

  /** 효성 기간 조회와 우리 효성 행을 견줘 발견을 남기고, 이번에 다시 판정한 건 중 사라진 발견을 닫는다. 쓰기 실패는 나머지를 다 한 뒤 던진다. */
  async auditAgainstHyosung(deadline = Number.POSITIVE_INFINITY): Promise<{ scanned: number }> {
    const { fromYmd, toYmd } = auditWindow(new Date());
    const listed = await this.cmsApiClient.listCashReceipts(fromYmd, toYmd);
    if (!listed.ok) {
      throw new Error(`Hyosung cash receipt list failed: ${listed.error.code} ${listed.error.message}`);
    }

    const { cashReceipts: listedReceipts, totalCount } = listed.data;
    // 건수를 모르거나 잘린 목록은 믿지 않는다 — 단건 재조회로 본 것만 닫는다
    const listComplete = totalCount !== null && listedReceipts.length >= totalCount;
    if (!listComplete) {
      this.logger.warn(
        `Hyosung cash receipt list incomplete: received=${listedReceipts.length}, total=${totalCount}, resolving by lookup only`,
      );
    }

    const checked = new Set(listComplete ? listedReceipts.map((r) => r.cashReceiptId) : []);
    const lookedUp = new Map<string, HyosungCashReceipt>();
    const open = await this.dbService.db
      .select({ providerReceiptId: hyosungCashReceiptAudits.providerReceiptId })
      .from(hyosungCashReceiptAudits)
      .where(isNull(hyosungCashReceiptAudits.resolvedAt));

    for (const { providerReceiptId } of open) {
      if (checked.has(providerReceiptId)) continue;
      if (Date.now() >= deadline) break;

      const found = await this.lookup(providerReceiptId);
      if (found.kind !== 'issued' && found.kind !== 'canceled') continue;

      lookedUp.set(providerReceiptId, found.data);
      checked.add(providerReceiptId);
    }

    const theirs = [...listedReceipts.filter((r) => !lookedUp.has(r.cashReceiptId)), ...lookedUp.values()];

    const ours: ReceiptRow[] = [];
    for (const ids of chunks([...new Set(theirs.map((r) => r.cashReceiptId))])) {
      ours.push(
        ...(await this.dbService.db
          .select()
          .from(cashReceipts)
          .where(and(eq(cashReceipts.provider, 'HYOSUNG_CMS'), inArray(cashReceipts.providerReceiptId, ids)))),
      );
    }

    const targets = new Map<string, number>();
    for (const row of ours) {
      if (row.status !== 'ISSUED' || settlingElsewhere(row) || targets.has(row.chargeId)) continue;
      if (Date.now() >= deadline) break;

      const target = await this.auditTarget(row.chargeId);
      if (target !== null) targets.set(row.chargeId, target);
    }

    for (const id of uncheckedIds(ours, theirs, targets)) checked.delete(id);

    const findings = auditReceipts(ours, theirs, targets);
    const failedWrites = await this.recordFindings(findings, theirs);

    const stillFound = new Set(findings.map((f) => f.providerReceiptId));
    const gone = open.map((o) => o.providerReceiptId).filter((id) => checked.has(id) && !stillFound.has(id));
    for (const ids of chunks(gone)) {
      try {
        await this.dbService.db
          .update(hyosungCashReceiptAudits)
          .set({ resolvedAt: new Date() })
          .where(
            and(inArray(hyosungCashReceiptAudits.providerReceiptId, ids), isNull(hyosungCashReceiptAudits.resolvedAt)),
          );
      } catch (error: unknown) {
        failedWrites.push(...ids);
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`Hyosung cash receipt audit resolve failed: count=${ids.length}, error=${message}`);
      }
    }

    if (findings.length > 0) {
      this.logger.error(`Hyosung cash receipt audit found ${findings.length} mismatches, resolved ${gone.length}`);
    }
    if (failedWrites.length > 0) {
      throw new Error(
        `Hyosung cash receipt audit could not record ${failedWrites.length}: ${failedWrites.slice(0, 5).join(',')}`,
      );
    }

    return { scanned: theirs.length };
  }

  /** 확인 필요 표시가 남은 영수증과 닫히지 않은 대사 발견을 합쳐 표시가 붙은 시각의 최신순으로 돌려준다 */
  async listAttention(
    reason?: CashReceiptAttentionReason,
  ): Promise<{ data: CashReceiptAttentionItem[]; lastAuditAt: string | null }> {
    const receiptRows = await this.dbService.db
      .select()
      .from(cashReceipts)
      .where(
        and(
          eq(cashReceipts.provider, 'HYOSUNG_CMS'),
          isNotNull(cashReceipts.attentionAt),
          reason ? eq(cashReceipts.attentionReason, reason) : undefined,
        ),
      );
    const auditRows = await this.dbService.db
      .select({ audit: hyosungCashReceiptAudits, receipt: cashReceipts })
      .from(hyosungCashReceiptAudits)
      .leftJoin(cashReceipts, eq(cashReceipts.providerReceiptId, hyosungCashReceiptAudits.providerReceiptId))
      .where(
        and(
          isNull(hyosungCashReceiptAudits.resolvedAt),
          reason ? eq(hyosungCashReceiptAudits.reason, reason) : undefined,
        ),
      );

    const payments = new Map<string, PaymentSummary | null>();
    const paymentOf = async (row: ReceiptRow) => {
      if (!payments.has(row.chargeId)) payments.set(row.chargeId, await this.paymentSummary(row));

      return payments.get(row.chargeId) ?? null;
    };

    const data: CashReceiptAttentionItem[] = [];
    for (const row of receiptRows) {
      data.push(
        this.attentionItem('RECEIPT', row, await paymentOf(row), {
          providerReceiptId: row.providerReceiptId ?? '',
          theirs: this.theirsFromResponse(row),
          reason: row.attentionReason ?? '',
          attentionAt: row.attentionAt ?? row.updatedAt,
        }),
      );
    }

    for (const { audit, receipt } of auditRows) {
      data.push(
        this.attentionItem('AUDIT', receipt, receipt ? await paymentOf(receipt) : null, {
          providerReceiptId: audit.providerReceiptId,
          theirs: audit.hyosungStatus ? { status: audit.hyosungStatus, amount: audit.hyosungAmount } : null,
          reason: audit.reason,
          attentionAt: audit.foundAt,
        }),
      );
    }

    data.sort((a, b) => b.attentionAt.localeCompare(a.attentionAt));

    return { data, lastAuditAt: await this.lastAuditAt() };
  }

  async countAttention(): Promise<{ count: number }> {
    const [receiptCount] = await this.dbService.db
      .select({ value: count() })
      .from(cashReceipts)
      .where(and(eq(cashReceipts.provider, 'HYOSUNG_CMS'), isNotNull(cashReceipts.attentionAt)));
    const [auditCount] = await this.dbService.db
      .select({ value: count() })
      .from(hyosungCashReceiptAudits)
      .where(isNull(hyosungCashReceiptAudits.resolvedAt));

    return { count: (receiptCount?.value ?? 0) + (auditCount?.value ?? 0) };
  }

  /** 효성에서 같은 ID 를 조회해 우리 행을 그 상태로 확정하고 표시를 지운 뒤 목표 금액에 맞춘다. 효성에 없는 거절 발급만 새 ID 로 한 번 다시 발급한다. */
  async retry(receiptId: string): Promise<CashReceiptRetryResult> {
    const [row] = await this.dbService.db
      .select()
      .from(cashReceipts)
      .where(and(eq(cashReceipts.id, receiptId), eq(cashReceipts.provider, 'HYOSUNG_CMS')))
      .limit(1);
    if (!row) throw notFound('CASH_RECEIPT_NOT_FOUND', '효성 현금영수증을 찾을 수 없어요');
    if (!row.attentionAt) throw conflict('CASH_RECEIPT_NOT_FLAGGED', '확인 필요 표시가 없는 영수증이에요');

    assertRetryable(row);
    if (!row.providerReceiptId) throw conflict('CASH_RECEIPT_NO_PROVIDER_ID', '효성 영수증 ID 가 없는 영수증이에요');

    const found = await this.lookupForAdmin(row.providerReceiptId);
    if (found.kind === 'not_found' && row.status !== 'FAILED') {
      throw conflict('CASH_RECEIPT_NOT_AT_HYOSUNG', '효성에 이 영수증이 없어요. 효성 창구에서 확인해 주세요');
    }
    if (found.kind === 'not_found' && !issueEnabled()) {
      throw conflict('CASH_RECEIPT_ISSUE_DISABLED', '발급 스위치가 꺼져 있어 다시 발급하지 않아요');
    }

    const reissue = await this.runConfirm(async (tx) => {
      if (found.kind === 'not_found') await this.lockWithdrawalsOf(tx, row.intentId);
      await this.lockLegsOf(tx, row.chargeId);
      const locked = await this.lockUnchanged(tx, row);
      await this.clearAttention(tx, locked.id);
      if (found.kind === 'not_found') return this.recordReplacement(tx, locked);

      await this.adoptHyosungState(tx, locked, found);

      return null;
    });

    if (reissue) {
      const outcome = await this.claimAndSend(reissue.receiptId, reissue.dto, false);
      if (outcome) await this.settle(reissue.receiptId, outcome);
      if (outcome?.kind === 'issued') await this.reconcileCharge(reissue.chargeId);

      return this.retryResult(reissue.receiptId);
    }

    await this.reconcileCharge(row.chargeId);

    return this.retryResult(row.id);
  }

  /** 효성 단건 조회로 우리 행을 그 상태로 확정하고 목표 금액까지 맞춘 뒤, 맞은 것이 확인될 때만 발견을 닫는다. 우리 행이 없으면 효성 취소가 확인될 때만 닫는다. */
  async retryAudit(providerReceiptId: string): Promise<CashReceiptAuditRetryResult> {
    const [audit] = await this.dbService.db
      .select()
      .from(hyosungCashReceiptAudits)
      .where(
        and(
          eq(hyosungCashReceiptAudits.providerReceiptId, providerReceiptId),
          isNull(hyosungCashReceiptAudits.resolvedAt),
        ),
      )
      .limit(1);
    if (!audit) throw notFound('CASH_RECEIPT_AUDIT_NOT_FOUND', '열린 대사 발견을 찾을 수 없어요');

    const [row] = await this.dbService.db
      .select()
      .from(cashReceipts)
      .where(and(eq(cashReceipts.provider, 'HYOSUNG_CMS'), eq(cashReceipts.providerReceiptId, providerReceiptId)))
      .limit(1);
    if (row) assertRetryable(row);

    const found = await this.lookupForAdmin(providerReceiptId);
    if (found.kind === 'not_found') {
      throw conflict('CASH_RECEIPT_NOT_AT_HYOSUNG', '효성에 이 영수증이 없어요. 효성 창구에서 확인해 주세요');
    }

    if (!row) {
      if (found.kind !== 'canceled') {
        throw conflict(
          'CASH_RECEIPT_ONLY_AT_HYOSUNG',
          '효성에만 발급된 영수증이에요. 효성 창구에서 취소한 뒤 다시 맞춰 주세요',
        );
      }

      await this.resolveAudit(providerReceiptId);

      return { providerReceiptId, resolved: true };
    }

    await this.runConfirm(async (tx) => {
      await this.lockLegsOf(tx, row.chargeId);
      const locked = await this.lockUnchanged(tx, row);
      const theirAmount = found.data.totalAmount;
      if (found.kind === 'issued' && theirAmount !== undefined && theirAmount !== locked.amount) {
        throw conflict(
          'CASH_RECEIPT_HYOSUNG_AMOUNT_DIFFERS',
          '효성 발급 금액이 우리 기록과 달라요. 효성 창구에서 확인해 주세요',
        );
      }

      if (locked.attentionAt) await this.clearAttention(tx, locked.id);
      await this.adoptHyosungState(tx, locked, found);
    });

    await this.reconcileCharge(row.chargeId);

    if (!(await this.chargeMatchesTarget(row.chargeId))) return { providerReceiptId, resolved: false };

    await this.resolveAudit(providerReceiptId);

    return { providerReceiptId, resolved: true };
  }

  private async lookupForAdmin(
    cashReceiptId: string,
  ): Promise<Extract<HyosungOutcome, { kind: 'issued' | 'canceled' | 'not_found' }>> {
    const found = await this.lookup(cashReceiptId);
    if (found.kind === 'issued' || found.kind === 'canceled' || found.kind === 'not_found') return found;

    throw new BadGatewayException({
      error: 'HYOSUNG_LOOKUP_UNAVAILABLE',
      message: '효성 조회 결과를 알 수 없어요. 잠시 뒤 다시 시도해 주세요',
    });
  }

  private async clearAttention(tx: TxFor<WalletSchema>, receiptId: string): Promise<void> {
    await tx
      .update(cashReceipts)
      .set({ attentionReason: null, attentionAt: null, updatedAt: new Date() })
      .where(eq(cashReceipts.id, receiptId));
  }

  /** 결제분의 효성 영수증이 목표 금액에 맞고 진행 중인 발급·취소·미룬 재발급이 없다 */
  private async chargeMatchesTarget(chargeId: string): Promise<boolean> {
    const [charge] = await this.dbService.db.select().from(charges).where(eq(charges.id, chargeId)).limit(1);
    if (!charge) return false;

    const legIds = await legChargeIds(this.dbService.db, charge);
    const target = await this.targetAmount(this.dbService.db, charge.amount, legIds);
    const rows = await this.dbService.db
      .select()
      .from(cashReceipts)
      .where(and(eq(cashReceipts.provider, 'HYOSUNG_CMS'), inArray(cashReceipts.chargeId, legIds)));
    const unsettled = rows.some(
      (r) =>
        r.status === 'PENDING' || cancelMarkerOf(r.requestPayload) !== null || r.attentionReason === REISSUE_PENDING,
    );
    if (unsettled) return false;

    const live = rows.filter((r) => r.status === 'ISSUED');
    if (target <= 0) return live.length === 0;

    return live.length === 1 && live[0].amount === target;
  }

  private async runConfirm<T>(fn: (tx: TxFor<WalletSchema>) => Promise<T>): Promise<T> {
    try {
      return await this.dbService.run(fn);
    } catch (error: unknown) {
      if (isUniqueViolation(error)) {
        throw conflict(
          'CASH_RECEIPT_LIVE_EXISTS',
          '이 결제분에 살아 있는 다른 영수증이나 이미 다시 발급한 영수증이 있어요. 효성 창구에서 확인해 주세요',
        );
      }
      throw error;
    }
  }

  /** 영수증 행보다 결제 건을 먼저 잠근다 — 환불 확정이 결제 건을 잡고 영수증을 기다리는 순서와 같게. 여러 건이면 id 순 */
  private async lockCharges(tx: TxFor<WalletSchema>, chargeIds: string[]): Promise<void> {
    await tx
      .select({ id: charges.id })
      .from(charges)
      .where(inArray(charges.id, chargeIds))
      .orderBy(asc(charges.id))
      .for('no key update');
  }

  /** 잠금 순서는 출금 → 결제 건 → 영수증이다 — 정산 폴러가 출금 다음 결제 건을 고치는 순서와 같게 */
  private async lockWithdrawalsOf(tx: TxFor<WalletSchema>, intentId: string): Promise<void> {
    await tx
      .select({ id: cmsWithdrawals.id })
      .from(cmsWithdrawals)
      .where(eq(cmsWithdrawals.intentId, intentId))
      .orderBy(asc(cmsWithdrawals.id))
      .for('update');
  }

  private async lockLegsOf(tx: TxFor<WalletSchema>, chargeId: string): Promise<void> {
    const [charge] = await tx.select().from(charges).where(eq(charges.id, chargeId)).limit(1);
    if (!charge) return;

    await this.lockCharges(tx, await legChargeIds(tx, charge));
  }

  private async lockUnchanged(tx: TxFor<WalletSchema>, row: ReceiptRow): Promise<ReceiptRow> {
    const [locked] = await tx.select().from(cashReceipts).where(eq(cashReceipts.id, row.id)).limit(1).for('update');
    const sameAttention = locked?.attentionAt?.getTime() === row.attentionAt?.getTime();
    if (!locked || locked.status !== row.status || !sameAttention) {
      throw conflict('CASH_RECEIPT_CHANGED', '그 사이 영수증이 바뀌었어요. 목록을 새로 고친 뒤 다시 시도해 주세요');
    }

    assertRetryable(locked);

    return locked;
  }

  /** 효성이 말하는 상태로 우리 행을 확정한다. 우리는 취소했는데 효성이 발급 완료면 두 장이 살아 있을 수 있어 사람에게 넘긴다. */
  private async adoptHyosungState(
    tx: TxFor<WalletSchema>,
    row: ReceiptRow,
    found: { kind: 'issued' | 'canceled'; data: HyosungCashReceipt },
  ): Promise<void> {
    const now = new Date();

    if (found.kind === 'issued') {
      if (row.status === 'ISSUED') return;
      if (row.status !== 'FAILED') {
        throw conflict(
          'CASH_RECEIPT_HYOSUNG_ISSUED_OURS_CANCELED',
          '우리 기록은 취소인데 효성은 발급 완료예요. 효성 창구에서 확인해 주세요',
        );
      }

      await tx
        .update(cashReceipts)
        .set({
          status: 'ISSUED',
          receiptKey: found.data.receiptApprovalNumber ?? null,
          type: typeFromPurpose(found.data.receiptPurpose, row.type),
          responsePayload: { cashReceipt: found.data },
          issuedAt: now,
          updatedAt: now,
        })
        .where(eq(cashReceipts.id, row.id));

      return;
    }

    // 효성에서 취소됐어도 받은 돈이 남아 있으면 남은 금액으로 다시 발급해야 한다 — 맞추기·크론이 이 표시로 집는다
    const reissue = await this.reissueNeededAfterCancel(tx, row);
    if (row.status === 'CANCELED') {
      if (reissue) {
        await tx
          .update(cashReceipts)
          .set({ attentionReason: REISSUE_PENDING, attentionAt: now, updatedAt: now })
          .where(eq(cashReceipts.id, row.id));
      }

      return;
    }

    await tx
      .update(cashReceipts)
      .set({
        status: 'CANCELED',
        canceledAmount: row.amount,
        canceledAt: now,
        responsePayload: { ...row.responsePayload, cancelReceipt: found.data },
        attentionReason: reissue ? REISSUE_PENDING : null,
        attentionAt: reissue ? now : null,
        updatedAt: now,
      })
      .where(eq(cashReceipts.id, row.id));
  }

  private async reissueNeededAfterCancel(tx: TxFor<WalletSchema>, row: ReceiptRow): Promise<boolean> {
    const [charge] = await tx.select().from(charges).where(eq(charges.id, row.chargeId)).limit(1);
    if (!charge) return false;

    const legIds = await legChargeIds(tx, charge);
    const [replacement] = await tx
      .select({ id: cashReceipts.id, status: cashReceipts.status })
      .from(cashReceipts)
      .where(eq(cashReceipts.replacesReceiptId, row.id))
      .limit(1);
    if (replacement) {
      const live = replacement.status === 'PENDING' || replacement.status === 'ISSUED';
      // 대신한 영수증이 실패했는데 받은 돈이 남아 있으면 이 표시를 지우지 않고 그 영수증을 맞추게 한다
      if (!live && (await this.targetAmount(tx, charge.amount, legIds)) > 0) {
        throw new ConflictException({
          error: 'CASH_RECEIPT_REPLACEMENT_NOT_LIVE',
          message: '이 영수증을 대신한 영수증이 발급되지 않았어요. 대신한 영수증을 다시 맞춰 주세요',
          replacementReceiptId: replacement.id,
        });
      }

      return false;
    }

    const [otherLive] = await tx
      .select({ id: cashReceipts.id })
      .from(cashReceipts)
      .where(
        and(
          inArray(cashReceipts.chargeId, legIds),
          inArray(cashReceipts.status, ['PENDING', 'ISSUED']),
          ne(cashReceipts.id, row.id),
        ),
      )
      .limit(1);
    if (otherLive) return false;

    return (await this.targetAmount(tx, charge.amount, legIds)) > 0;
  }

  /** 거절된 발급 대신 회원의 지금 번호로 새 ID 의 행을 남긴다. 거절 행 하나에 한 번뿐이고, 번호가 없거나 목표 금액이 0 이면 남기지 않는다. */
  private async recordReplacement(
    tx: TxFor<WalletSchema>,
    failed: ReceiptRow,
  ): Promise<{ receiptId: string; chargeId: string; dto: IssueCashReceiptDto } | null> {
    const [replacement] = await tx
      .select({ id: cashReceipts.id })
      .from(cashReceipts)
      .where(eq(cashReceipts.replacesReceiptId, failed.id))
      .limit(1);
    if (replacement) throw conflict('CASH_RECEIPT_ALREADY_REPLACED', '이미 다시 발급한 영수증이에요');

    const [withdrawal] = await tx
      .select({ id: cmsWithdrawals.id })
      .from(cmsWithdrawals)
      .where(and(eq(cmsWithdrawals.intentId, failed.intentId), eq(cmsWithdrawals.status, 'SUCCEEDED')))
      .orderBy(desc(cmsWithdrawals.updatedAt))
      .limit(1);
    if (!withdrawal) return null;

    return this.recordInTx(tx, withdrawal.id, failed.id);
  }

  private async resolveAudit(providerReceiptId: string): Promise<void> {
    await this.dbService.db
      .update(hyosungCashReceiptAudits)
      .set({ resolvedAt: new Date() })
      .where(
        and(
          eq(hyosungCashReceiptAudits.providerReceiptId, providerReceiptId),
          isNull(hyosungCashReceiptAudits.resolvedAt),
        ),
      );
  }

  private async retryResult(receiptId: string): Promise<CashReceiptRetryResult> {
    const [row] = await this.dbService.db
      .select({ status: cashReceipts.status, attentionReason: cashReceipts.attentionReason })
      .from(cashReceipts)
      .where(eq(cashReceipts.id, receiptId))
      .limit(1);

    return { receiptId, status: row?.status ?? '', attentionReason: row?.attentionReason ?? null };
  }

  private attentionItem(
    source: CashReceiptAttentionItem['source'],
    row: ReceiptRow | null,
    payment: PaymentSummary | null,
    fields: {
      providerReceiptId: string;
      theirs: CashReceiptAttentionItem['theirs'];
      reason: string;
      attentionAt: Date;
    },
  ): CashReceiptAttentionItem {
    return {
      source,
      receiptId: row?.id ?? null,
      providerReceiptId: fields.providerReceiptId,
      userId: row?.userId ?? null,
      paymentDate: payment?.paymentDate ?? null,
      chargeAmount: payment?.chargeAmount ?? null,
      refundedAmount: payment?.refundedAmount ?? null,
      ours: row ? { status: row.status, amount: row.amount } : null,
      theirs: fields.theirs,
      reason: fields.reason,
      reasonMessage: isCashReceiptAttentionReason(fields.reason) ? REASON_MESSAGES[fields.reason] : null,
      attentionAt: fields.attentionAt.toISOString(),
      lastAttemptAt: row?.lastAttemptAt?.toISOString() ?? null,
      attemptCount: row?.attemptCount ?? 0,
      autoRetrying: row ? autoRetrying(row) : false,
    };
  }

  /** 발급·취소 응답에 남은 효성 기록. 거절된 발급처럼 효성에 영수증이 없으면 null. */
  private theirsFromResponse(row: ReceiptRow): CashReceiptAttentionItem['theirs'] {
    const payload = row.responsePayload;
    const latest = payload?.cancelReceipt ?? payload?.cashReceipt;
    if (typeof latest !== 'object' || latest === null) return null;

    const status = 'status' in latest && typeof latest.status === 'string' ? latest.status : null;
    if (!status) return null;

    const amount = 'totalAmount' in latest && typeof latest.totalAmount === 'number' ? latest.totalAmount : null;

    return { status, amount };
  }

  private async paymentSummary(row: ReceiptRow): Promise<PaymentSummary | null> {
    const [charge] = await this.dbService.db.select().from(charges).where(eq(charges.id, row.chargeId)).limit(1);
    if (!charge) return null;

    const legIds = await legChargeIds(this.dbService.db, charge);
    const [withdrawal] = await this.dbService.db
      .select({ paymentDate: cmsWithdrawals.paymentDate })
      .from(cmsWithdrawals)
      .where(and(eq(cmsWithdrawals.intentId, row.intentId), eq(cmsWithdrawals.status, 'SUCCEEDED')))
      .orderBy(desc(cmsWithdrawals.updatedAt))
      .limit(1);
    const target = await this.targetAmount(this.dbService.db, charge.amount, legIds);

    return {
      paymentDate: withdrawal?.paymentDate ?? null,
      chargeAmount: charge.amount,
      refundedAmount: charge.amount - target,
    };
  }

  private async lastAuditAt(): Promise<string | null> {
    const [run] = await this.dbService.db
      .select({ finishedAt: cronRuns.finishedAt })
      .from(cronRuns)
      .where(and(eq(cronRuns.name, AUDIT_CRON_NAME), eq(cronRuns.outcome, 'ok'), isNotNull(cronRuns.finishedAt)))
      .orderBy(desc(cronRuns.periodAt))
      .limit(1);

    return run?.finishedAt?.toISOString() ?? null;
  }

  /** 묶음으로 넣다 실패하면 그 묶음만 한 건씩 다시 넣는다. 실패한 효성 ID 를 돌려준다. */
  private async recordFindings(findings: HyosungAuditFinding[], theirs: HyosungCashReceipt[]): Promise<string[]> {
    const hyosungById = new Map(theirs.map((r) => [r.cashReceiptId, r]));
    const values = findings.map((f) => ({
      providerReceiptId: f.providerReceiptId,
      receiptId: f.receiptId,
      reason: f.reason,
      hyosungStatus: hyosungById.get(f.providerReceiptId)?.status?.slice(0, 20) ?? null,
      hyosungAmount: hyosungById.get(f.providerReceiptId)?.totalAmount ?? null,
    }));
    const failed: string[] = [];

    for (const batch of chunks(values)) {
      try {
        await this.upsertFindings(batch);
      } catch {
        for (const value of batch) {
          try {
            await this.upsertFindings([value]);
          } catch (error: unknown) {
            failed.push(value.providerReceiptId);
            const message = error instanceof Error ? error.message : String(error);
            this.logger.error(
              `Hyosung cash receipt audit record failed: id=${value.providerReceiptId}, error=${message}`,
            );
          }
        }
      }
    }

    return failed;
  }

  private async upsertFindings(values: Array<typeof hyosungCashReceiptAudits.$inferInsert>): Promise<void> {
    await this.dbService.db
      .insert(hyosungCashReceiptAudits)
      .values(values)
      .onConflictDoUpdate({
        target: hyosungCashReceiptAudits.providerReceiptId,
        set: {
          receiptId: sql`excluded.receipt_id`,
          reason: sql`excluded.reason`,
          hyosungStatus: sql`excluded.hyosung_status`,
          hyosungAmount: sql`excluded.hyosung_amount`,
          // 같은 사유로 열려 있던 발견은 처음 찾은 시각을 지킨다
          foundAt: sql`case when ${hyosungCashReceiptAudits.resolvedAt} is null and ${hyosungCashReceiptAudits.reason} = excluded.reason then ${hyosungCashReceiptAudits.foundAt} else now() end`,
          resolvedAt: null,
        },
      });
  }

  private async auditTarget(chargeId: string): Promise<number | null> {
    try {
      const [charge] = await this.dbService.db.select().from(charges).where(eq(charges.id, chargeId)).limit(1);
      if (!charge) return null;

      const legIds = await legChargeIds(this.dbService.db, charge);

      return await this.targetAmount(this.dbService.db, charge.amount, legIds);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Hyosung cash receipt audit target failed: charge=${chargeId}, error=${message}`);

      return null;
    }
  }

  private async flaggedPage(
    limit: number,
    runStartedAt: string,
    after: FlaggedCharge | null,
  ): Promise<FlaggedCharge[]> {
    const marked = and(
      eq(cashReceipts.status, 'ISSUED'),
      sql`${cashReceipts.requestPayload} -> ${CANCEL_MARKER}::text is not null`,
    );
    const reconcileMarked = and(
      eq(cashReceipts.status, 'ISSUED'),
      sql`${cashReceipts.requestPayload} -> ${RECONCILE_MARKER}::text is not null`,
    );
    const deferred = and(eq(cashReceipts.status, 'CANCELED'), eq(cashReceipts.attentionReason, REISSUE_PENDING));
    // 마이크로초까지 그대로 되짚도록 문자열로 받는다
    const touchedAt = sql<string>`min(${cashReceipts.updatedAt})::text`;

    return this.dbService.db
      .select({ chargeId: cashReceipts.chargeId, touchedAt })
      .from(cashReceipts)
      .where(
        and(
          eq(cashReceipts.provider, 'HYOSUNG_CMS'),
          issueEnabled() ? or(marked, reconcileMarked, deferred) : or(marked, reconcileMarked),
        ),
      )
      .groupBy(cashReceipts.chargeId)
      .having(
        and(
          sql`min(${cashReceipts.updatedAt}) < ${runStartedAt}::timestamptz`,
          after
            ? sql`(min(${cashReceipts.updatedAt}), ${cashReceipts.chargeId}) > (${after.touchedAt}::timestamptz, ${after.chargeId}::uuid)`
            : undefined,
        ),
      )
      .orderBy(sql`min(${cashReceipts.updatedAt}) asc`, asc(cashReceipts.chargeId))
      .limit(limit);
  }

  private async sweepPage(limit: number, after: string | null): Promise<Array<{ id: string }>> {
    return this.dbService.db
      .select({ id: cmsWithdrawals.id })
      .from(cmsWithdrawals)
      .innerJoin(cmsMembers, eq(cmsMembers.cmsMemberId, cmsWithdrawals.cmsMemberId))
      .innerJoin(paymentIntents, eq(paymentIntents.id, cmsWithdrawals.intentId))
      .innerJoin(sweepCharge, eq(sweepCharge.id, cmsWithdrawals.chargeId))
      .where(
        and(
          eq(cmsWithdrawals.status, 'SUCCEEDED'),
          isNotNull(cmsMembers.cashReceiptNumber),
          ne(cmsMembers.cashReceiptNumber, ''),
          notInArray(paymentIntents.status, INACTIVE_INTENT_STATUSES),
          gt(cmsWithdrawals.updatedAt, new Date(Date.now() - SWEEP_WINDOW_MS)),
          // 상태와 상관없이 이 결제에 효성 행이 하나라도 있으면 줍지 않는다(어느 charge 에 달렸든)
          sql`not exists (select 1 from ${cashReceipts} where ${cashReceipts.provider} = 'HYOSUNG_CMS' and ${cashReceipts.intentId} = ${cmsWithdrawals.intentId})`,
          // 발급 기록이 그냥 물러나는 후보는 줍지 않는다 — 남겨 두면 매 회차 앞을 막아 시간 예산을 먹는다
          sql`not exists (select 1 from cash_receipts r where r.status in ('PENDING', 'ISSUED') and ${inSweepLeg('r.charge_id')})`,
          sql`${sweepCharge.amount} > coalesce((select sum(f.amount) from refunds f where f.status = 'SUCCEEDED' and ${inSweepLeg('f.charge_id')}), 0)`,
          after ? gt(cmsWithdrawals.id, after) : undefined,
        ),
      )
      .orderBy(asc(cmsWithdrawals.id))
      .limit(limit);
  }

  private async resolveOne(row: typeof cashReceipts.$inferSelect): Promise<HyosungOutcome['kind'] | null> {
    const receiptId = row.providerReceiptId;
    if (!receiptId) return null;

    let outcome = await this.lookup(receiptId);
    if (outcome.kind === 'not_found') {
      const resent = await this.claimAndSend(
        row.id,
        {
          cashReceiptId: receiptId,
          receiptNumber: row.customerIdentityNumber,
          supplyAmount: row.supplyAmount ?? 0,
          vatAmount: row.vatAmount ?? 0,
          serviceAmount: 0,
          totalAmount: row.amount,
        },
        true,
      );
      if (!resent) return null;

      outcome = resent;
    }

    await this.settle(row.id, outcome);

    return outcome.kind;
  }

  private async record(
    withdrawalId: string,
  ): Promise<{ receiptId: string; chargeId: string; dto: IssueCashReceiptDto } | null> {
    try {
      return await this.dbService.run((tx) => this.recordInTx(tx, withdrawalId));
    } catch (error: unknown) {
      // 동시에 들어온 다른 호출이 같은 charge 의 살아 있는 행을 먼저 넣었다
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  private async recordInTx(
    tx: TxFor<WalletSchema>,
    withdrawalId: string,
    replacesReceiptId: string | null = null,
  ): Promise<{ receiptId: string; chargeId: string; dto: IssueCashReceiptDto } | null> {
    const [withdrawal] = await tx
      .select()
      .from(cmsWithdrawals)
      .where(eq(cmsWithdrawals.id, withdrawalId))
      .limit(1)
      .for('update');
    if (!withdrawal || withdrawal.status !== 'SUCCEEDED') return null;

    const [member] = await tx
      .select()
      .from(cmsMembers)
      .where(eq(cmsMembers.cmsMemberId, withdrawal.cmsMemberId))
      .limit(1);
    const receiptNumber = member?.cashReceiptNumber;
    if (!receiptNumber) return null;

    const [intent] = await tx.select().from(paymentIntents).where(eq(paymentIntents.id, withdrawal.intentId)).limit(1);
    if (!intent || intent.status === 'CANCELED' || intent.status === 'FAILED') return null;

    const [charge] = await tx.select().from(charges).where(eq(charges.id, withdrawal.chargeId)).limit(1);
    if (!charge) return null;

    // 환불·다른 영수증은 결제분의 AUTHORIZE 와 CAPTURE 어느 쪽 id 로도 남는다
    const legIds = await legChargeIds(tx, charge);
    const [active] = await tx
      .select({ id: cashReceipts.id })
      .from(cashReceipts)
      .where(and(inArray(cashReceipts.chargeId, legIds), inArray(cashReceipts.status, ['PENDING', 'ISSUED'])))
      .limit(1);
    if (active) return null;

    const refunded = await tx
      .select({ amount: refunds.amount })
      .from(refunds)
      .where(and(inArray(refunds.chargeId, legIds), eq(refunds.status, 'SUCCEEDED')));
    const amount = charge.amount - refunded.reduce((total, r) => total + r.amount, 0);
    if (amount <= 0) return null;

    const id = randomUUID();
    const now = new Date();
    const providerReceiptId = newHyosungReceiptId(id, now);
    const { supplyAmount, vatAmount } = splitVat(amount);

    await tx.insert(cashReceipts).values({
      id,
      chargeId: ledgerLegChargeId(charge),
      intentId: withdrawal.intentId,
      userId: intent.userId,
      type: receiptTypeFromNumber(receiptNumber),
      customerIdentityNumber: receiptNumber,
      amount,
      currency: 'KRW',
      status: 'PENDING',
      provider: 'HYOSUNG_CMS',
      providerReceiptId,
      supplyAmount,
      vatAmount,
      replacesReceiptId,
    });

    return {
      receiptId: id,
      chargeId: charge.id,
      dto: {
        cashReceiptId: providerReceiptId,
        receiptNumber,
        supplyAmount,
        vatAmount,
        serviceAmount: 0,
        totalAmount: amount,
      },
    };
  }

  private async targetAmount(
    tx: Pick<TxFor<WalletSchema>, 'select'>,
    chargeAmount: number,
    legIds: string[],
  ): Promise<number> {
    const refunded = await tx
      .select({ amount: refunds.amount })
      .from(refunds)
      .where(and(inArray(refunds.chargeId, legIds), eq(refunds.status, 'SUCCEEDED')));

    return Math.max(0, chargeAmount - refunded.reduce((total, r) => total + r.amount, 0));
  }

  /** 다음 걸음을 정해 커밋한다 — 살아 있는 영수증의 취소, 또는 스위치가 꺼져 미뤘던 재발급. 할 게 없으면 null. */
  private async prepareReconcile(
    tx: TxFor<WalletSchema>,
    chargeAmount: number,
    legIds: string[],
  ): Promise<CancelStep | IssueStep | null> {
    await this.lockCharges(tx, legIds);

    const [live] = await tx
      .select()
      .from(cashReceipts)
      .where(
        and(
          eq(cashReceipts.provider, 'HYOSUNG_CMS'),
          eq(cashReceipts.status, 'ISSUED'),
          inArray(cashReceipts.chargeId, legIds),
        ),
      )
      .limit(1)
      .for('update');
    if (live) return this.markCancel(tx, live, chargeAmount, legIds);

    if (!issueEnabled()) return null;

    const [waiting] = await tx
      .select()
      .from(cashReceipts)
      .where(
        and(
          eq(cashReceipts.provider, 'HYOSUNG_CMS'),
          eq(cashReceipts.status, 'CANCELED'),
          eq(cashReceipts.attentionReason, REISSUE_PENDING),
          inArray(cashReceipts.chargeId, legIds),
        ),
      )
      .limit(1)
      .for('update');
    if (!waiting) return null;

    const now = new Date();
    await tx
      .update(cashReceipts)
      .set({ attentionReason: null, attentionAt: null, updatedAt: now })
      .where(eq(cashReceipts.id, waiting.id));

    const target = await this.targetAmount(tx, chargeAmount, legIds);
    if (target <= 0) return null;

    return this.recordReissue(tx, waiting, target, now);
  }

  private async markCancel(
    tx: TxFor<WalletSchema>,
    row: ReceiptRow,
    chargeAmount: number,
    legIds: string[],
  ): Promise<CancelStep | null> {
    if (!row.providerReceiptId) return null;

    const now = new Date();
    const marker = cancelMarkerOf(row.requestPayload);
    if (marker && cancelInFlight(row, marker, now)) return null;

    // 확정된 거절 뒤에는 저절로 다시 보내지 않는다 — 관리자 재시도가 사유를 지운 뒤에만 다시 취소한다
    const settled =
      !marker &&
      (row.attentionReason === 'CANCEL_REJECTED' || row.amount === (await this.targetAmount(tx, chargeAmount, legIds)));
    if (settled) {
      await this.clearReconcileMarker(tx, row, now);

      return null;
    }

    // 이어받을 때도 표식 시각을 새로 찍는다 — 겹친 호출이 보내는 중으로 보고 물러나게
    const requestedAt = now.toISOString();
    const since = marker?.since ?? requestedAt;
    await tx
      .update(cashReceipts)
      .set({
        requestPayload: {
          ...withoutMarkers(row.requestPayload, [RECONCILE_MARKER]),
          [CANCEL_MARKER]: { requestedAt, since },
        },
        updatedAt: now,
      })
      .where(eq(cashReceipts.id, row.id));

    return {
      kind: 'cancel',
      receiptId: row.id,
      providerReceiptId: row.providerReceiptId,
      resumed: marker !== null,
      requestedAt,
    };
  }

  private async clearReconcileMarker(tx: TxFor<WalletSchema>, row: ReceiptRow, now: Date): Promise<void> {
    if (row.requestPayload?.[RECONCILE_MARKER] === undefined) return;

    await tx
      .update(cashReceipts)
      .set({ requestPayload: withoutMarkers(row.requestPayload, [RECONCILE_MARKER]), updatedAt: now })
      .where(eq(cashReceipts.id, row.id));
  }

  private async markLegsForReconcile(tx: TxFor<WalletSchema>, legIds: string[]): Promise<void> {
    const live = and(
      eq(cashReceipts.provider, 'HYOSUNG_CMS'),
      inArray(cashReceipts.status, ['PENDING', 'ISSUED']),
      inArray(cashReceipts.chargeId, legIds),
    );
    // 취소를 확정 중인 행이 끝나기를 기다렸다가 다음 문장에서 새로 고른다 — 그 확정이 남긴 재발급 행까지 찍게
    await tx.select({ id: cashReceipts.id }).from(cashReceipts).where(live).orderBy(asc(cashReceipts.id)).for('update');

    const now = new Date();
    const payload = sql`case when jsonb_typeof(${cashReceipts.requestPayload}) = 'object' then ${cashReceipts.requestPayload} else '{}'::jsonb end`;
    await tx
      .update(cashReceipts)
      .set({
        requestPayload: sql`${payload} || jsonb_build_object(${RECONCILE_MARKER}::text, ${now.toISOString()}::text)`,
        updatedAt: now,
      })
      .where(live);
  }

  /** 앞 영수증의 번호·용도로 새 ID 의 PENDING 행을 남긴다. 회원 번호가 그새 지워졌어도 같은 사람 앞으로 다시 발급된다. */
  private async recordReissue(
    tx: TxFor<WalletSchema>,
    from: ReceiptRow,
    amount: number,
    now: Date,
  ): Promise<IssueStep> {
    const id = randomUUID();
    const providerReceiptId = newHyosungReceiptId(id, now);
    const { supplyAmount, vatAmount } = splitVat(amount);

    await tx.insert(cashReceipts).values({
      id,
      chargeId: from.chargeId,
      intentId: from.intentId,
      userId: from.userId,
      type: from.type,
      customerIdentityNumber: from.customerIdentityNumber,
      amount,
      currency: from.currency,
      status: 'PENDING',
      provider: 'HYOSUNG_CMS',
      providerReceiptId,
      supplyAmount,
      vatAmount,
      replacesReceiptId: from.id,
    });

    return {
      kind: 'issue',
      receiptId: id,
      dto: {
        cashReceiptId: providerReceiptId,
        receiptNumber: from.customerIdentityNumber,
        supplyAmount,
        vatAmount,
        serviceAmount: 0,
        totalAmount: amount,
      },
    };
  }

  private async cancel(step: CancelStep, chargeAmount: number, legIds: string[]): Promise<IssueStep | null> {
    const outcome = step.resumed
      ? await this.resumeCancel(step.providerReceiptId)
      : await this.sendCancel(step.providerReceiptId);

    return this.settleCancel(step, outcome, chargeAmount, legIds);
  }

  /** 결과를 모르는 취소를 이어받는다. 취소 완료면 확정, 아직 발급 완료면 같은 ID 로 다시 보낸다. 그 밖은 모름. */
  private async resumeCancel(cashReceiptId: string): Promise<HyosungOutcome> {
    const found = await this.lookup(cashReceiptId);
    if (found.kind === 'canceled') return found;
    if (found.kind === 'issued') return this.sendCancel(cashReceiptId);

    return { kind: 'unknown' };
  }

  /** 취소 거절도 같은 ID 로 조회해 확인한다 — 아직 발급 완료일 때만 거절로 확정하고, 취소 완료면 앞선 요청이 이미 취소한 것이다. */
  private async sendCancel(cashReceiptId: string): Promise<HyosungOutcome> {
    let outcome: HyosungOutcome;
    try {
      outcome = classifyHyosung(await this.cmsApiClient.cancelCashReceipt(cashReceiptId, '현금결제취소'), false);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Hyosung cash receipt cancel outcome unknown: id=${cashReceiptId}, error=${message}`);

      return { kind: 'unknown' };
    }

    if (outcome.kind === 'canceled') return outcome;
    if (outcome.kind !== 'rejected') return { kind: 'unknown' };

    const found = await this.lookup(cashReceiptId);
    if (found.kind === 'canceled') return found;
    if (found.kind === 'issued') return outcome;

    this.logger.error(
      `Hyosung cash receipt cancel rejected but lookup inconclusive, kept marker: id=${cashReceiptId}, code=${outcome.code}`,
    );

    return { kind: 'unknown' };
  }

  /** 표식이 이 호출이 찍은 그대로일 때만 반영하고, CANCELED 확정과 재발급 행(스위치 꺼짐이면 REISSUE_PENDING)을 한 트랜잭션에 남긴다 */
  private async settleCancel(
    step: CancelStep,
    outcome: HyosungOutcome,
    chargeAmount: number,
    legIds: string[],
  ): Promise<IssueStep | null> {
    return this.dbService.run(async (tx) => {
      await this.lockCharges(tx, legIds);

      const [row] = await tx
        .select()
        .from(cashReceipts)
        .where(eq(cashReceipts.id, step.receiptId))
        .limit(1)
        .for('update');
      if (!row || row.status !== 'ISSUED') return null;

      const marker = cancelMarkerOf(row.requestPayload);
      if (marker?.requestedAt !== step.requestedAt) return null;

      const now = new Date();
      const attempt = { attemptCount: row.attemptCount + 1, lastAttemptAt: now, updatedAt: now };

      if (outcome.kind === 'canceled') {
        const target = await this.targetAmount(tx, chargeAmount, legIds);
        const deferred = target > 0 && !issueEnabled();
        await tx
          .update(cashReceipts)
          .set({
            ...attempt,
            status: 'CANCELED',
            canceledAmount: row.amount,
            canceledAt: now,
            requestPayload: withoutMarkers(row.requestPayload),
            responsePayload: { ...row.responsePayload, cancelReceipt: outcome.data },
            attentionReason: deferred ? REISSUE_PENDING : null,
            attentionAt: deferred ? now : null,
          })
          .where(eq(cashReceipts.id, row.id));
        if (target <= 0 || deferred) return null;

        return this.recordReissue(tx, row, target, now);
      }

      if (outcome.kind === 'rejected') {
        this.logger.error(
          `Hyosung cash receipt cancel rejected: receipt=${row.id}, code=${outcome.code}, message=${outcome.message}`,
        );
        await tx
          .update(cashReceipts)
          .set({
            ...attempt,
            requestPayload: withoutMarkers(row.requestPayload),
            errorCode: outcome.code.slice(0, 128),
            errorMessage: outcome.message.slice(0, 500),
            attentionReason: 'CANCEL_REJECTED',
            attentionAt: now,
          })
          .where(eq(cashReceipts.id, row.id));

        return null;
      }

      // 표식은 남겨 크론이 계속 다시 본다
      const overdue = !row.attentionReason && now.getTime() - Date.parse(marker.since) > OUTCOME_UNKNOWN_AFTER_MS;
      if (overdue) {
        this.logger.error(`Hyosung cash receipt cancel outcome unknown over 3 days: receipt=${row.id}`);
      }
      await tx
        .update(cashReceipts)
        .set(overdue ? { ...attempt, attentionReason: 'CANCEL_UNKNOWN', attentionAt: now } : attempt)
        .where(eq(cashReceipts.id, row.id));

      return null;
    });
  }

  /** 보내기 직전에 행을 차지한다 — PENDING 이고 대신하는 영수증이 없고 다른 호출이 막 보내지 않았을 때만 보낸다 */
  private async claimAndSend(
    receiptId: string,
    dto: IssueCashReceiptDto,
    resend: boolean,
  ): Promise<HyosungOutcome | null> {
    const now = new Date();
    const cutoff = new Date(now.getTime() - RESOLVE_GRACE_MS).toISOString();
    const claimed = await this.dbService.db
      .update(cashReceipts)
      .set({ lastAttemptAt: now, updatedAt: now })
      .where(
        and(
          eq(cashReceipts.id, receiptId),
          eq(cashReceipts.status, 'PENDING'),
          sql`not exists (select 1 from cash_receipts r where r.replaces_receipt_id = ${cashReceipts.id})`,
          resend
            ? sql`coalesce(${cashReceipts.lastAttemptAt}, ${cashReceipts.createdAt}) < ${cutoff}::timestamptz`
            : isNull(cashReceipts.lastAttemptAt),
        ),
      )
      .returning({ id: cashReceipts.id });
    if (claimed.length === 0) {
      this.logger.warn(`Hyosung cash receipt send skipped, row not claimable: receipt=${receiptId}`);

      return null;
    }

    return this.sendAndConfirm(dto);
  }

  private async sendAndConfirm(dto: IssueCashReceiptDto): Promise<HyosungOutcome> {
    const outcome = await this.send(dto);
    if (outcome.kind !== 'rejected') return outcome;

    const lookup = await this.lookup(dto.cashReceiptId);
    if (lookup.kind === 'not_found') return outcome;
    if (lookup.kind === 'issued' || lookup.kind === 'canceled') return lookup;

    this.logger.error(
      `Hyosung cash receipt rejected but lookup inconclusive, kept pending: id=${dto.cashReceiptId}, code=${outcome.code}`,
    );

    return { kind: 'unknown' };
  }

  private async send(dto: IssueCashReceiptDto): Promise<HyosungOutcome> {
    try {
      return classifyHyosung(await this.cmsApiClient.issueCashReceipt(dto), false);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Hyosung cash receipt issue outcome unknown: id=${dto.cashReceiptId}, error=${message}`);

      return { kind: 'unknown' };
    }
  }

  private async lookup(cashReceiptId: string): Promise<HyosungOutcome> {
    try {
      return classifyHyosung(await this.cmsApiClient.getCashReceipt(cashReceiptId), true);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Hyosung cash receipt lookup failed: id=${cashReceiptId}, error=${message}`);

      return { kind: 'unknown' };
    }
  }

  /** 행을 잠가 아직 PENDING 일 때만 결과를 반영한다. 그 사이 다른 호출이 확정했으면 아무것도 안 한다. */
  private async settle(receiptId: string, outcome: HyosungOutcome): Promise<void> {
    await this.dbService.run(async (tx) => {
      const [row] = await tx.select().from(cashReceipts).where(eq(cashReceipts.id, receiptId)).limit(1).for('update');
      if (!row || row.status !== 'PENDING') return;

      const now = new Date();
      const attempt = { attemptCount: row.attemptCount + 1, lastAttemptAt: now, updatedAt: now };

      if (outcome.kind === 'issued') {
        await tx
          .update(cashReceipts)
          .set({
            ...attempt,
            status: 'ISSUED',
            receiptKey: outcome.data.receiptApprovalNumber ?? null,
            type: typeFromPurpose(outcome.data.receiptPurpose, row.type),
            responsePayload: { cashReceipt: outcome.data },
            issuedAt: now,
            attentionReason: null,
            attentionAt: null,
          })
          .where(eq(cashReceipts.id, row.id));

        return;
      }

      if (outcome.kind === 'canceled') {
        this.logger.error(`Hyosung cash receipt found canceled while pending: receipt=${row.id}`);
        await tx
          .update(cashReceipts)
          .set({
            ...attempt,
            status: 'CANCELED',
            receiptKey: outcome.data.receiptApprovalNumber ?? null,
            canceledAmount: row.amount,
            canceledAt: now,
            responsePayload: { cashReceipt: outcome.data },
            attentionReason: 'STATUS_MISMATCH',
            attentionAt: now,
          })
          .where(eq(cashReceipts.id, row.id));

        return;
      }

      if (outcome.kind === 'rejected') {
        this.logger.error(
          `Hyosung cash receipt issue rejected: receipt=${row.id}, code=${outcome.code}, message=${outcome.message}`,
        );
        await tx
          .update(cashReceipts)
          .set({
            ...attempt,
            status: 'FAILED',
            errorCode: outcome.code.slice(0, 128),
            errorMessage: outcome.message.slice(0, 500),
            attentionReason: 'ISSUE_REJECTED',
            attentionAt: now,
          })
          .where(eq(cashReceipts.id, row.id));

        return;
      }

      const overdue = !row.attentionReason && now.getTime() - row.createdAt.getTime() > OUTCOME_UNKNOWN_AFTER_MS;
      if (overdue) {
        this.logger.error(`Hyosung cash receipt outcome unknown over 3 days: receipt=${row.id}`);
      }
      await tx
        .update(cashReceipts)
        .set(overdue ? { ...attempt, attentionReason: 'OUTCOME_UNKNOWN', attentionAt: now } : attempt)
        .where(eq(cashReceipts.id, row.id));
    });
  }
}
