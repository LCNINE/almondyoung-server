import { randomUUID } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { DbService, TxFor } from '@app/db';
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, notInArray, or, sql } from 'drizzle-orm';
import {
  CashReceiptType,
  WalletSchema,
  cashReceipts,
  charges,
  cmsMembers,
  cmsWithdrawals,
  paymentIntents,
  refunds,
} from '../../schema';
import { CmsApiClient, CmsApiResult, HyosungCashReceipt, IssueCashReceiptDto } from '../../cms/cms-api.client';
import { ledgerLegChargeId, legChargeIds } from '../../charges/ledger-leg';
import { newHyosungReceiptId, receiptTypeFromNumber, splitVat } from './hyosung-receipt-values';

export type HyosungOutcome =
  | { kind: 'issued' | 'canceled'; data: HyosungCashReceipt }
  | { kind: 'rejected'; code: string; message: string }
  | { kind: 'unknown' }
  | { kind: 'not_found' };

type HyosungReceiptResult = CmsApiResult<{ cashReceipt: HyosungCashReceipt }>;

const OUTCOME_UNKNOWN_AFTER_MS = 3 * 24 * 60 * 60 * 1000;
const SWEEP_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
// 첫 전송이 아직 날아가는 중인 행을 조회 404 로 오판해 다시 보내지 않게
const RESOLVE_GRACE_MS = 2 * 60 * 1000;
const INACTIVE_INTENT_STATUSES: Array<'CANCELED' | 'FAILED'> = ['CANCELED', 'FAILED'];
// ponytail: 한 번 줍기에 최대 10쪽까지 본다 — 발급 못 하는 출금(전액 환불 등)이 그보다 많으면 뒤쪽은 다음 날 이후로 밀린다
const SWEEP_MAX_PAGES = 10;

/**
 * 효성 응답 하나를 판정한다. 인증 오류·5xx·네트워크는 효성이 받았는지 말해 주지 않으므로 모름.
 * 조회(lookup)에서는 404 만 없음이고 그 밖의 4xx 는 발급 여부를 말해 주지 않으므로 모름이다.
 */
export function classifyHyosung(result: HyosungReceiptResult, lookup: boolean): HyosungOutcome {
  if (result.ok) {
    const data = result.data?.cashReceipt;
    if (!data) return { kind: 'unknown' };
    if (data.status === '발급 완료') return { kind: 'issued', data };
    if (data.status === '취소 완료') return { kind: 'canceled', data };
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
  }

  async resolvePending(limit = 50): Promise<{ scanned: number }> {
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

    for (const row of rows) {
      await this.resolveOne(row).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`Hyosung cash receipt resolve failed: receipt=${row.id}, error=${message}`);
      });
    }

    return { scanned: rows.length };
  }

  async sweepMissedIssues(limit = 50): Promise<{ scanned: number }> {
    if (!issueEnabled()) return { scanned: 0 };

    // 발급 못 하는 후보가 앞을 막지 않게 id 순으로 쪽을 넘긴다(전액 환불 판정은 issueForWithdrawal 이 한다)
    let scanned = 0;
    let after: string | null = null;
    for (let page = 0; page < SWEEP_MAX_PAGES; page++) {
      const rows = await this.sweepPage(limit, after);
      scanned += rows.length;

      for (const row of rows) {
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

  private async sweepPage(limit: number, after: string | null): Promise<Array<{ id: string }>> {
    return this.dbService.db
      .select({ id: cmsWithdrawals.id })
      .from(cmsWithdrawals)
      .innerJoin(cmsMembers, eq(cmsMembers.cmsMemberId, cmsWithdrawals.cmsMemberId))
      .innerJoin(paymentIntents, eq(paymentIntents.id, cmsWithdrawals.intentId))
      .where(
        and(
          eq(cmsWithdrawals.status, 'SUCCEEDED'),
          isNotNull(cmsMembers.cashReceiptNumber),
          notInArray(paymentIntents.status, INACTIVE_INTENT_STATUSES),
          gt(cmsWithdrawals.updatedAt, new Date(Date.now() - SWEEP_WINDOW_MS)),
          // 효성 행은 결제분의 AUTHORIZE id 에 단다 — 출금 charge 가 CAPTURE 면 그 승인 id 로도 찾는다
          sql`not exists (select 1 from ${cashReceipts} where ${cashReceipts.provider} = 'HYOSUNG_CMS' and (${cashReceipts.chargeId} = ${cmsWithdrawals.chargeId} or ${cashReceipts.chargeId}::text = (select ${charges.requestPayload} ->> 'authorizeChargeId' from ${charges} where ${charges.id} = ${cmsWithdrawals.chargeId})))`,
          after ? gt(cmsWithdrawals.id, after) : undefined,
        ),
      )
      .orderBy(asc(cmsWithdrawals.id))
      .limit(limit);
  }

  private async resolveOne(row: typeof cashReceipts.$inferSelect): Promise<void> {
    const receiptId = row.providerReceiptId;
    if (!receiptId) return;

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
  }

  private async record(withdrawalId: string): Promise<{ receiptId: string; dto: IssueCashReceiptDto } | null> {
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
  ): Promise<{ receiptId: string; dto: IssueCashReceiptDto } | null> {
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
