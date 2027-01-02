import { Injectable, Logger } from '@nestjs/common';
import { MembershipBenefitUsage } from './benefit/benefit-usage';
import { differenceInCalendarDays } from 'date-fns';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '@app/shared';
import type { Permission } from '@app/authorization';
import { SubscriptionContractReader } from './subscription/subscription-contract.reader';
import {
  SubscriptionCancellationManager,
  ImmediateCancellationResult,
  RecurringCancellationResult,
  UndoCancellationResult,
} from './subscription/subscription-cancellation.manager';
import { CancellationReasonReader } from './subscription/cancellation-reason.reader';
import { MembershipEventPublisher } from './membership-event.publisher';
import { MANUAL_TRANSFER_REASON_PREFIX, PaymentClientService, RefundOutcome } from './billing/payment-client.service';
import { InvoiceBillingManager } from './billing/invoice-billing.manager';
import { PauseReader } from './pause/pause.reader';
import { PauseManager } from './pause/pause.manager';
import { CancellationContext, CancellationContextReader } from './subscription/cancellation-context.reader';
import {
  CancellationMode,
  CancellationOption,
  REFUND_PROCESSING_BUSINESS_DAYS,
  WITHDRAWAL_WINDOW_DAYS,
} from './subscription/refund-policy.service';

type RefundReceiveAccount = { bank: string; accountNumber: string; holderName: string };

/** 완료된 환불을 고객 화면에 남겨두는 기간. 지나면 확인할 이유가 없다. */
const REFUND_STATUS_VISIBLE_DAYS = 30;

/** 정책 산정액을 넘는 환불에 필요한 권한. */
const REFUND_OVERRIDE_PERMISSION: Permission = 'membership.billing.refund_override';

export type {
  ImmediateCancellationResult,
  RecurringCancellationResult,
  UndoCancellationResult,
} from './subscription/subscription-cancellation.manager';
export type { CancellationReason } from './subscription/cancellation-reason.reader';

export interface CancellationResult {
  contractId: string;
  status: 'CANCELLED';
  cancelledAt: Date;
  refundEligible: boolean;
  refundAmount: number;
  refundStatus: 'COMPLETED' | 'FAILED' | 'PENDING' | 'NOT_APPLICABLE';
}

/** 고객·관리자에게 보여줄 해지 선택지 미리보기 */
export interface CancellationPreview {
  contractId: string;
  planName: { durationDays: number; price: number };
  isRecurring: boolean;
  alreadyScheduledForCancellation: boolean;
  recurringCancelledAt: string | null;
  currentPeriodEndsAt: string;
  nextBillingDate: string | null;
  recommendedMode: CancellationMode;
  withdrawalDaysRemaining: number;
  withdrawalWindowDays: number;
  refundProcessingBusinessDays: number;
  /** 해지 예약을 철회해 자동결제를 재개할 수 있는지. 1회 결제는 되살릴 정기결제가 없어 false. */
  canUndoCancellation: boolean;
  /** 관리자가 지급한 임시 이용권 계약인지. true 면 고객 해지가 거절되므로 화면이 해지 UI 를 그리지 않는다. */
  isAdminGrant: boolean;
  /**
   * 환불 대상 결제 내역이 있는지. 관리자 지급·cafe24 이관 계약은 결제가 없어 **환불 유형 자체가
   * 거부된다**(force-cancel 400). 견적 화면이 이 사실을 알아야 관리자가 금액·계좌를 다 채운 뒤에야
   * 막히는 일이 없다.
   */
  hasPaymentIntent: boolean;
  /**
   * 이번 결제 주기에 실제로 받은 멤버십 할인 — 환불 가능 여부를 가른 근거 그 자체.
   *
   * 화면이 이 숫자를 보여줘야 "혜택을 쓰셔서 환불이 안 됩니다" 가 검증 가능한 안내가 된다.
   * 판정은 `totalDiscountAmount > 0` 하나로 갈린다(주문 건수는 표시용).
   */
  currentPeriodBenefit: MembershipBenefitUsage;
  /** 위 혜택 사용량을 센 구간의 시작. 결제 기록이 없으면 null. */
  benefitPeriodStart: string | null;
  options: CancellationOption[];
}

/**
 * 구독 해지 서비스 (Business Layer)
 *
 * 흐름만 표현한다. 환불 정책 판단은 RefundPolicyService, 사실 수집은 CancellationContextReader,
 * 쓰기는 SubscriptionCancellationManager 가 담당한다.
 */
@Injectable()
export class SubscriptionCancellationService {
  private readonly logger = new Logger(SubscriptionCancellationService.name);

  constructor(
    private readonly contractReader: SubscriptionContractReader,
    private readonly contextReader: CancellationContextReader,
    private readonly cancellationManager: SubscriptionCancellationManager,
    private readonly reasonReader: CancellationReasonReader,
    private readonly membershipEventPublisher: MembershipEventPublisher,
    private readonly paymentClientService: PaymentClientService,
    private readonly invoiceBillingManager: InvoiceBillingManager,
    private readonly pauseReader: PauseReader,
    private readonly pauseManager: PauseManager,
  ) {}

  /**
   * 해지 미리보기 — 고객이 무엇을 고를 수 있고 얼마가 환불되는지.
   *
   * 실제 해지와 같은 컨텍스트/정책을 쓰므로 화면에 보인 금액과 실행 금액이 어긋나지 않는다.
   */
  async previewCancellation(userId: string): Promise<CancellationPreview> {
    const context = await this.loadContextForUser(userId);
    const isAdminGrant = (await this.contractReader.findAdminGrantDays(context.contract.id)) !== null;
    return this.toPreview(context, isAdminGrant);
  }

  /** 관리자 환불 견적 — 계약 ID 기준. 강제취소 다이얼로그의 금액 계산기. */
  async previewCancellationByContract(contractId: string): Promise<CancellationPreview> {
    const contract = await this.contractReader.findById(contractId);
    if (!contract) throw new NotFoundError(`구독 계약을 찾을 수 없습니다: ${contractId}`);

    const plan = await this.contractReader.findPlan(contract.planId);
    if (!plan) throw new NotFoundError(`플랜을 찾을 수 없습니다: ${contract.planId}`);

    const context = await this.contextReader.load({ contract, plan });
    if (!context) throw new ConflictError('활성 이용 권한이 없어 해지 견적을 낼 수 없습니다.');

    const isAdminGrant = (await this.contractReader.findAdminGrantDays(contract.id)) !== null;
    return this.toPreview(context, isAdminGrant);
  }

