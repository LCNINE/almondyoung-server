import { Injectable, Logger } from '@nestjs/common';
import { CronOnce } from '@app/cron-once';
import { DbService } from '@app/db';
import { and, eq, inArray, lte } from 'drizzle-orm';
import { WalletSchema, cmsWithdrawals } from '../schema';
import { CmsWithdrawal } from '../types';
import { CmsApiClient, CmsPaymentData } from './cms-api.client';
import { kstTodayYyyymmdd, kstYesterdayYyyymmdd } from './cms-date.util';
import { ChargesService } from '../charges/charges.service';
import { StateTransitionService } from '../domain/state-transition/state-transition.service';
import { AutoCaptureService } from '../payment-intents/auto-capture.service';
import { GatewayEventType, buildPaymentIntentEventPayload } from '../messaging/gateway-event.builder';
import { PaymentIntentsService } from '../payment-intents/payment-intents.service';
import { InvoiceOutcomeService } from '../invoices/invoice-outcome.service';
import { subscriberRouting } from '../payment-intents/intent-metadata';
import { HyosungCashReceiptManager } from '../cash-receipts/hyosung/hyosung-cash-receipt.manager';

@Injectable()
export class CmsSettlementPollerService {
  private readonly logger = new Logger(CmsSettlementPollerService.name);

  constructor(
    private readonly dbService: DbService<WalletSchema>,
    private readonly cmsApi: CmsApiClient,
    private readonly chargesService: ChargesService,
    private readonly stateTransitionService: StateTransitionService,
    private readonly autoCaptureService: AutoCaptureService,
    private readonly paymentIntentsService: PaymentIntentsService,
    private readonly invoiceOutcomeService: InvoiceOutcomeService,
    private readonly hyosungCashReceipts: HyosungCashReceiptManager,
  ) {}

  /**
   * PENDING_SETTLEMENT 상태의 Intent에 대응하는 CMS 출금건의 결과를 폴링한다.
   * 매 30분 실행. 은행 영업시간 외에는 실행해도 무해 (결과가 없을 뿐).
   *
   * 출금일 «당일»부터 조회한다. 예전엔 D+1 부터만 물어봤는데, 그러면 결과가 당일에 나오더라도
   * 하루를 통째로 기다리게 된다 — 관측된 「출금일→결과 1일」의 그 1일이 효성의 속도가 아니라
   * 이 게이트였을 수 있다. 아직 안 끝난 건은 '출금중'/'출금대기'로 돌아와 다음 주기에 재조회되므로
   * 일찍 묻는 것 자체는 해가 없다. 다만 404(접수 유실) 판정만은 D+1 이후로 남긴다 — 당일의 404 는
   * 「아직 반영 안 됨」과 구별되지 않아서, 그걸 실패로 확정하면 정상 출금을 죽인다.
   */
  @CronOnce('0 */30 * * * *', { name: 'cms-settlement-poll' })
  async pollPendingSettlements(): Promise<void> {
    const today = kstTodayYyyymmdd();
    const pendingWithdrawals = await this.dbService.db
      .select()
      .from(cmsWithdrawals)
      .where(
        and(inArray(cmsWithdrawals.status, ['REQUESTED', 'PROCESSING']), lte(cmsWithdrawals.paymentDate, today)),
      );

    if (pendingWithdrawals.length === 0) return;

    this.logger.log(`Polling ${pendingWithdrawals.length} pending CMS withdrawal(s)`);

    for (const withdrawal of pendingWithdrawals) {
      try {
        await this.processWithdrawal(withdrawal);
      } catch (err) {
        this.logger.error(`Error polling CMS withdrawal ${withdrawal.transactionId}: ${err}`);
      }
    }
  }

