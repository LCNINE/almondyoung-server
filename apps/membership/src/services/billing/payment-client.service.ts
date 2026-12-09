import { Injectable, Logger } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { firstValueFrom } from 'rxjs';
import { randomUUID } from 'node:crypto';
import {
  MEMBERSHIP_PAYMENT_KIND_ARREARS,
  MEMBERSHIP_PAYMENT_KIND_FIELD,
} from '../arrears/arrears-payment.metadata';

// Wallet v4 API 타입 정의 (최신 아키텍처 반영)
export interface PaymentIntentRequest {
  customerId: string; // Wallet v4: customerId 사용 (userId가 아님)
  type: 'MEMBERSHIP_FEE'; // Wallet v4: 실제 사용하는 타입
  amount: number;
  metadata: {
    contractId: string;
    planId: string;
    billingCycle: string; // 정기결제 식별용
  };
}

export interface PaymentIntentResponse {
  id: string; // Wallet v4: 실제로는 'id' 필드 사용
  customerId: string;
  type: string;
  amount: number;
  status: 'PENDING' | 'AUTHORIZED' | 'CAPTURED' | 'FAILED' | 'CANCELED';
  metadata: Record<string, any>;
  createdAt: string;
  updatedAt: string;
}
/** wallet 이 환불 요청에 돌려주는 본문. provider 실패도 200 으로 오므로 status 를 반드시 본다. */
export interface WalletRefundResponse {
  intentId: string;
  refunds: Array<{
    id: string;
    amount: number;
    status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
    reasonCode?: string | null;
    reasonMessage?: string | null;
  }>;
}

/** wallet 이 관리자 송금 환불에 붙이는 reason_code 앞부분. 뒤에 계약 id 가 붙는다(wallet MANUAL_TRANSFER_REASON_PREFIX) */
export const MANUAL_TRANSFER_REASON_PREFIX = 'MEMBERSHIP_MANUAL_TRANSFER:';

/** wallet `GET /v1/payment-intents/:id/refunds` 의 한 행 */
export interface WalletRefundListItem {
  id: string;
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  amount: number;
  reasonCode: string | null;
  execution: 'AUTO' | 'MANUAL';
}

/** 환불 실행 결과. PENDING 은 수동 송금/확정 대기(무통장 등). */
export interface RefundOutcome {
  status: 'SUCCEEDED' | 'PENDING' | 'FAILED';
  refundedAmount: number;
  refundIds?: string[];
  errorCode?: string;
  errorMessage?: string;
}

/** 자동이체 약정 종료 결과 */
export interface MandateTerminationResult {
  agreementFound: boolean;
  /** 마감 전에 취소한 예정 출금 건수 — 이만큼은 돈이 아예 나가지 않는다 */
  cancelledWithdrawals: number;
  /** 효성 회원삭제(=은행 자동이체 등록 해지)까지 완료됐는지 */
  mandateTerminated: boolean;
  /** 요청에 따라(또는 다른 구독이 쓰고 있어) 계좌를 남겼는지. 남긴 건 정리 실패가 아니다. */
  billingMethodKept?: boolean;
  skipReason?: string;
}

/** 화면 경로에 있는 조회라 짧게 끊는다. 실패는 '자동환불 불가(수동 경로)'로 안전하게 떨어진다. */
const REFUNDABILITY_TIMEOUT_MS = 3000;
/** 같은 결제의 반복 조회를 흡수하는 TTL. 판단 보조값이라 짧은 staleness 는 무해하다. */
const REFUNDABILITY_TTL_MS = 30_000;
const REFUNDABILITY_CACHE_MAX = 500;

/** 이 결제를 환불할 수 있는 경로 정보 (wallet SoT) */
export interface RefundabilityInfo {
  intentId: string;
  refundableAmount: number;
  alreadyRefundedAmount: number;
  /**
   * wallet 에 아직 확정되지 않은 환불이 잡혀 있는 금액(무통장 수동 송금 확정 대기 등).
   *
   * 0 보다 크면 **그 건은 wallet 이 닫는다** — membership 이 따로 '송금 완료' 를 찍으면 관리자가
   * 계좌로 한 번 보내고 wallet 이 또 한 번 보내는 이중 환불이 된다.
   */
  pendingRefundAmount?: number;
  /** 지금 더 환불할 수 있는 금액. 정책 산정액의 상한이다. */
  remainingRefundableAmount?: number;
  /** false 면 PG 환불 API 가 없는 수단(효성 CMS) — 관리자 수동 송금만 가능 */
  autoRefundSupported: boolean;
  requiresReceiveAccount: boolean;
  methodTypes: string[];
}