  /**
   * 고객 셀프 해지.
   *
   * 흐름: 계약 조회 → 선택한 방식 검증 → 상태 전이 → 환불 실행 → 자동청구 원천 차단 → 이벤트 발행
   */
  async cancelSubscription(
    userId: string,
    email: string | undefined,
    params: {
      reasonCode: string;
      reasonText?: string;
      /** 고객이 고른 해지 방식. 생략하면 정책 권장값. */
      cancelType?: CancellationMode;
      refundReceiveAccount?: RefundReceiveAccount;
      /**
       * 등록된 자동이체 계좌까지 삭제할지. 기본은 남긴다 — 해지만으로 출금은 이미 멈추고,
       * 남겨두면 재가입할 때 은행 재심사 없이 같은 계좌를 바로 쓸 수 있다.
       */
      deleteBillingMethod?: boolean;
    },
  ): Promise<ImmediateCancellationResult | RecurringCancellationResult> {
    // 환불 상한은 캐시 없이 확정한다 — 결제관리에서 방금 나간 환불을 못 보면 상한이 느슨해진다.
    const context = await this.loadContextForUser(userId, { fresh: true });
    const { contract, plan, decision } = context;

    await this.contextReader.assertCustomerCancellable(contract.id);

    const mode = params.cancelType ?? decision.recommendedMode;
    const option = mode === 'IMMEDIATE_REFUND' ? decision.immediateRefund : decision.atPeriodEnd;

    if (!option.available) {
      throw new BadRequestError(option.unavailableReason ?? '선택한 해지 방식을 사용할 수 없습니다.');
    }
    if (mode === 'AT_PERIOD_END' && context.alreadyScheduledForCancellation) {
      throw new ConflictError('이미 해지 예약된 구독입니다.');
    }
    if (option.requiresReceiveAccount && mode === 'IMMEDIATE_REFUND' && !params.refundReceiveAccount) {
      throw new BadRequestError('환불받을 계좌 정보가 필요합니다.');
    }

    // 정지 해제는 되돌릴 수 없으므로 **검증을 모두 통과한 뒤에** 한다. 앞에 두면 해지가 400/409 로
    // 거절된 고객까지 정지가 풀려, 아무것도 해지하지 않은 채 남은 정지 일수를 잃는다.
    await this.resumeIfPaused(userId);

    const result =
      mode === 'IMMEDIATE_REFUND'
        ? await this.cancellationManager.cancelImmediately(userId, contract, plan, params.reasonCode, params.reasonText, {
            eligible: option.refundAmount > 0,
            reason: option.refundKind,
            amount: option.refundAmount,
          })
        : await this.cancellationManager.cancelRecurringPayment(
            userId,
            contract,
            params.reasonCode,
            params.reasonText,
            context.isRecurring,
          );

    if (mode === 'IMMEDIATE_REFUND' && option.refundAmount > 0) {
      const outcome = await this.executeRefund({
        contractId: contract.id,
        userId: contract.userId,
        intentId: contract.lastPaymentIntentId,
        amount: option.refundAmount,
        reasonCode: params.reasonCode,
        reasonText: params.reasonText,
        refundReceiveAccount: params.refundReceiveAccount,
      });
      (result as ImmediateCancellationResult).refundStatus = this.toRefundStatus(outcome);
    }

    // 자동이체 약정 종료(재청구 원천 차단 + 은행에 걸린 효성 약정 정리 + 마감 전 예정 출금 취소).
    //
    // 단, INVOICE 경로의 해지예약은 미뤄야 한다 — 자격을 선지급했고 그 기간의 수금이 아직 남아 있어서,
    // 지금 약정을 지우면 출금이 실패해 무료 이용이 된다. 인보이스가 정산/소멸될 때
    // InvoiceOutcomeHandler 가 약정을 종료한다.
    const deferForInvoiceCollection =
      contract.billingPath === 'INVOICE' && result.type === 'RECURRING_CANCELLATION';
    if (deferForInvoiceCollection) {
      this.logger.log(
        `자동이체 약정 종료 보류 — 남은 인보이스 수금 후 처리 (contractId=${contract.id})`,
      );
      // 보류 사실을 남겨야 후속 정리가 이어진다. 그 주기의 수금이 이미 끝난 계약에는 인보이스
      // 이벤트가 더 오지 않아, 기록이 없으면 약정이 은행에 영구히 남는다.
      await this.cancellationManager.markAgreementRevokeDeferred(
        contract.id,
        contract.userId,
        (result as RecurringCancellationResult).currentPeriodEndsAt,
        params.deleteBillingMethod === true,
      );
    } else {
      await this.revokeBillingAgreementSafely(contract.id, contract.userId, params.deleteBillingMethod === true);
    }

    // 즉시취소(자격 회수)만 인보이스를 무효화한다 — 해지예약은 자격이 유지되는 기간의 수금이
    // 계속돼야 하므로 void 하면 무료 이용이 된다.
    if (contract.billingPath === 'INVOICE' && result.type === 'IMMEDIATE_CANCELLATION') {
      await this.invoiceBillingManager.voidInvoicesForContract(contract.id, 'SUBSCRIPTION_CANCELLED');
    }

    // 알림(해지 확인 메일)이 "언제까지 이용 가능한지 / 얼마가 환불되는지"를 그대로 안내할 수 있도록
    // 안내에 필요한 값을 이벤트에 함께 싣는다. notification 서비스는 사용자 조회를 하지 않는다.
    const immediate = result.type === 'IMMEDIATE_CANCELLATION';
    await this.membershipEventPublisher.publishStatusChanged({
      userId,
      email,
      status: immediate ? 'CANCELLED' : 'RECURRING_CANCELLED',
      occurredAt: new Date().toISOString(),
      contractId: contract.id,
      planId: plan.id,
      tierId: plan.tierId,
      reasonCode: params.reasonCode,
      reasonText: params.reasonText,
      // 안내에 쓰는 종료일은 전이 트랜잭션이 실제로 기록한 값이다 — 정지 해제로 연장된 뒤의
      // 종료일이라, 해지 전에 읽어둔 context 값(동결된 endsAt)을 쓰면 고객 안내가 어긋난다.
      periodEndsAt: immediate ? undefined : (result as RecurringCancellationResult).currentPeriodEndsAt,
      refundAmount: immediate ? (result as ImmediateCancellationResult).refundAmount : 0,
      refundStatus: immediate
        ? (result as ImmediateCancellationResult).refundStatus
        : 'NOT_APPLICABLE',
    });

    return result;
  }