  /**
   * 특정 cms_withdrawal UUID로 단건 폴링 (admin trigger).
   */
  async pollWithdrawalById(id: string): Promise<void> {
    const rows = await this.dbService.db.select().from(cmsWithdrawals).where(eq(cmsWithdrawals.id, id)).limit(1);
    const withdrawal = rows[0];
    if (!withdrawal) throw new Error('CMS withdrawal not found: ' + id);
    await this.processWithdrawal(withdrawal);
  }

  private async processWithdrawal(withdrawal: CmsWithdrawal): Promise<void> {
    const result = await this.cmsApi.getWithdrawal(withdrawal.transactionId);
    if (!result.ok) {
      // write-ahead 행인데 효성에 없다(404) = 접수 유실. 단 출금일 «당일»의 404 는 「아직 반영 안 됨」과
      // 구별되지 않으므로 확정하지 않는다 — D+1 이 지난 뒤의 404 만 실패로 굳힌다.
      const settledEnough = withdrawal.paymentDate <= kstYesterdayYyyymmdd();
      if (result.statusCode === 404 && settledEnough) {
        this.logger.warn(`CMS withdrawal ${withdrawal.transactionId} not found at provider — treating as lost request`);
        await this.handleWithdrawalFailure(withdrawal, {
          status: '출금실패',
          result: { code: 'CMS_NOT_ACCEPTED', message: '효성에 접수되지 않은 출금 요청(유실)' },
        });
        return;
      }
      if (result.statusCode === 404) {
        this.logger.log(
          `CMS withdrawal ${withdrawal.transactionId} not yet visible at provider (출금일 당일) — 다음 주기 재조회`,
        );
        return;
      }
      this.logger.warn(
        `CMS withdrawal query failed for ${withdrawal.transactionId}: ${result.error.code} ${result.error.message}`,
      );
      return;
    }

    const paymentData = result.data.payment;
    const apiStatus = paymentData.status ?? '';

    if (apiStatus === '출금성공') {
      await this.handleWithdrawalSuccess(withdrawal, paymentData);
    } else if (apiStatus === '출금실패') {
      // 당일의 실패는 굳히지 않는다 — 그날 안에 결과가 바뀌는지 확인된 적이 없다. 성공만 당일에 확정하고
      // 실패는 예전처럼 D+1 이후에 확정한다(재시도 일정도 그때부터라 예전과 같다).
      if (withdrawal.paymentDate > kstYesterdayYyyymmdd()) {
        this.logger.log(`CMS withdrawal ${withdrawal.transactionId} failed on payment day — D+1 에 확정`);
        return;
      }
      await this.handleWithdrawalFailure(withdrawal, paymentData);
    } else if (apiStatus === '출금중') {
      // 출금중 상태로 전환 (최초 REQUESTED에서 PROCESSING으로)
      if (withdrawal.status === 'REQUESTED') {
        await this.dbService.db
          .update(cmsWithdrawals)
          .set({ status: 'PROCESSING', updatedAt: new Date() })
          .where(eq(cmsWithdrawals.id, withdrawal.id));
      }
      // 다음 주기에 재조회
    }
    // 그 외(출금대기 등): 다음 주기에 재조회
  }

