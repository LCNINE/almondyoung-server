import { randomUUID } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { DbService, TxFor } from '@app/db';
import { and, eq, gt, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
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
const INACTIVE_INTENT_STATUSES = ['CANCELED', 'FAILED'];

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

    const outcome = await this.send(prepared.dto);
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

    const rows = await this.dbService.db
      .select({ id: cmsWithdrawals.id })
      .from(cmsWithdrawals)
      .innerJoin(cmsMembers, eq(cmsMembers.cmsMemberId, cmsWithdrawals.cmsMemberId))
      .where(
        and(
          eq(cmsWithdrawals.status, 'SUCCEEDED'),
          isNotNull(cmsMembers.cashReceiptNumber),
          gt(cmsWithdrawals.updatedAt, new Date(Date.now() - SWEEP_WINDOW_MS)),
          sql`not exists (select 1 from ${cashReceipts} where ${cashReceipts.chargeId} = ${cmsWithdrawals.chargeId} and ${cashReceipts.provider} = 'HYOSUNG_CMS')`,
        ),
      )
      .orderBy(cmsWithdrawals.updatedAt)
      .limit(limit);

    for (const row of rows) {
      await this.issueForWithdrawal(row.id).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`Hyosung cash receipt sweep issue failed: withdrawal=${row.id}, error=${message}`);
      });
    }

    return { scanned: rows.length };
  }

  private async resolveOne(row: typeof cashReceipts.$inferSelect): Promise<void> {
    const receiptId = row.providerReceiptId;
    if (!receiptId) return;

    let outcome = classifyHyosung(await this.cmsApiClient.getCashReceipt(receiptId), true);
    if (outcome.kind === 'not_found') {
      outcome = await this.send({
        cashReceiptId: receiptId,
        receiptNumber: row.customerIdentityNumber,
        supplyAmount: row.supplyAmount ?? 0,
        vatAmount: row.vatAmount ?? 0,
        serviceAmount: 0,
        totalAmount: row.amount,
      });
      // 같은 ID 재전송의 거절은 이미 있다는 뜻일 수 있다 — 한 번 더 조회해 있으면 그것으로 확정한다
      if (outcome.kind === 'rejected') {
        const recheck = classifyHyosung(await this.cmsApiClient.getCashReceipt(receiptId), true);
        if (recheck.kind === 'issued' || recheck.kind === 'canceled') outcome = recheck;
      }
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
    if (!intent || INACTIVE_INTENT_STATUSES.includes(intent.status)) return null;

    const [charge] = await tx.select().from(charges).where(eq(charges.id, withdrawal.chargeId)).limit(1);
    if (!charge) return null;

    const [active] = await tx
      .select({ id: cashReceipts.id })
      .from(cashReceipts)
      .where(and(eq(cashReceipts.chargeId, charge.id), inArray(cashReceipts.status, ['PENDING', 'ISSUED'])))
      .limit(1);
    if (active) return null;

    const refunded = await tx
      .select({ amount: refunds.amount })
      .from(refunds)
      .where(and(eq(refunds.chargeId, charge.id), eq(refunds.status, 'SUCCEEDED')));
    const amount = charge.amount - refunded.reduce((total, r) => total + r.amount, 0);
    if (amount <= 0) return null;

    const id = randomUUID();
    const now = new Date();
    const providerReceiptId = newHyosungReceiptId(id, now);
    const { supplyAmount, vatAmount } = splitVat(amount);

    await tx.insert(cashReceipts).values({
      id,
      chargeId: charge.id,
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

  private async send(dto: IssueCashReceiptDto): Promise<HyosungOutcome> {
    try {
      return classifyHyosung(await this.cmsApiClient.issueCashReceipt(dto), false);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Hyosung cash receipt issue outcome unknown: id=${dto.cashReceiptId}, error=${message}`);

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
        this.logger.warn(`Hyosung cash receipt found canceled while pending: receipt=${row.id}`);
        await tx
          .update(cashReceipts)
          .set({
            ...attempt,
            status: 'CANCELED',
            receiptKey: outcome.data.receiptApprovalNumber ?? null,
            canceledAmount: row.amount,
            canceledAt: now,
            responsePayload: { cashReceipt: outcome.data },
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