  /**
   * 해지 예약 철회 (고객).
   *
   * 잔여기간이 남아있는 정기해지만 되돌릴 수 있다. 자동갱신을 되살리기 전에 wallet 자동이체 약정을
   * 먼저 복구해야 한다 — 해지 때 REVOKE 했으므로, 순서를 뒤집으면 다음 청구가
   * BILLING_AGREEMENT_NOT_FOUND 로 실패하고 즉시 해지로 이어진다.
   */
  async undoCancellation(userId: string, email: string | undefined): Promise<UndoCancellationResult> {
    const data = await this.contractReader.findContractWithPlan(userId);
    if (!data) throw new NotFoundError('활성 구독이 없습니다.');
    await this.contextReader.assertCustomerCancellable(data.contract.id);
    if (!data.contract.recurringCancelledAt) {
      throw new ConflictError('해지 예약된 구독이 아닙니다.');
    }

    // 1회 결제 계약은 되살릴 정기결제가 없다. 여기서 막지 않으면 아래 createBillingAgreement 가
    // 자동이체 약정을 새로 만들어, 정기결제에 동의한 적 없는 고객이 다음 달부터 청구된다.
    if (!(await this.contractReader.canResumeRecurring(data.contract))) {
      throw new ConflictError('1회 결제 건이라 되돌릴 자동결제가 없습니다. 멤버십은 종료일까지 그대로 이용하실 수 있습니다.');
    }

    const entitlement = await this.contractReader.findCurrentEntitlement(userId);
    if (!entitlement) {
      throw new ConflictError('이용 기간이 만료돼 해지 철회로 복구할 수 없습니다. 재가입이 필요합니다.');
    }

    // 약정 복구가 실패하면 상태를 되살리지 않는다(청구 불가 상태로 되살아나는 좀비 계약 방지).
    await this.paymentClientService.createBillingAgreement(userId, data.contract.id);

    const result = await this.cancellationManager.undoRecurringCancellation(
      userId,
      data.contract,
      entitlement.endsAt,
    );

    await this.membershipEventPublisher.publishStatusChanged({
      userId,
      email,
      status: 'ACTIVE',
      occurredAt: new Date().toISOString(),
      contractId: data.contract.id,
      planId: data.plan.id,
      tierId: data.plan.tierId,
    });

    return result;
  }

  /**
   * 해지 예약 (관리자 대행).
   *
   * 고객 셀프해지의 AT_PERIOD_END 와 **완전히 같은 일**을 한다. 이전에는 어드민이 '자동 연장 끄기'
   * (autoRenewal=false) 만 호출해서, 청구는 멈추지만 (1) recurringCancelledAt 이 없어 화면상 1회 결제로
   * 보이고 (2) 해지 사유가 남지 않으며 (3) 은행에 걸린 효성 자동이체 약정과 예정 출금이 그대로 살아
   * 있었다. CMS 는 환불이 불가하므로 예정 출금이 남는 것은 곧 돌려주기 어려운 출금이다.
   */
  async scheduleCancellationByAdmin(
    contractId: string,
    adminId: string,
    reason: string,
    customerEmail?: string,
    /** 고객이 자동이체 계좌 삭제까지 요청한 경우에만 true. 기본은 계좌를 남긴다. */
    deleteBillingMethod = false,
  ): Promise<RecurringCancellationResult> {
    const contract = await this.contractReader.findById(contractId);
    if (!contract) throw new NotFoundError(`구독 계약을 찾을 수 없습니다: ${contractId}`);
    if (contract.status !== 'ACTIVE') {
      throw new ConflictError('활성 상태인 구독만 해지 예약할 수 있습니다.');
    }
    if (contract.recurringCancelledAt) {
      throw new ConflictError('이미 해지 예약된 구독입니다.');
    }
    if (!contract.autoRenewal) {
      throw new BadRequestError('자동결제가 없는 1회 결제 계약입니다. 즉시 해지 + 환불을 사용하세요.');
    }

    const plan = await this.contractReader.findPlan(contract.planId);
    if (!plan) throw new NotFoundError(`플랜을 찾을 수 없습니다: ${contract.planId}`);

    await this.resumeIfPaused(contract.userId);

    const result = await this.cancellationManager.cancelRecurringPayment(
      contract.userId,
      contract,
      'ADMIN_REQUESTED',
      reason,
      true,
      { causedBy: 'ADMIN', causedByUserId: adminId },
    );

    // 셀프해지와 같은 이유로 INVOICE 경로 해지예약은 약정 종료를 보류한다(남은 수금이 실패하면 무료 이용).
    if (contract.billingPath === 'INVOICE') {
      await this.cancellationManager.markAgreementRevokeDeferred(
        contract.id,
        contract.userId,
        result.currentPeriodEndsAt,
        deleteBillingMethod,
      );
    } else {
      await this.revokeBillingAgreementSafely(contract.id, contract.userId, deleteBillingMethod);
    }

    await this.membershipEventPublisher.publishStatusChanged({
      userId: contract.userId,
      email: customerEmail,
      status: 'RECURRING_CANCELLED',
      occurredAt: new Date().toISOString(),
      contractId: contract.id,
      planId: plan.id,
      tierId: plan.tierId,
      reasonCode: 'ADMIN_REQUESTED',
      reasonText: reason,
      periodEndsAt: result.currentPeriodEndsAt,
      refundAmount: 0,
      refundStatus: 'NOT_APPLICABLE',
    });

    return result;
  }