  private async handleWithdrawalSuccess(withdrawal: CmsWithdrawal, apiData: CmsPaymentData): Promise<void> {
    const correlationId = `cms-poller:${withdrawal.transactionId}`;
    const now = new Date().toISOString();

    const intent = await this.paymentIntentsService.findById(withdrawal.intentId);
    if (!intent) {
      this.logger.error(`Intent not found for withdrawal ${withdrawal.transactionId}: ${withdrawal.intentId}`);
      return;
    }

    // 가드: intent가 이미 종료상태(취소/실패)면 정산성공으로 charge/intent를 되살리지 않는다.
    // (취소는 성공했지만 효성 출금이 그 사이 집행돼버린 레이스) 출금은 실제로 빠졌으므로
    // withdrawal만 SUCCEEDED로 기록해 실태를 남기고, 수동 환불/정산 대상으로 둔다.
    if (intent.status === 'CANCELED' || intent.status === 'FAILED') {
      this.logger.error(
        `[CMS][RECONCILE] 정산성공이나 intent가 이미 ${intent.status} — 출금은 집행됨, 수동 환불/정산 필요: ` +
          `intentId=${withdrawal.intentId}, txId=${withdrawal.transactionId}`,
      );
      await this.dbService.db
        .update(cmsWithdrawals)
        .set({
          status: 'SUCCEEDED',
          resultCode: apiData.result?.code ?? null,
          resultMessage: apiData.result?.message ?? null,
          actualAmount: apiData.actualAmount ?? null,
          fee: apiData.fee ?? null,
          updatedAt: new Date(),
        })
        .where(eq(cmsWithdrawals.id, withdrawal.id));
      return;
    }

    const intentMeta = intent.metadata ?? {};

    // withdrawal·charge·intent 전이를 한 트랜잭션으로 묶어 부분커밋 분열(예: charge만 SUCCEEDED)을 막는다.
    await this.dbService.db.transaction(async (tx) => {
      // 1. cms_withdrawal → SUCCEEDED
      await tx
        .update(cmsWithdrawals)
        .set({
          status: 'SUCCEEDED',
          resultCode: apiData.result?.code ?? null,
          resultMessage: apiData.result?.message ?? null,
          actualAmount: apiData.actualAmount ?? null,
          fee: apiData.fee ?? null,
          updatedAt: new Date(),
        })
        .where(eq(cmsWithdrawals.id, withdrawal.id));

      // 2. charge → SUCCEEDED
      await this.chargesService.updateStatus(
        withdrawal.chargeId,
        'SUCCEEDED',
        { providerTransactionId: withdrawal.transactionId },
        tx,
      );

      // 3. intent → AUTHORIZED (expected PENDING_SETTLEMENT — 이미 취소됐으면 여기서 throw → 전체 롤백)
      await this.stateTransitionService.transitionIntent(
        withdrawal.intentId,
        'AUTHORIZED',
        {
          correlationId,
          reasonCode: 'CMS_SETTLEMENT_SUCCEEDED',
          reasonMessage: `CMS withdrawal ${withdrawal.transactionId} succeeded`,
          triggeredByType: 'SYSTEM',
          outboxEvent: {
            eventType: GatewayEventType.INTENT_AUTHORIZED,
            aggregateId: withdrawal.intentId,
            payload: buildPaymentIntentEventPayload({
              intentId: withdrawal.intentId,
              userId: intent.userId ?? '',
              status: 'AUTHORIZED',
              payableAmount: intent.payableAmount,
              currency: intent.currency,
              occurredAt: now,
              extra: subscriberRouting(intentMeta),
            }),
          },
        },
        'PENDING_SETTLEMENT',
        tx,
      );
    });

    await this.hyosungCashReceipts.issueForWithdrawal(withdrawal.id).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Hyosung cash receipt issue failed: withdrawal=${withdrawal.id}, error=${message}`);
    });

    // 4. auto-capture 시도
    await this.autoCaptureService.attemptAutoCapture(withdrawal.intentId, correlationId);

    // 5. 인보이스 기반 청구면 PAID 확정 + invoice.paid 발행(누락 시 stale reconcile 이 복구).
    if (intent.invoiceId) {
      await this.invoiceOutcomeService.markPaid(intent.invoiceId, intent.id);
    }

    this.logger.log(`CMS withdrawal ${withdrawal.transactionId} succeeded → intent ${withdrawal.intentId} AUTHORIZED`);
  }

  private async handleWithdrawalFailure(withdrawal: CmsWithdrawal, apiData: CmsPaymentData): Promise<void> {
    const correlationId = `cms-poller:${withdrawal.transactionId}`;
    const now = new Date().toISOString();

    const intent = await this.paymentIntentsService.findById(withdrawal.intentId);
    if (!intent) {
      this.logger.error(`Intent not found for withdrawal ${withdrawal.transactionId}: ${withdrawal.intentId}`);
      // 재폴링 방지 — withdrawal만 FAILED
      await this.dbService.db
        .update(cmsWithdrawals)
        .set({
          status: 'FAILED',
          resultCode: apiData.result?.code ?? null,
          resultMessage: apiData.result?.message ?? null,
          updatedAt: new Date(),
        })
        .where(eq(cmsWithdrawals.id, withdrawal.id));
      return;
    }

    // 이미 종료상태면 재전이(불법) 없이 withdrawal만 FAILED 기록
    if (intent.status === 'CANCELED' || intent.status === 'FAILED') {
      this.logger.warn(
        `[CMS] 출금 실패이나 intent가 이미 ${intent.status}: withdrawal만 FAILED 기록. intentId=${withdrawal.intentId}, txId=${withdrawal.transactionId}`,
      );
      await this.dbService.db
        .update(cmsWithdrawals)
        .set({
          status: 'FAILED',
          resultCode: apiData.result?.code ?? null,
          resultMessage: apiData.result?.message ?? null,
          updatedAt: new Date(),
        })
        .where(eq(cmsWithdrawals.id, withdrawal.id));
      return;
    }

    const intentMeta = intent.metadata ?? {};

    // 성공 경로와 대칭 — 한 tx로 묶어 부분커밋 고아(withdrawal=FAILED인데 intent는 PENDING_SETTLEMENT stuck) 방지
    await this.dbService.db.transaction(async (tx) => {
      // 1. cms_withdrawal → FAILED
      await tx
        .update(cmsWithdrawals)
        .set({
          status: 'FAILED',
          resultCode: apiData.result?.code ?? null,
          resultMessage: apiData.result?.message ?? null,
          updatedAt: new Date(),
        })
        .where(eq(cmsWithdrawals.id, withdrawal.id));

      // 2. charge → FAILED
      await this.chargesService.updateStatus(
        withdrawal.chargeId,
        'FAILED',
        {
          errorCode: apiData.result?.code ?? 'CMS_WITHDRAWAL_FAILED',
          errorMessage: apiData.result?.message ?? 'CMS withdrawal failed',
        },
        tx,
      );

      // 3. intent → FAILED (expected PENDING_SETTLEMENT)
      await this.stateTransitionService.transitionIntent(
        withdrawal.intentId,
        'FAILED',
        {
          correlationId,
          reasonCode: 'CMS_SETTLEMENT_FAILED',
          reasonMessage: `CMS withdrawal ${withdrawal.transactionId} failed: ${apiData.result?.message ?? ''}`,
          triggeredByType: 'SYSTEM',
          outboxEvent: {
            eventType: GatewayEventType.INTENT_FAILED,
            aggregateId: withdrawal.intentId,
            payload: buildPaymentIntentEventPayload({
              intentId: withdrawal.intentId,
              userId: intent.userId ?? '',
              status: 'FAILED',
              payableAmount: intent.payableAmount,
              currency: intent.currency,
              occurredAt: now,
              extra: {
                ...subscriberRouting(intentMeta),
                errorCode: apiData.result?.code,
                errorMessage: apiData.result?.message,
              },
            }),
          },
        },
        'PENDING_SETTLEMENT',
        tx,
      );
    });

    // 인보이스 기반 청구면 실패를 집계(PAST_DUE/UNCOLLECTIBLE 전이 + invoice.* 발행).
    if (intent.invoiceId) {
      await this.invoiceOutcomeService.registerAttemptFailure(
        intent.invoiceId,
        intent.id,
        apiData.result?.code ?? 'CMS_WITHDRAWAL_FAILED',
        apiData.result?.message ?? 'CMS withdrawal failed',
      );
    }

    this.logger.warn(`CMS withdrawal ${withdrawal.transactionId} failed → intent ${withdrawal.intentId} FAILED`);
  }
}
