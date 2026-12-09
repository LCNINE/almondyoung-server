import { randomUUID } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { DbService, TxFor } from '@app/db';
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, ne, notInArray, or, sql } from 'drizzle-orm';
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

/**
 * 효성 응답 하나를 판정한다. 인증 오류·5xx·네트워크는 효성이 받았는지 말해 주지 않으므로 모름.
 * 조회(lookup)는 거절을 돌려주지 않는다 — 발급 완료·취소 완료·404 만 확정이고 나머지(flag N, 모르는 상태, 그 밖의 4xx)는 모름이다.
 */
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

function withoutCancelMarker(payload: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!payload) return payload;

  const rest = { ...payload };
  delete rest[CANCEL_MARKER];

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

/**
 * 효성 CMS 현금영수증 발급. 기록(PENDING) → 트랜잭션 밖 전송 → 잠그고 확정 세 걸음이다.
 * 효성에는 멱등 키가 없어 행마다 고정한 영수증 ID 를 끝까지 같은 요청의 키로 쓴다 — 결과를 모르면 그 ID 로 조회하고,
 * 없다고 확인될 때만 같은 ID 로 다시 보낸다. 새 ID 로 다시 보내는 길은 없다.
 */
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

    const outcome = await this.sendAndConfirm(prepared.dto);
    await this.settle(prepared.receiptId, outcome);

    // 금액을 읽은 뒤 확정 전에 성공한 환불은 그 환불의 맞추기가 결과 모르는 발급 앞에서 물러났다 — 확정 직후 한 번 더 맞춘다
    if (outcome.kind === 'issued') await this.reconcileCharge(prepared.chargeId);
  }

  /**
   * 이 결제분의 효성 영수증을 목표 금액(출금액 − 성공한 환불)에 맞춘다. 받은 환불을 빼지 않고 목표에 맞추므로 몇 번 불려도 같다.
   * 금액이 다르면 취소(표식 → 트랜잭션 밖 전송 → 표식이 그대로일 때만 확정)하고, CANCELED 로 확정된 뒤에만 남은 금액으로 새로 발급한다.
   */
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

    // ponytail: 라운드 상한 3 — 취소·재발급 뒤 그 사이 성공한 환불까지 맞춘다. 남은 몫은 다음 환불·크론이 맞춘다
    for (let round = 0; round < 3; round++) {
      const step = await this.dbService.run((tx) => this.prepareReconcile(tx, charge.amount, legIds));
      if (!step) return;

      const issue = step.kind === 'issue' ? step : await this.cancel(step, charge.amount, legIds);
      if (!issue) return;

      await this.settle(issue.receiptId, await this.sendAndConfirm(issue.dto));
    }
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

    // 발급 못 하는 후보(전액 환불 등)가 앞을 막지 않게 id 순으로 쪽을 넘겨 기간 끝까지 본다
    // 시간 예산에 걸리면 다음 회차가 처음부터 다시 본다 — 후보는 모두 발급 대상이라 처리되면 행이 생겨 빠진다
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

  /**
   * 취소 표식이 남은 영수증과(스위치가 켜져 있으면) 재발급을 미룬 영수증의 결제분을 오래 안 본 것부터 다시 맞춘다.
   * 맞추기는 그 행의 updated_at 을 올리므로 이번 회차가 손댄 결제분은 회차 시작 시각 뒤로 밀려 다시 고르지 않는다.
   */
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
    const deferred = and(eq(cashReceipts.status, 'CANCELED'), eq(cashReceipts.attentionReason, REISSUE_PENDING));
    // 마이크로초까지 그대로 되짚도록 문자열로 받는다
    const touchedAt = sql<string>`min(${cashReceipts.updatedAt})::text`;

    return this.dbService.db
      .select({ chargeId: cashReceipts.chargeId, touchedAt })
      .from(cashReceipts)
      .where(and(eq(cashReceipts.provider, 'HYOSUNG_CMS'), issueEnabled() ? or(marked, deferred) : marked))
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
      outcome = await this.sendAndConfirm({
        cashReceiptId: receiptId,
        receiptNumber: row.customerIdentityNumber,
        supplyAmount: row.supplyAmount ?? 0,
        vatAmount: row.vatAmount ?? 0,
        serviceAmount: 0,
        totalAmount: row.amount,
      });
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
    if (!marker && row.attentionReason === 'CANCEL_REJECTED') return null;
    if (!marker && row.amount === (await this.targetAmount(tx, chargeAmount, legIds))) return null;

    // 이어받을 때도 표식 시각을 새로 찍는다 — 겹친 호출이 보내는 중으로 보고 물러나게
    const requestedAt = now.toISOString();
    await tx
      .update(cashReceipts)
      .set({ requestPayload: { ...row.requestPayload, [CANCEL_MARKER]: { requestedAt } }, updatedAt: now })
      .where(eq(cashReceipts.id, row.id));

    return {
      kind: 'cancel',
      receiptId: row.id,
      providerReceiptId: row.providerReceiptId,
      resumed: marker !== null,
      requestedAt,
    };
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
      const [row] = await tx
        .select()
        .from(cashReceipts)
        .where(eq(cashReceipts.id, step.receiptId))
        .limit(1)
        .for('update');
      if (!row || row.status !== 'ISSUED') return null;
      if (cancelMarkerOf(row.requestPayload)?.requestedAt !== step.requestedAt) return null;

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
            requestPayload: withoutCancelMarker(row.requestPayload),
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
            requestPayload: withoutCancelMarker(row.requestPayload),
            errorCode: outcome.code.slice(0, 128),
            errorMessage: outcome.message.slice(0, 500),
            attentionReason: 'CANCEL_REJECTED',
            attentionAt: now,
          })
          .where(eq(cashReceipts.id, row.id));

        return null;
      }

      await tx.update(cashReceipts).set(attempt).where(eq(cashReceipts.id, row.id));

      return null;
    });
  }

  /**
   * 거절은 같은 ID 로 조회해 404 일 때만 거절로 확정한다. 같은 ID 를 다른 호출이 먼저 보내 효성이 중복으로 거절했을 수 있어서다 —
   * 그때 FAILED 로 닫으면 먼저 보낸 쪽의 성공이 막히고 다음 발급이 새 ID 로 또 나간다.
   */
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