// 추후 결제서버에서 결제정책을 판단하도록 바꿀것 즉 provider없애도됨
// Wallet v4: 서버 간 결제 실행 요청 (PaymentOrchestratorService 사용)
export interface PaymentProcessRequest {
  providerType: 'HMS_CARD' | 'HMS_BNPL' | 'TOSS'; // Wallet v4에서 실제 지원하는 Provider
  profileId?: string; // HMS_CARD의 경우 필수
  instrumentRef?: string; // HMS BNPL의 경우 사용
}

// Wallet v4: 실제 결제 실행 결과 (PaymentResult 인터페이스)
export interface PaymentProcessResponse {
  success: boolean;
  transactionId?: string;
  code?: string; // 도메인 코드(성공/실패)
  message?: string; // 사용자/로그 메시지
  raw?: unknown; // 원 응답 스냅샷(옵션)
}

export interface PaymentProfile {
  id: string;
  userId: string;
  isDefault: boolean;
  provider: string;
  status: 'ACTIVE' | 'INACTIVE';
  maskedInfo: string;
  createdAt: string;
}

export interface MembershipCheckoutIntentRequest {
  userId: string;
  planId: string;
  amount: number;
  returnUrl: string;
  currency?: string;
  email?: string;
  billingMode?: 'one_time' | 'recurring';
  /** 결제 완료 후 가입이 만들어질 때 이 동의에 이어 붙인다(`confirmCheckoutIntent`). */
  termsAgreementId?: string;
}

/**
 * wallet `payment_intent_status` enum 그대로(`apps/wallet/src/schema.ts`).
 * 이 목록이 wallet 보다 좁으면 실제로 오는 값이 타입에 없어 비교가 조용히 죽는다 —
 * 정합화 경로가 `String(intent.status)` 로 우회하고 있던 것이 그 증거다.
 */
export type WalletPaymentIntentStatus =
  | 'CREATED'
  | 'PROCESSING'
  | 'REQUIRES_ACTION'
  | 'AWAITING_DEPOSIT'
  | 'AUTHORIZED'
  | 'CAPTURED'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELED'
  | 'PENDING_SETTLEMENT'
  | 'PARTIALLY_CAPTURED';

export interface WalletPaymentIntentResponse {
  id: string;
  status: WalletPaymentIntentStatus;
  payableAmount: number;
  createdAt: string;
  /** 결제 자체의 만료 시각. wallet 이 만료 크론으로 이 시각 뒤의 intent 를 닫는다. */
  expiresAt?: string;
  metadata: {
    type?: string;
    planId?: string;
    userId?: string;
    email?: string;
    [key: string]: unknown;
  };
}

export interface ArrearsCheckoutIntentRequest {
  userId: string;
  /** 서버가 원장에서 더한 값. 클라이언트가 보낸 금액은 쓰지 않는다. */
  amount: number;
  currency: string;
  returnUrl: string;
  email?: string;
  /** 이 결제가 덮는 미수 원장 id 들. 청산은 이 목록으로만 한다. */
  arrearsIds: string[];
}

export interface MembershipCheckoutIntentResponse {
  intentId: string;
}

/** wallet 인보이스 권위 상태(ADR-0027 reconciliation 조회 응답). */
export interface WalletInvoiceResponse {
  invoiceId: string;
  status:
    | 'DRAFT'
    | 'OPEN'
    | 'MANDATE_PENDING'
    | 'ATTEMPTING'
    | 'PAST_DUE'
    | 'PAID'
    | 'UNCOLLECTIBLE'
    | 'MANDATE_REJECTED'
    | 'VOID';
  subscriberType: string;
  subscriberRef: string;
  periodStart: string;
  periodEnd: string;
  amount: number;
  currency: string;
  intentId: string | null;
  attemptCount: number;
  maxAttempts: number;
  errorCode: string | null;
  reason: string | null;
}

// // 멤버십 서버의 스케줄러 로직 (수정 제안)

// // 1. 만료된 멤버십 조회
// const expiredContracts = await this.contractService.findExpired();

// for (const contract of expiredContracts) {
//   // 2. 결제 의도 생성
//   const intent = await this.paymentClient.createPaymentIntent({
//     customerId: contract.userId,
//     type: 'MEMBERSHIP',
//     amount: contract.plan.price,
//     metadata: { contractId: contract.id, /* ... */ },
//   });

//   // 3. ✨ 결제 실행 요청 (프로필 정보 없이 Intent ID만 전달)
//   // 결제 서버가 알아서 기본 프로필로 결제할 것을 믿고 요청만 보냅니다.
//   await this.paymentClient.executePayment(intent.id);
// }