  /**
   * 강제 구독 취소 (관리자 전용).
   *
   * 관리자는 정책 계산과 무관하게 금액을 정할 수 있다(장애 보상 등). 대신 실제 환불 결과를
   * 그대로 돌려준다 — 자동환불이 불가능한 수단이면 FAILED/PENDING 으로 표시돼야 한다.
   */
  async forceCancelSubscription(
    contractId: string,
    adminId: string,
    reason: string,
    refundType: 'FULL' | 'PARTIAL' | 'NONE',
    partialRefundAmount?: number,
    refundReason?: string,
    refundReceiveAccount?: RefundReceiveAccount,
    /** 정책 산정액 초과 환불 권한(membership.billing.refund_override) 보유 여부 */
    canOverridePolicyAmount = false,
    /** 해지 안내 메일 수신 주소. 없으면 알림이 발송되지 않는다(membership 은 사용자 조회를 하지 않는다). */
    customerEmail?: string,
    /** 고객이 자동이체 계좌 삭제까지 요청한 경우에만 true. 기본은 계좌를 남긴다. */
    deleteBillingMethod = false,
    /** 이어받기 계약이면 임시 이용권을 되살린다. 탈퇴 경로는 false. */
    restoreGrant = true,
  ): Promise<CancellationResult> {
    const contract = await this.contractReader.findById(contractId);
    if (!contract) throw new NotFoundError(`구독 계약을 찾을 수 없습니다: ${contractId}`);

    // 이미 취소된 계약을 다시 취소하면 환불이 한 번 더 나간다(Idempotency-Key 는 같은 요청의 재전송만
    // 막지, 두 번째 클릭·두 번째 CS 처리는 새 키로 통과한다). 자격은 이미 회수됐으므로 취소할 것도 없다.
    // 추가 환불이 필요하면 결제관리(wallet)에서 환불한다.
    if (contract.status === 'CANCELLED') {
      throw new ConflictError('이미 해지된 구독입니다. 추가 환불이 필요하면 결제관리에서 처리하세요.');
    }

    const plan = await this.contractReader.findPlan(contract.planId);
    if (!plan) throw new NotFoundError(`플랜을 찾을 수 없습니다: ${contract.planId}`);

    // 결제한 적이 없는 계약(관리자 무료 지급·이관분)에는 환불할 대상이 없다. 그대로 통과시키면
    // '환불 요청' 만 기록되고 돈은 나갈 수 없어, 관리자 화면에 "미완료 — N원 처리 필요" 가 영구히
    // 남는다(라이브에 이렇게 만들어진 잔재가 2건 있다). 보상이 필요하면 결제관리·포인트로 한다.
    if (refundType !== 'NONE' && !contract.lastPaymentIntentId) {
      throw new BadRequestError(
        '이 계약에는 환불 대상 결제 내역이 없습니다(관리자 지급·이관 계약). ' +
          '환불 없이 해지하거나, 보상이 필요하면 결제관리에서 처리하세요.',
      );
    }

    await this.assertRefundAmountAllowed({
      contract,
      plan,
      refundType,
      partialRefundAmount,
      canOverridePolicyAmount,
    });

    // 계좌 송금으로만 나갈 수 있는 환불(효성 CMS·무통장)에 수취 계좌가 없으면 여기서 막는다.
    // 통과시키면 자격만 회수되고 환불은 보낼 곳 없는 수동 대기로 영구히 남는다. 화면 검증에만
    // 맡길 수 없다 — 견적을 못 불러온 창(활성 권한 없음, 조회 실패)에서는 화면이 계좌를 요구하지
    // 못하는데, 집행 수단은 결제수단만으로 판정되므로 견적과 무관하게 성립한다.
    await this.assertReceiveAccountForManualRefund({
      intentId: contract.lastPaymentIntentId,
      amount: refundType === 'FULL' ? plan.price : (partialRefundAmount ?? 0),
      refundReceiveAccount,
    });

    const result = await this.cancellationManager.forceCancelSubscription(
      contract,
      plan,
      adminId,
      reason,
      refundType,
      partialRefundAmount,
      refundReason,
      restoreGrant,
    );

    await this.revokeBillingAgreementSafely(contract.id, contract.userId, deleteBillingMethod);

    // 인보이스 경로(ADR-0027) 계약이면 열린 인보이스도 무효화 — 취소 뒤 출금 방지.
    if (contract.billingPath === 'INVOICE') {
      await this.invoiceBillingManager.voidInvoicesForContract(contract.id, 'SUBSCRIPTION_FORCE_CANCELLED');
    }

    // 환불을 먼저 실행한 뒤 이벤트를 발행한다 — 안내 메일이 실제 환불 결과(PENDING=계좌 송금 대기 등)를
    // 담아야 하므로, 확정 전 상태를 실어 보내면 고객에게 잘못된 안내가 간다.
    // executeRefund 는 예외를 삼키므로 환불 실패가 그룹 제거 이벤트를 막지는 않는다.
    const finalResult =
      result.refundAmount > 0
        ? {
            ...result,
            refundStatus: this.toRefundStatus(
              await this.executeRefund({
                contractId: contract.id,
                userId: contract.userId,
                intentId: contract.lastPaymentIntentId,
                amount: result.refundAmount,
                reasonCode: 'ADMIN_CANCEL',
                reasonText: refundReason ?? reason,
                refundReceiveAccount,
              }),
            ),
          }
        : result;

    // 취소 이벤트 발행 (Medusa 고객 그룹 제거 + 해지 안내 알림)
    await this.membershipEventPublisher.publishStatusChanged({
      userId: contract.userId,
      email: customerEmail,
      status: 'CANCELLED',
      occurredAt: new Date().toISOString(),
      contractId: contract.id,
      planId: plan.id,
      tierId: plan.tierId,
      reasonCode: 'ADMIN_FORCED',
      reasonText: reason,
      refundAmount: finalResult.refundAmount,
      refundStatus: finalResult.refundStatus,
    });

    return finalResult;
  }

  /**
   * 수동 송금 환불 완료 처리 (관리자).
   *
   * 효성 CMS 는 PG 환불 API 가 없어 해지 시점에는 wallet 에 환불 행이 만들어지지 않는다.
   * 완료 처리 창구가 없으면 `refundCompleted` 가 영구히 false 로 남아 "미완료 — N원 처리 필요" 가
   * 계속 떠 있게 된다. 계좌 송금을 끝낸 관리자가 여기서 사실을 확정하고, 같은 송금을 wallet 에도
   * 기록해 현금영수증을 맞춘다(효성 CMS 결제만 기록된다).
   */
  async markManualRefundCompleted(
    contractId: string,
    adminId: string,
    params: { amount?: number; memo?: string },
  ): Promise<{ contractId: string; refundedAmount: number; refundCompletedAt: string }> {
    const contract = await this.contractReader.findById(contractId);
    if (!contract) throw new NotFoundError(`구독 계약을 찾을 수 없습니다: ${contractId}`);
    if (!contract.refundRequested) {
      throw new ConflictError('환불 요청이 없는 계약입니다.');
    }
    if (contract.refundCompleted) {
      throw new ConflictError('이미 환불 완료 처리된 계약입니다.');
    }

    const requested = contract.eligibleRefundAmount ?? 0;
    // 완료 기록에도 계좌를 다시 싣는다. 화면은 **최신** 환불 이벤트 하나만 읽으므로, 여기서 빼면
    // 완료로 찍는 순간 "어디로 보냈는지" 가 사라져 "환불이 안 들어왔다" 문의에 답할 수 없게 된다.
    const receiveAccount = (await this.contractReader.findManualRefundAccount(contractId)) ?? undefined;

    // wallet 이 이 결제로 이미 내보낸 돈이 있으면, 그 금액만큼은 관리자가 다시 보낼 것이 아니다.
    //  - 확정 대기(PENDING): 그 건은 결제관리가 닫는다. 여기서 완료로 찍으면 관리자 송금 + 결제관리
    //    확정으로 두 번 나간다.
    //  - 이미 성공(SUCCEEDED)한 환불이 요청액을 덮으면: PG 로 이미 나간 돈이다. 송금 없이 사실만
    //    정리한다(409 로 막으면 '미완료' 가 영구히 남는다).
    if (contract.lastPaymentIntentId) {
      const settlement = await this.findWalletRefundSettlement(contract.lastPaymentIntentId);
      // 지난번 이체했어요가 wallet 에 남기고 확정하지 못한 행은 이번 호출이 이어서 확정하므로 막지 않는다
      const ownPending =
        settlement.pendingRefundAmount > 0
          ? await this.findOwnManualTransferPendingAmount(contract.lastPaymentIntentId, contractId)
          : 0;
      const blockingPending = settlement.pendingRefundAmount - ownPending;
      if (blockingPending > 0) {
        throw new ConflictError(
          `결제관리에 확정 대기 중인 환불(${blockingPending.toLocaleString()}원)이 있습니다. ` +
            `이중 송금을 막기 위해 그 건은 결제관리에서 완료 처리해야 합니다.`,
        );
      }
      if (requested > 0 && settlement.alreadyRefundedAmount >= requested) {
        this.logger.warn(
          `수동 송금 불필요 — PG 환불이 이미 완료됨 (contractId=${contractId}, intentId=${contract.lastPaymentIntentId}, refunded=${settlement.alreadyRefundedAmount})`,
        );
        await this.cancellationManager.recordRefundOutcome(
          contractId,
          contract.userId,
          requested,
          {
            status: 'SUCCEEDED',
            refundedAmount: requested,
            errorCode: 'PG_REFUND_ALREADY_SETTLED',
            errorMessage: params.memo,
            receiveAccount,
          },
          { causedBy: 'ADMIN', causedByUserId: adminId },
        );
        return { contractId, refundedAmount: requested, refundCompletedAt: new Date().toISOString() };
      }
    }

    // 회사 계좌 이체는 경리나라 지출결의서가 먼저다. PG 로 이미 나간 건(위)은 이체가 없어 결의서도 없다.
    if (!contract.refundResolutionSubmittedAt) {
      throw new ConflictError('경리나라에 결의서를 먼저 올려 주세요.');
    }

    const refundedAmount = params.amount ?? requested;
    if (refundedAmount <= 0) throw new BadRequestError('환불 금액이 0원입니다.');
    // 실제로 보낸 금액이 요청액과 다르면 그대로 기록한다(추정하지 않는다). 다만 요청액 초과는 막는다.
    if (requested > 0 && refundedAmount > requested) {
      throw new BadRequestError(`환불 요청액(${requested.toLocaleString()}원)을 초과할 수 없습니다.`);
    }

    // wallet 이 환불을 알아야 현금영수증이 취소된다. wallet 기록이 실패하면 여기서도 완료로 찍지 않는다
    if (contract.lastPaymentIntentId) {
      await this.paymentClientService.recordSettledManualRefund(
        contract.lastPaymentIntentId,
        refundedAmount,
        contractId,
      );
    }

    await this.cancellationManager.recordRefundOutcome(
      contractId,
      contract.userId,
      requested,
      {
        status: 'SUCCEEDED',
        refundedAmount,
        errorCode: 'MANUAL_TRANSFER_CONFIRMED',
        errorMessage: params.memo,
        receiveAccount,
      },
      { causedBy: 'ADMIN', causedByUserId: adminId },
    );

    return { contractId, refundedAmount, refundCompletedAt: new Date().toISOString() };
  }

  async setRefundResolutionSubmitted(contractId: string, adminId: string, submitted: boolean) {
    return this.cancellationManager.setRefundResolutionSubmitted(contractId, adminId, submitted);
  }