/**
 * 결제 서버 연동 클라이언트 서비스
 * CTO 지침: PaymentIntent/PaymentAttempt 중심의 백엔드 간 결제 모델
 */
export interface ActiveCmsLatestAgreement {
  userId: string;
  billingMethodId: string;
  cmsMemberStatus: string;
  latestAgreementAt: string;
}

@Injectable()
export class PaymentClientService {
  /** intentId → 환불 가능 정보. TTL 이 짧아 프로세스 메모리로 충분하다(인스턴스 간 공유 불필요). */
  private readonly refundabilityCache = new Map<string, { value: RefundabilityInfo; expiresAt: number }>();

  private readonly logger = new Logger(PaymentClientService.name);
  private readonly paymentServerUrl: string;

  constructor(
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
  ) {
    this.paymentServerUrl = this.configService.get<string>('PAYMENT_SERVER_URL', 'http://localhost:5000');
  }

  private getWalletConfig(): { url: string; key: string } {
    const url = this.configService.get<string>('WALLET_API_URL', this.paymentServerUrl);
    const key = this.configService.get<string>('WALLET_API_KEY');
    if (!url || !key) throw new Error('WALLET_API_URL or WALLET_API_KEY is not configured');
    return { url, key };
  }

  async createMembershipCheckoutIntent(
    request: MembershipCheckoutIntentRequest,
  ): Promise<MembershipCheckoutIntentResponse> {
    const { url: walletApiUrl, key: walletApiKey } = this.getWalletConfig();

    try {
      const response = await firstValueFrom(
        this.httpService.post<{ id: string }>(
          `${walletApiUrl}/v1/payment-intents`,
          {
            userId: request.userId,
            amount: request.amount,
            currency: request.currency ?? 'KRW',
            returnUrl: request.returnUrl,
            metadata: {
              type: 'MEMBERSHIP_FEE',
              planId: request.planId,
              userId: request.userId,
              ...(request.email ? { email: request.email } : {}),
              ...(request.billingMode ? { billingMode: request.billingMode } : {}),
              ...(request.termsAgreementId ? { termsAgreementId: request.termsAgreementId } : {}),
            },
          },
          {
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${walletApiKey}`,
              'Idempotency-Key': randomUUID(),
            },
          },
        ),
      );

      return { intentId: response.data.id };
    } catch (error) {
      this.logger.error(`Failed to create membership checkout intent: ${error.message}`);
      throw new Error(`Checkout intent creation failed: ${error.message}`);
    }
  }

  /**
   * 미수 청산용 checkout intent. 가입 결제와 **같은 `type: 'MEMBERSHIP_FEE'`** 를 쓴다 —
   * 미수는 못 받은 멤버십 요금이므로 wallet 이 멤버십 결제에 걸어 둔 정책(포인트 사용 불가 ·
   * 무통장 전용 · 환불 차단)이 그대로 적용돼야 한다. 새 type 을 만들면 그 정책이 조용히 빠진다.
   * 가입 결제와 갈라지는 것은 `membershipPaymentKind` 한 칸뿐이다.
   */
  async createArrearsCheckoutIntent(request: ArrearsCheckoutIntentRequest): Promise<MembershipCheckoutIntentResponse> {
    const { url: walletApiUrl, key: walletApiKey } = this.getWalletConfig();

    try {
      const response = await firstValueFrom(
        this.httpService.post<{ id: string }>(
          `${walletApiUrl}/v1/payment-intents`,
          {
            userId: request.userId,
            amount: request.amount,
            currency: request.currency,
            returnUrl: request.returnUrl,
            metadata: {
              type: 'MEMBERSHIP_FEE',
              [MEMBERSHIP_PAYMENT_KIND_FIELD]: MEMBERSHIP_PAYMENT_KIND_ARREARS,
              userId: request.userId,
              arrearsIds: request.arrearsIds,
              ...(request.email ? { email: request.email } : {}),
            },
          },
          {
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${walletApiKey}`,
              'Idempotency-Key': randomUUID(),
            },
          },
        ),
      );

      return { intentId: response.data.id };
    } catch (error) {
      this.logger.error(`Failed to create arrears checkout intent: ${error.message}`);
      throw new Error(`Arrears checkout intent creation failed: ${error.message}`);
    }
  }

  /**
   * Wallet v1 payment intent 상태 조회 (서버간 API key 인증)
   * confirm-checkout-intent 흐름에서 결제 검증에 사용
   */
  async getWalletPaymentIntent(intentId: string): Promise<WalletPaymentIntentResponse> {
    const { url: walletApiUrl, key: walletApiKey } = this.getWalletConfig();

    try {
      const response = await firstValueFrom(
        this.httpService.get<WalletPaymentIntentResponse>(`${walletApiUrl}/v1/payment-intents/${intentId}`, {
          headers: {
            Authorization: `Bearer ${walletApiKey}`,
          },
        }),
      );
      return response.data;
    } catch (error) {
      this.logger.error(`Failed to get wallet payment intent ${intentId}: ${error.message}`);
      if (error.response?.status === 404) {
        throw new Error(`Payment intent not found: ${intentId}`);
      }
      throw new Error(`Wallet payment intent retrieval failed: ${error.message}`);
    }
  }

  /**
   * 같은 조회인데 «없음»을 예외가 아니라 null 로 돌려준다. 있는지 없는지가 분기인 호출자
   * (직전 청산 결제가 아직 살아 있는가)가 예외 메시지를 문자열로 갈라 읽지 않게 한다.
   * 404 가 아닌 실패는 그대로 던진다 — 「못 물어봤다」를 「없다」로 읽으면 결제가 하나 더 생긴다.
   */
  async getWalletPaymentIntentOrNull(intentId: string): Promise<WalletPaymentIntentResponse | null> {
    const { url: walletApiUrl, key: walletApiKey } = this.getWalletConfig();

    try {
      const response = await firstValueFrom(
        this.httpService.get<WalletPaymentIntentResponse>(`${walletApiUrl}/v1/payment-intents/${intentId}`, {
          headers: { Authorization: `Bearer ${walletApiKey}` },
        }),
      );
      return response.data;
    } catch (error) {
      if (error.response?.status === 404) return null;
      this.logger.error(`Failed to get wallet payment intent ${intentId}: ${error.message}`);
      throw new Error(`Wallet payment intent retrieval failed: ${error.message}`);
    }
  }

  /**
   * 빌링 멱등키로 wallet intent 권위 상태를 조회한다(reconciliation 용).
   * intent 가 아직 없으면(커맨드 유실 등) null 을 반환한다.
   */
  async getWalletIntentByIdempotencyKey(idempotencyKey: string): Promise<WalletPaymentIntentResponse | null> {
    const { url: walletApiUrl, key: walletApiKey } = this.getWalletConfig();

    try {
      const response = await firstValueFrom(
        this.httpService.get<WalletPaymentIntentResponse>(`${walletApiUrl}/v1/payment-intents/by-idempotency-key`, {
          params: { key: idempotencyKey },
          headers: { Authorization: `Bearer ${walletApiKey}` },
        }),
      );
      return response.data;
    } catch (error) {
      if (error.response?.status === 404) {
        return null; // intent 미생성 = 커맨드가 wallet 에 도달/처리되지 않음
      }
      this.logger.error(`Failed to get wallet intent by idempotencyKey ${idempotencyKey}: ${error.message}`);
      throw new Error(`Wallet intent lookup by idempotencyKey failed: ${error.message}`);
    }
  }

  /**
   * 인보이스 멱등키로 wallet 인보이스 권위 상태를 조회한다(ADR-0027 reconciliation).
   * 인보이스가 아직 없으면(커맨드 유실/미발행) null 을 반환한다.
   */
  async getWalletInvoiceByIdempotencyKey(idempotencyKey: string): Promise<WalletInvoiceResponse | null> {
    const { url: walletApiUrl, key: walletApiKey } = this.getWalletConfig();

    try {
      const response = await firstValueFrom(
        this.httpService.get<WalletInvoiceResponse>(`${walletApiUrl}/v1/invoices/by-idempotency-key`, {
          params: { key: idempotencyKey },
          headers: { Authorization: `Bearer ${walletApiKey}` },
        }),
      );
      return response.data;
    } catch (error) {
      if (error.response?.status === 404) {
        return null; // 인보이스 미발행 = 커맨드가 wallet 에 도달/처리되지 않음
      }
      this.logger.error(`Failed to get wallet invoice by idempotencyKey ${idempotencyKey}: ${error.message}`);
      throw new Error(`Wallet invoice lookup by idempotencyKey failed: ${error.message}`);
    }
  }

  /** 활성 CMS 계좌별 마지막 동의자료 시각 — 어드민 가입 누락 탐지용 */
  async listActiveCmsLatestAgreements(): Promise<ActiveCmsLatestAgreement[]> {
    const { url: walletApiUrl, key: walletApiKey } = this.getWalletConfig();
    const response = await firstValueFrom(
      this.httpService.get<ActiveCmsLatestAgreement[]>(
        `${walletApiUrl}/v1/billing-methods/cms/active-latest-agreements`,
        { headers: { Authorization: `Bearer ${walletApiKey}` } },
      ),
    );
    return response.data;
  }

  async createBillingAgreement(
    userId: string,
    contractId: string,
    billingMethodId?: string,
    idempotencyKey?: string,
    opts?: { allowPendingMandate?: boolean },
  ): Promise<void> {
    const { url: walletApiUrl, key: walletApiKey } = this.getWalletConfig();

    await firstValueFrom(
      this.httpService.post(
        `${walletApiUrl}/v1/billing-agreements`,
        {
          userId,
          subscriberRef: contractId,
          subscriberType: 'MEMBERSHIP',
          ...(billingMethodId ? { billingMethodId } : {}),
          // ADR-0027 선적용: 인보이스 경로는 CMS 심사 중 계좌도 정기결제 수단으로 허용
          ...(opts?.allowPendingMandate ? { allowPendingMandate: true } : {}),
        },
        {
          headers: {
            Authorization: `Bearer ${walletApiKey}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': idempotencyKey ?? `membership:billing-agreement:${userId}:${contractId}`,
          },
        },
      ),
    );
  }

  /**
   * 이 결제를 실제로 환불할 수 있는지 wallet 에 확인한다.
   *
   * 효성 CMS(자동이체)는 환불 API 가 없어 autoRefundSupported=false 로 돌아온다. 이 확인 없이
   * "환불 완료" 를 안내하면 자격만 회수되고 돈은 안 나가는 사고가 된다.
   */
  async getRefundability(intentId: string, opts?: { fresh?: boolean }): Promise<RefundabilityInfo> {
    // 돈이 실제로 나가는 순간의 판단(환불 상한 확정, 수동 송금 완료 처리, 환불 규모 판정)은 캐시를
    // 믿지 않는다 — 결제관리에서 방금 나간 환불이 30초 동안 안 보이면 상한이 느슨해진다.
    const cached = opts?.fresh ? undefined : this.refundabilityCache.get(intentId);
    if (cached && cached.expiresAt > Date.now()) return cached.value;

    const { url: walletApiUrl, key: walletApiKey } = this.getWalletConfig();

    const response = await firstValueFrom(
      this.httpService.get<RefundabilityInfo>(`${walletApiUrl}/v1/payment-intents/${intentId}/refundability`, {
        headers: { Authorization: `Bearer ${walletApiKey}` },
        // 이 조회는 화면 렌더링 경로(마이페이지 진입)에 있다. wallet 이 느려질 때 마이페이지 전체가
        // 함께 느려지지 않도록 짧게 끊고, 실패는 호출자가 '수동 환불 경로'로 안전하게 흡수한다.
        timeout: REFUNDABILITY_TIMEOUT_MS,
      }),
    );

    this.cacheRefundability(intentId, response.data);
    return response.data;
  }

  /**
   * 같은 결제를 짧은 간격으로 반복 조회하는 것을 막는다(마이페이지 새로고침·미리보기→실행 연속 호출).
   *
   * 이 값은 판단 보조(자동환불 가능 여부·환불 상한)일 뿐 집행의 권위가 아니다 — 실제 환불은 wallet 이
   * 자기 상태로 다시 판단하므로, 짧은 staleness 는 과환불로 이어지지 않는다.
   */
  private cacheRefundability(intentId: string, value: RefundabilityInfo): void {
    // 무한 증식 방지 — 오래된 항목부터 비운다(TTL 이 짧아 실제로는 거의 차지 않는다).
    if (this.refundabilityCache.size >= REFUNDABILITY_CACHE_MAX) {
      const oldest = this.refundabilityCache.keys().next().value;
      if (oldest) this.refundabilityCache.delete(oldest);
    }
    this.refundabilityCache.delete(intentId);
    this.refundabilityCache.set(intentId, { value, expiresAt: Date.now() + REFUNDABILITY_TTL_MS });
  }

  /**
   * 환불 실행. wallet 은 provider 환불이 실패해도 200 + status=FAILED 로 응답하므로
   * 반드시 본문을 해석해 실제 결과를 돌려준다(void 로 삼키면 실패가 성공으로 보고된다).
   */
  async refundByIntent(
    intentId: string,
    amount: number,
    reasonCode?: string,
    reasonMessage?: string,
    refundReceiveAccount?: { bank: string; accountNumber: string; holderName: string },
  ): Promise<RefundOutcome> {
    const { url: walletApiUrl, key: walletApiKey } = this.getWalletConfig();

    const response = await firstValueFrom(
      this.httpService.post<WalletRefundResponse>(
        `${walletApiUrl}/v1/payment-intents/${intentId}/refund`,
        // 멤버십 결제는 wallet 에서 환불 차단됨. 이 경로는 정책상 예외 환불(admin 강제취소,
        // 셀프해지 중 이번 주기 혜택 미사용 건)이므로 차단을 우회한다.
        // refundReceiveAccount 는 무통장(가상계좌) 결제 환불 시 필수 — 없으면 wallet 이 수동환불(PENDING)로 폴백.
        // kind: 이 클라이언트의 환불은 전부 구독료다. 값 정본은 apps/wallet/src/schema.ts `refundKindEnum`(`apps/wallet/src/refunds/refund-kind-copies.spec.ts` 가 지킨다).
        { amount, kind: 'SUBSCRIPTION_FEE', reasonCode, reasonMessage, allowMembershipRefund: true, refundReceiveAccount },
        {
          headers: {
            Authorization: `Bearer ${walletApiKey}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': `membership:refund:${intentId}:${amount}`,
          },
        },
      ),
    );

    return this.interpretRefundResponse(response.data, amount);
  }

  /** 관리자가 이미 송금한 환불을 wallet 에도 남긴다. 같은 계약의 중복 기록은 wallet 의 reason_code 유니크가 막는다 */
  async recordSettledManualRefund(
    intentId: string,
    amount: number,
    contractId: string,
  ): Promise<{ recorded: boolean }> {
    const { url: walletApiUrl, key: walletApiKey } = this.getWalletConfig();

    // 멱등 키는 호출마다 새로 만든다. 같은 키면 실패 응답이 재생돼 다시 눌러도 같은 실패만 받는다
    const response = await firstValueFrom(
      this.httpService.post<{ recorded: boolean }>(
        `${walletApiUrl}/v1/payment-intents/${intentId}/refund/manual-settled`,
        { amount, reference: contractId },
        {
          headers: {
            Authorization: `Bearer ${walletApiKey}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': randomUUID(),
          },
        },
      ),
    );

    return { recorded: response.data?.recorded === true };
  }

  /** wallet 이 이 결제에 만든 환불 목록(상태 무관, 만든 순서) */
  async listWalletRefunds(intentId: string): Promise<WalletRefundListItem[]> {
    const { url: walletApiUrl, key: walletApiKey } = this.getWalletConfig();

    const response = await firstValueFrom(
      this.httpService.get<WalletRefundListItem[]>(`${walletApiUrl}/v1/payment-intents/${intentId}/refunds`, {
        headers: { Authorization: `Bearer ${walletApiKey}` },
      }),
    );

    return response.data ?? [];
  }

  /**
   * wallet 응답을 하나의 결과로 접는다. 복합결제(포인트+PG)는 refund 가 여러 건으로 쪼개지므로
   * 하나라도 실패면 FAILED, 실패 없이 대기 건이 있으면 PENDING(수동 완료 대기)로 본다.
   */
  private interpretRefundResponse(body: WalletRefundResponse | undefined, requestedAmount: number): RefundOutcome {
    const refunds = body?.refunds ?? [];
    if (refunds.length === 0) {
      return { status: 'FAILED', refundedAmount: 0, errorCode: 'REFUND_NOT_CREATED' };
    }

    const failed = refunds.filter((r) => r.status === 'FAILED');
    const pending = refunds.filter((r) => r.status === 'PENDING');
    const succeededAmount = refunds.filter((r) => r.status === 'SUCCEEDED').reduce((sum, r) => sum + r.amount, 0);

    if (failed.length > 0) {
      return {
        status: 'FAILED',
        refundedAmount: succeededAmount,
        errorCode: failed[0].reasonCode ?? 'REFUND_FAILED',
        errorMessage: failed[0].reasonMessage ?? undefined,
      };
    }
    if (pending.length > 0) {
      return { status: 'PENDING', refundedAmount: succeededAmount, refundIds: refunds.map((r) => r.id) };
    }
    return {
      status: succeededAmount >= requestedAmount ? 'SUCCEEDED' : 'PENDING',
      refundedAmount: succeededAmount,
      refundIds: refunds.map((r) => r.id),
    };
  }

  /**
   * 자동이체 약정 완전 종료. 예정 출금 삭제 + 약정 REVOKE + (공유되지 않으면) 효성 회원삭제.
   *
   * 효성 프로토콜에는 약정해지 API 가 없어 회원삭제가 유일한 종료 수단이다. 이걸 호출하지 않으면
   * 해지한 고객의 자동이체 약정이 은행에 그대로 살아남는다.
   */
  /**
   * @param deleteBillingMethod 등록된 자동이체 계좌까지 지울지. 기본은 남긴다 — 출금은 우리가 요청할
   *   때만 일어나므로 계좌를 남겨도 돈은 나가지 않고, 재가입 시 은행 재심사를 다시 받지 않아도 된다.
   */
  async terminateBillingMandate(contractId: string, deleteBillingMethod = false): Promise<MandateTerminationResult> {
    const { url: walletApiUrl, key: walletApiKey } = this.getWalletConfig();

    const response = await firstValueFrom(
      this.httpService.post<MandateTerminationResult>(
        `${walletApiUrl}/v1/billing-agreements/by-subscriber/terminate-mandate?subscriberType=MEMBERSHIP&subscriberRef=${encodeURIComponent(contractId)}&deleteBillingMethod=${deleteBillingMethod}`,
        {},
        {
          headers: {
            Authorization: `Bearer ${walletApiKey}`,
            // 같은 계약이라도 '계좌 삭제까지' 는 별개의 요청이다 — 키를 나누지 않으면 앞선 응답이 재생된다.
            'Idempotency-Key': `membership:terminate-mandate:MEMBERSHIP:${contractId}:${deleteBillingMethod ? 'with-method' : 'keep-method'}`,
          },
        },
      ),
    );

    return response.data;
  }

  async revokeBillingAgreement(contractId: string): Promise<void> {
    const { url: walletApiUrl, key: walletApiKey } = this.getWalletConfig();

    await firstValueFrom(
      this.httpService.delete(
        `${walletApiUrl}/v1/billing-agreements/by-subscriber?subscriberType=MEMBERSHIP&subscriberRef=${encodeURIComponent(contractId)}`,
        {
          headers: {
            Authorization: `Bearer ${walletApiKey}`,
            'Idempotency-Key': `membership:revoke-agreement:MEMBERSHIP:${contractId}`,
          },
        },
      ),
    );
  }

  async directCharge(params: {
    userId: string;
    billingMethodId: string;
    amount: number;
    currency?: string;
    metadata?: Record<string, unknown>;
    idempotencyKey?: string;
  }): Promise<{ intentId: string; status: string }> {
    const { url: walletApiUrl, key: walletApiKey } = this.getWalletConfig();

    const idempotencyKey =
      params.idempotencyKey ?? `membership:direct-charge:${params.userId}:${params.billingMethodId}:${params.amount}`;

    const response = await firstValueFrom(
      this.httpService.post<{ intentId: string; status: string }>(
        `${walletApiUrl}/v1/direct-billing-charges`,
        {
          userId: params.userId,
          billingMethodId: params.billingMethodId,
          amount: params.amount,
          currency: params.currency ?? 'KRW',
          purpose: 'SUBSCRIPTION',
          metadata: params.metadata ?? {},
          idempotencyKey,
        },
        {
          headers: {
            Authorization: `Bearer ${walletApiKey}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': idempotencyKey,
          },
        },
      ),
    );

    return response.data;
  }

  /**
   * 결제 Intent 생성
   * @param request 결제 의도 요청 데이터
   */
  async createPaymentIntent(request: PaymentIntentRequest): Promise<PaymentIntentResponse> {
    try {
      this.logger.log(`Creating payment intent for contract: ${request.metadata.contractId}`);
      this.logger.debug(`Payment intent request data: ${JSON.stringify(request)}`);

      const response = await firstValueFrom(
        this.httpService.post<PaymentIntentResponse>(`${this.paymentServerUrl}/v2/payments/intents`, request, {
          headers: {
            'Content-Type': 'application/json',
          },
        }),
      );

      this.logger.log(`Payment intent created successfully: ${response.data.id}`);
      return response.data;
    } catch (error) {
      this.logger.error(`Failed to create payment intent: ${error.message}`);
      if (error.response) {
        this.logger.error(`Response status: ${error.response.status}`);
        this.logger.error(`Response data: ${JSON.stringify(error.response.data)}`);

        // Wallet v4 특정 에러 코드 처리
        if (error.response.status === 400) {
          throw new Error(`Invalid payment intent request: ${error.response.data?.message || error.message}`);
        } else if (error.response.status === 404) {
          throw new Error(`Payment endpoint not found - check Wallet server version`);
        } else if (error.response.status >= 500) {
          throw new Error(`Wallet server error: ${error.response.status}`);
        }
      }

      // 네트워크 에러 처리
      if (error.code === 'ECONNREFUSED') {
        throw new Error(`Cannot connect to Wallet server at ${this.paymentServerUrl}`);
      }

      throw new Error(`Payment intent creation failed: ${error.message}`);
    }
  }

  /**
   * 결제 실행 (Wallet v4: PaymentOrchestratorService 사용)
   * @param intentId 결제 Intent ID
   * @param request 결제 실행 요청 데이터
   */
  async processPayment(intentId: string, request: PaymentProcessRequest): Promise<PaymentProcessResponse> {
    try {
      this.logger.log(`Processing payment for intent: ${intentId} with provider: ${request.providerType}`);

      // 디버깅: 실제 전송되는 데이터 확인
      this.logger.debug(`Payment process request data: ${JSON.stringify(request)}`);

      const response = await firstValueFrom(
        this.httpService.post<PaymentProcessResponse>(
          `${this.paymentServerUrl}/v2/payments/intents/${intentId}/process`,
          request,
          {
            headers: {
              'Content-Type': 'application/json',
            },
          },
        ),
      );

      // 디버깅: 실제 응답 데이터 확인
      this.logger.debug(`Payment process response data: ${JSON.stringify(response.data)}`);

      this.logger.log(`Payment processed: ${response.data.transactionId} with success: ${response.data.success}`);
      return response.data;
    } catch (error) {
      this.logger.error(`Failed to process payment: ${error.message}`, error.stack);

      if (error.response) {
        this.logger.error(`Payment process response status: ${error.response.status}`);
        this.logger.error(`Payment process response data: ${JSON.stringify(error.response.data)}`);

        // Wallet v4 결제 실행 특정 에러 처리
        if (error.response.status === 400) {
          throw new Error(`Invalid payment process request: ${error.response.data?.message || error.message}`);
        } else if (error.response.status === 404) {
          throw new Error(`Payment intent not found: ${intentId}`);
        } else if (error.response.status === 409) {
          throw new Error(`Payment already processed: ${intentId}`);
        } else if (error.response.status >= 500) {
          throw new Error(`Wallet server error during payment processing: ${error.response.status}`);
        }
      }

      throw new Error(`Payment processing failed: ${error.message}`);
    }
  }

  /**
   * 사용자의 기본 결제 프로필 조회
   * @param userId 사용자 ID
   */
  async getDefaultPaymentProfile(userId: string): Promise<PaymentProfile> {
    try {
      this.logger.log(`Getting default payment profile for user: ${userId}`);

      const response = await firstValueFrom(
        this.httpService.get<PaymentProfile[]>(`${this.paymentServerUrl}/v2/payments/profiles/hms-card`, {
          params: { customerId: userId, status: 'ACTIVE' }, // Wallet v4: customerId 사용
          headers: {
            'Content-Type': 'application/json',
          },
        }),
      );

      const profiles = response.data;
      if (!profiles || profiles.length === 0) {
        throw new Error(`No active payment profile found for user: ${userId}`);
      }

      const defaultProfile = profiles.find((p) => p.isDefault) || profiles[0];
      this.logger.log(`Found default payment profile: ${defaultProfile.id} for user: ${userId}`);

      return defaultProfile;
    } catch (error) {
      this.logger.error(`Failed to get payment profile for user ${userId}: ${error.message}`, error.stack);
      throw new Error(`Payment profile retrieval failed: ${error.message}`);
    }
  }

  /**
   * 결제 Intent 상태 조회
   * @param intentId 결제 Intent ID
   */
  async getPaymentIntent(intentId: string): Promise<PaymentIntentResponse> {
    try {
      const response = await firstValueFrom(
        this.httpService.get<PaymentIntentResponse>(`${this.paymentServerUrl}/v2/payments/intents/${intentId}`),
      );

      return response.data;
    } catch (error) {
      this.logger.error(`Failed to get payment intent ${intentId}: ${error.message}`, error.stack);
      throw new Error(`Payment intent retrieval failed: ${error.message}`);
    }
  }

  /**
   * 결제 Attempt 상태 조회
   * @param attemptId 결제 Attempt ID
   */
  async getPaymentAttempt(attemptId: string): Promise<PaymentProcessResponse> {
    try {
      const response = await firstValueFrom(
        this.httpService.get<PaymentProcessResponse>(`${this.paymentServerUrl}/v2/payments/attempts/${attemptId}`),
      );

      return response.data;
    } catch (error) {
      this.logger.error(`Failed to get payment attempt ${attemptId}: ${error.message}`, error.stack);
      throw new Error(`Payment attempt retrieval failed: ${error.message}`);
    }
  }
}