  /** 이 계약의 이체했어요가 wallet 에 남긴 수동 송금 대기 금액. 못 읽으면 0 이라 대기 건이 그대로 막는다 */
  private async findOwnManualTransferPendingAmount(intentId: string, contractId: string): Promise<number> {
    const marker = `${MANUAL_TRANSFER_REASON_PREFIX}${contractId}`;

    try {
      const refunds = await this.paymentClientService.listWalletRefunds(intentId);

      return refunds
        .filter((r) => r.status === 'PENDING' && r.execution === 'MANUAL' && r.reasonCode === marker)
        .reduce((sum, r) => sum + r.amount, 0);
    } catch (err) {
      this.logger.warn(
        `환불 목록 조회 실패 — 확정 대기 건을 그대로 막는다 (intentId=${intentId}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );

      return 0;
    }
  }

  /**
   * wallet 기준으로 이 결제에서 이미 나간/잡힌 환불액. 조회가 실패하면 0 으로 본다 — 알 수 없는
   * 값으로 CS 의 유일한 완료 창구를 막아버리면 "미완료" 가 영구히 남는 쪽이 더 나쁘다.
   *
   * 돈이 나가는 판단이라 캐시를 쓰지 않는다(결제관리에서 방금 확정한 환불이 보여야 한다).
   */
  private async findWalletRefundSettlement(
    intentId: string,
  ): Promise<{ pendingRefundAmount: number; alreadyRefundedAmount: number }> {
    try {
      const refundability = await this.paymentClientService.getRefundability(intentId, { fresh: true });
      return {
        pendingRefundAmount: refundability.pendingRefundAmount ?? 0,
        alreadyRefundedAmount: refundability.alreadyRefundedAmount ?? 0,
      };
    } catch (err) {
      this.logger.warn(
        `확정 대기 환불 조회 실패 — 수동 완료를 막지 않는다 (intentId=${intentId}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { pendingRefundAmount: 0, alreadyRefundedAmount: 0 };
    }
  }

  /**
   * 고객이 자기 환불이 어디까지 왔는지 확인하는 값.
   *
   * 즉시해지하면 마이페이지가 비가입자 화면으로 바뀌어, 해지 직후 토스트를 놓치면 "얼마가 언제
   * 들어오는지" 를 다시 볼 방법이 없다. 계약이 해지된 뒤에도 조회되도록 상태와 무관하게 찾는다.
   * 계좌번호는 뒤 4자리만 남긴다 — 확인에는 충분하고, 노출 범위는 좁을수록 좋다.
   */
  async getRefundStatus(userId: string): Promise<{
    contractId: string;
    amount: number;
    status: 'COMPLETED' | 'PENDING' | 'FAILED';
    requestedAt: string | null;
    completedAt: string | null;
    refundProcessingBusinessDays: number;
    maskedAccount: { bank: string; accountNumber: string; holderName: string } | null;
  } | null> {
    const contract = await this.contractReader.findLatestRefundRequestedContract(userId);
    if (!contract) return null;

    // 완료된 환불은 한동안만 보여준다. 반년 전 환불이 재가입한 회원의 화면에 계속 떠 있으면
    // 소음일 뿐이다. 아직 안 나간 돈(PENDING/FAILED)은 기한 없이 보여준다.
    if (contract.refundCompleted && contract.refundCompletedAt) {
      const daysSinceCompletion = differenceInCalendarDays(new Date(), contract.refundCompletedAt);
      if (daysSinceCompletion > REFUND_STATUS_VISIBLE_DAYS) return null;
    }

    const status = contract.refundCompleted
      ? 'COMPLETED'
      : (await this.contractReader.findLatestRefundOutcome(contract.id)) === 'REFUND_FAILED'
        ? 'FAILED'
        : 'PENDING';
    const account = status === 'COMPLETED' ? null : await this.contractReader.findManualRefundAccount(contract.id);

    return {
      contractId: contract.id,
      amount: contract.eligibleRefundAmount ?? 0,
      status,
      requestedAt: contract.refundRequestedAt?.toISOString() ?? null,
      completedAt: contract.refundCompletedAt?.toISOString() ?? null,
      refundProcessingBusinessDays: REFUND_PROCESSING_BUSINESS_DAYS,
      maskedAccount: account
        ? { ...account, accountNumber: `****${account.accountNumber.slice(-4)}` }
        : null,
    };
  }

  /**
   * 내 멤버십이 왜 끝났는지 — 고객이 마이페이지에서 확인하는 값.
   *
   * 계좌 심사 거절·미수로 끊긴 고객에게 화면에 `가입하기` 만 남으면 **왜 끊겼는지 알 방법이 없다.**
   * 활성 자격이 있으면 알릴 것이 없으므로 null.
   */
  async getTerminationNotice(userId: string): Promise<{
    origin: string;
    originLabel: string;
    reasonLabel: string | null;
    notice: string;
    endedAt: string | null;
  } | null> {
    const entitlement = await this.contractReader.findCurrentEntitlement(userId);
    if (entitlement) return null;

    const contracts = await this.contractReader.findContractsByUserId(userId);
    const latest = contracts[0];
    if (!latest) return null;

    const info = await this.contractReader.resolveCancellation(latest);
    if (!info?.customerNotice) return null;

    return {
      origin: info.origin,
      originLabel: info.originLabel,
      reasonLabel: info.reasonLabel,
      notice: info.customerNotice,
      endedAt: info.endedAt,
    };
  }

  async getCancellationReasons() {
    return this.reasonReader.findActiveReasons();
  }

  /**
   * 관리자 환불 금액 상한 검사.
   *
   * 해지·환불 자체는 CS 의 일상 업무라 admin 에게 열려 있다. 위험한 건 **큰 금액을 정책 없이**
   * 환불하는 것(연간 회원에게 정산 없이 49,900원 전액 환불 등)이다.
   *
   * 그래서 한도를 `max(정책 산정액, 월 정가 1개월분)` 으로 둔다. 정책 산정액만으로 자르면 "월간
   * 7일 경과 → 정책상 0원" 인 계약에 소액 보상조차 못 하게 되어 CS 가 매번 master 를 불러야 한다.
   * 배송 지연 사과 같은 소액 보상은 admin 재량으로 두고, 그보다 큰 금액만 별도 권한을 요구한다.
   *
   * 견적을 낼 수 없는 상태(활성 권한 없음 등)면 상한을 강제하지 않는다 — 이미 종료된 계약의
   * 사후 보상 환불을 막아버리면 CS 가 손발이 묶인다.
   */
  private async assertRefundAmountAllowed(params: {
    contract: { id: string; planId: string; userId: string };
    plan: { price: number; durationDays: number; tierId: string };
    refundType: 'FULL' | 'PARTIAL' | 'NONE';
    partialRefundAmount?: number;
    canOverridePolicyAmount: boolean;
  }): Promise<void> {
    if (params.refundType === 'NONE' || params.canOverridePolicyAmount) return;

    const requested =
      params.refundType === 'FULL' ? params.plan.price : (params.partialRefundAmount ?? 0);
    if (requested <= 0) return;

    const context = await this.contextReader.load({
      contract: params.contract as Parameters<CancellationContextReader['load']>[0]['contract'],
      plan: params.plan as Parameters<CancellationContextReader['load']>[0]['plan'],
      fresh: true,
    });
    if (!context) return;

    const policyAmount = context.decision.immediateRefund.refundAmount;
    // admin 재량 소액 보상 한도 = 월 정가 1개월분
    const discretionLimit = await this.contractReader.findMonthlyListPrice(params.plan.tierId, params.plan.price);
    const ceiling = Math.max(policyAmount, discretionLimit);

    if (requested > ceiling) {
      throw new ForbiddenError(
        `환불 한도(${ceiling.toLocaleString()}원 — 정책 산정액 ${policyAmount.toLocaleString()}원, ` +
          `관리자 재량 한도 ${discretionLimit.toLocaleString()}원)를 초과하는 환불입니다. ` +
          `초과 환불에는 별도 권한(${REFUND_OVERRIDE_PERMISSION})이 필요합니다.`,
      );
    }
  }

  /**
   * 계좌 송금으로만 나갈 수 있는 환불에 수취 계좌가 붙어 있는지 확인한다.
   *
   * 판정 축은 **결제수단**이다(환불 가능 여부·정책 산정액과 무관). 효성 CMS 는 PG 환불 API 가 없어
   * 사람이 송금해야 하고, 무통장은 토스가 이 계좌로 송금한다. 둘 다 계좌가 없으면 환불을 끝낼 방법이
   * 없다 — "미완료 N원 처리 필요" 만 남고 보낼 곳을 아무도 모른다.
   *
   * 조회가 실패하면 막지 않는다. 알 수 없는 값으로 환불을 거부하면 자동환불이 되는 정상 건까지
   * 멈추고, 실제로 수동 건이었다면 결과가 PENDING 으로 그대로 드러난다.
   */
  private async assertReceiveAccountForManualRefund(params: {
    intentId: string | null;
    amount: number;
    refundReceiveAccount?: RefundReceiveAccount;
  }): Promise<void> {
    if (params.amount <= 0 || !params.intentId || params.refundReceiveAccount) return;

    let refundability;
    try {
      refundability = await this.paymentClientService.getRefundability(params.intentId, { fresh: true });
    } catch (err) {
      this.logger.warn(
        `환불 수단 조회 실패 — 계좌 검증을 건너뛴다 (intentId=${params.intentId}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return;
    }

    const manualOnly = refundability.autoRefundSupported === false;
    if (!manualOnly && refundability.requiresReceiveAccount !== true) return;

    throw new BadRequestError(
      manualOnly
        ? '자동이체(효성 CMS) 결제는 PG 환불이 불가해 계좌 송금으로만 환불할 수 있습니다. 환불 송금 계좌(은행·계좌번호·예금주)를 입력해주세요.'
        : '무통장 결제 환불은 송금할 계좌가 필요합니다. 환불 송금 계좌(은행·계좌번호·예금주)를 입력해주세요.',
    );
  }

  /**
   * 해지 전에 일시정지를 푼다.
   *
   * 정지 중에는 종료일이 동결돼 있고 재개 시점에 실제 정지 일수만큼 연장된다. 정지 상태 그대로
   * 해지하면 **이미 쌓인 정지 일수를 통째로 잃고, 남은 기간에도 혜택을 못 쓴다** — "잔여 기간을
   * 다 쓰고 끝낸다" 는 해지 예약의 뜻과 정반대다. 즉시해지도 정지 구간이 이용 기간에서 빠지는 건
   * 그대로이므로(정산은 pause_events 로 계산한다) 여기서 함께 풀어도 환불액은 달라지지 않는다.
   */
  private async resumeIfPaused(userId: string): Promise<void> {
    const paused = await this.pauseReader.findPausedEntitlement(userId);
    if (!paused?.pausedAt) return;

    this.logger.log(`해지 전 일시정지 해제 — 정지 일수를 종료일에 반영한다 (userId=${userId})`);
    await this.pauseManager.resumePause(userId, paused);
  }

  private async loadContextForUser(userId: string, opts?: { fresh?: boolean }): Promise<CancellationContext> {
    const data = await this.contractReader.findContractWithPlan(userId);
    if (!data) {
      const allContracts = await this.contractReader.findContractsByUserId(userId);
      if (allContracts.some((c) => c.status === 'CANCELLED')) {
        throw new ConflictError('이미 해지된 구독입니다.');
      }
      throw new NotFoundError('활성 구독이 없습니다.');
    }

    const context = await this.contextReader.load({
      contract: data.contract,
      plan: data.plan,
      fresh: opts?.fresh,
    });
    if (!context) throw new ConflictError('활성 이용 권한이 없습니다.');
    return context;
  }

  private toPreview(context: CancellationContext, isAdminGrant: boolean): CancellationPreview {
    return {
      contractId: context.contract.id,
      planName: { durationDays: context.plan.durationDays, price: context.plan.price },
      isRecurring: context.isRecurring,
      alreadyScheduledForCancellation: context.alreadyScheduledForCancellation,
      recurringCancelledAt: context.contract.recurringCancelledAt?.toISOString() ?? null,
      currentPeriodEndsAt: context.entitlement.endsAt,
      nextBillingDate: context.contract.nextBillingDate ?? null,
      recommendedMode: context.decision.recommendedMode,
      withdrawalDaysRemaining: context.decision.withdrawalDaysRemaining,
      withdrawalWindowDays: WITHDRAWAL_WINDOW_DAYS,
      refundProcessingBusinessDays: REFUND_PROCESSING_BUSINESS_DAYS,
      canUndoCancellation: context.alreadyScheduledForCancellation && context.isRecurring,
      isAdminGrant,
      hasPaymentIntent: !!context.contract.lastPaymentIntentId,
      currentPeriodBenefit: context.currentPeriodBenefit,
      benefitPeriodStart: context.benefitPeriodStart,
      options: [context.decision.atPeriodEnd, context.decision.immediateRefund],
    };
  }

  /**
   * 환불 실행 + 결과를 계약에 기록.
   *
   * 자동환불이 불가능한 수단(효성 CMS)은 wallet 을 호출해도 반드시 FAILED 로 떨어지므로 호출하지 않고
   * 곧바로 '수동 송금 대기'로 남긴다. 관리자가 계좌 송금 후 완료 처리해야 한다.
   */
  private async executeRefund(params: {
    contractId: string;
    userId: string;
    intentId: string | null;
    amount: number;
    reasonCode: string;
    reasonText?: string;
    refundReceiveAccount?: RefundReceiveAccount;
  }): Promise<RefundOutcome> {
    if (!params.intentId) {
      const outcome: RefundOutcome = { status: 'FAILED', refundedAmount: 0, errorCode: 'NO_PAYMENT_INTENT' };
      await this.cancellationManager.recordRefundOutcome(params.contractId, params.userId, params.amount, {
        ...outcome,
        receiveAccount: params.refundReceiveAccount,
      });
      return outcome;
    }

    // 자동환불 가능 여부는 wallet 이 소유한 사실이다(결제수단에 PG 환불 API 가 있는가). 호출자가
    // 저마다 판단하면 같은 CMS 계약이 고객 경로에선 PENDING, 관리자 경로에선 FAILED 로 남는다.
    if (await this.isManualRefundOnly(params.intentId)) {
      const outcome: RefundOutcome = {
        status: 'PENDING',
        refundedAmount: 0,
        errorCode: 'MANUAL_TRANSFER_REQUIRED',
        errorMessage: '자동이체(효성 CMS) 결제는 PG 환불이 불가해 관리자 계좌 송금으로 처리해야 합니다.',
      };
      this.logger.warn(
        `수동 환불 대기 등록 (contractId=${params.contractId}, intentId=${params.intentId}, amount=${params.amount})`,
      );
      // 송금할 계좌를 남기지 않으면 관리자가 어디로 보낼지 알 수 없어 환불을 끝낼 수 없다.
      await this.cancellationManager.recordRefundOutcome(params.contractId, params.userId, params.amount, {
        ...outcome,
        receiveAccount: params.refundReceiveAccount,
      });
      return outcome;
    }

    try {
      const outcome = await this.paymentClientService.refundByIntent(
        params.intentId,
        params.amount,
        params.reasonCode,
        params.reasonText,
        params.refundReceiveAccount,
      );
      if (outcome.status !== 'SUCCEEDED') {
        this.logger.error(
          `환불 미완료 (contractId=${params.contractId}, intentId=${params.intentId}, amount=${params.amount}, status=${outcome.status}, code=${outcome.errorCode})`,
        );
      }
      // 성공 건에도 계좌를 남긴다. 무통장 환불은 토스가 이 계좌로 송금하는데, 어디로 나갔는지
      // 남지 않으면 "환불이 안 들어왔다" 는 문의에 CS 가 답할 수가 없다(wallet 도 계좌를 저장하지 않는다).
      await this.cancellationManager.recordRefundOutcome(params.contractId, params.userId, params.amount, {
        ...outcome,
        receiveAccount: params.refundReceiveAccount,
      });
      return outcome;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `환불 요청 실패 (contractId=${params.contractId}, intentId=${params.intentId}, amount=${params.amount}): ${message}`,
        err instanceof Error ? err.stack : undefined,
      );
      const outcome: RefundOutcome = { status: 'FAILED', refundedAmount: 0, errorCode: 'REFUND_REQUEST_ERROR', errorMessage: message };
      await this.cancellationManager.recordRefundOutcome(params.contractId, params.userId, params.amount, {
        ...outcome,
        receiveAccount: params.refundReceiveAccount,
      });
      return outcome;
    }
  }

  /**
   * PG 자동환불이 불가능한 결제인지(효성 CMS 등). 조회가 실패하면 자동 경로를 시도한다 —
   * 실제로 환불 가능한 건을 수동 대기로 떨어뜨리면 고객이 받을 돈이 사람 손을 거쳐야만 나간다.
   */
  private async isManualRefundOnly(intentId: string): Promise<boolean> {
    try {
      const refundability = await this.paymentClientService.getRefundability(intentId);
      return refundability.autoRefundSupported === false;
    } catch (err) {
      this.logger.warn(
        `자동환불 가능 여부 조회 실패 — 자동 환불을 시도한다 (intentId=${intentId}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return false;
    }
  }

  private toRefundStatus(outcome: RefundOutcome): CancellationResult['refundStatus'] {
    if (outcome.status === 'SUCCEEDED') return 'COMPLETED';
    if (outcome.status === 'PENDING') return 'PENDING';
    return 'FAILED';
  }

  /**
   * 자동이체 약정 종료. 예정 출금 취소 → 약정 REVOKE → 효성 회원삭제까지 이어진다.
   *
   * 효성에는 약정해지 API 가 없고 회원삭제가 유일한 종료 수단이라, wallet 로컬 상태만 REVOKE 하면
   * 고객의 자동이체 약정이 은행에 그대로 남는다. 실패해도 해지 자체는 유지하되 계약 이벤트로
   * 후속 정리 대상을 남긴다(재청구는 DB 의 autoRenewal=false + nextBillingDate=null 로 이미 막혀 있다).
   */
  private async revokeBillingAgreementSafely(
    contractId: string,
    userId: string,
    deleteBillingMethod = false,
  ): Promise<void> {
    try {
      const result = await this.paymentClientService.terminateBillingMandate(contractId, deleteBillingMethod);
      if (result.cancelledWithdrawals > 0) {
        this.logger.log(
          `해지에 따라 예정 출금 ${result.cancelledWithdrawals}건 취소 (contractId=${contractId}) — 해당 금액은 출금되지 않는다.`,
        );
      }
      // 정리할 게 없는 정상 케이스가 둘 있다.
      //  - agreementFound=false: 애초에 자동이체 약정이 없는 계약(1회 결제). 모든 1회 결제 해지가
      //    허위 '정리 필요' 를 남기면 큐도 감사 로그도 못 믿게 된다.
      //  - 결제수단을 다른 활성 구독과 공유: 남은 구독이 그 수단을 계속 써야 하므로 더 할 일이 없다.
      // 계좌를 남긴 건 '정리 실패' 가 아니다 — 예정 출금이 지워지고 약정이 REVOKED 면 출금은 멈춘다.
      const nothingToClean =
        !result.agreementFound ||
        result.billingMethodKept === true ||
        result.skipReason === 'BILLING_METHOD_IN_USE_BY_OTHER_AGREEMENT';
      if (!result.mandateTerminated && !nothingToClean) {
        this.logger.warn(
          `자동이체 약정 미종료 (contractId=${contractId}, reason=${result.skipReason ?? 'UNKNOWN'})`,
        );
        await this.cancellationManager.markAgreementRevokePending(contractId, userId);
        return;
      }
      // 앞서 남은 보류/재시도 기록을 닫는다(해지예약 → 즉시해지). 닫지 않으면 이미 끝난 건이
      // 관리자 정리 큐에 계속 남는다.
      await this.closeOpenAgreementCleanup(contractId, userId, {
        agreementFound: result.agreementFound,
        mandateTerminated: result.mandateTerminated,
        cancelledWithdrawals: result.cancelledWithdrawals,
        skipReason: result.skipReason ?? null,
      });
    } catch (err) {
      this.logger.error(
        `자동이체 약정 종료 실패 — 자동청구는 DB 플래그로 차단됨, 약정 정리는 재시도 필요 (contractId=${contractId}): ${
          err instanceof Error ? err.message : String(err)
        }`,
        err instanceof Error ? err.stack : undefined,
      );
      await this.cancellationManager.markAgreementRevokePending(contractId, userId);
    }
  }

  /**
   * 열려 있는 정리 기록만 닫는다. 정리할 것이 없던 계약(1회 결제 등)까지 남기면 계약 로그가
   * 의미 없는 줄로 채워진다. 기록 실패는 삼킨다 — 약정 종료 자체는 이미 끝났다.
   */
  private async closeOpenAgreementCleanup(
    contractId: string,
    userId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    try {
      const latest = await this.contractReader.findLatestAgreementEventType(contractId);
      if (latest !== 'AGREEMENT_REVOKE_PENDING' && latest !== 'AGREEMENT_REVOKE_DEFERRED') return;
      await this.cancellationManager.markAgreementRevoked(contractId, userId, metadata);
    } catch (err) {
      this.logger.warn(
        `약정 정리 완료 기록 실패 (contractId=${contractId}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
