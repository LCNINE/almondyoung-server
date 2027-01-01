import { Injectable, Logger } from '@nestjs/common';

/**
 * 환불 종류. 정본: apps/wallet/src/schema.ts `refundKindEnum` — 앱 간 import 를 피해 여기 복제한다.
 * 값을 바꾸면 정본과 같이 고칠 것 — `apps/wallet/src/refunds/refund-kind-copies.spec.ts` 가 지킨다.
 */
export type WalletRefundKind = 'ITEM_CANCEL' | 'RETURN' | 'PRICE_ADJUSTMENT' | 'SUBSCRIPTION_FEE' | 'PAYMENT_ERROR';

export type WalletRefundStatus = 'SUCCEEDED' | 'PENDING' | 'FAILED';

export interface WalletRefundResult {
  status: WalletRefundStatus;
  refundId: string;
  intentId: string;
  amount: number;
  currency: string;
  reasonCode: string | null;
  reasonMessage: string | null;
  manualConfirmable: boolean;
}

export interface WalletRefundByIntentResponse {
  intentId: string;
  refunds: WalletRefundResult[];
}

export type WalletRefundOutcome =
  | { kind: 'success'; refunds: WalletRefundResult[] }
  | { kind: 'partial_pending'; refunds: WalletRefundResult[] }
  | { kind: 'failed'; errorCode: string; errorMessage: string; determinate: boolean }
  | { kind: 'in_flight'; errorCode: string; errorMessage: string }
  | { kind: 'balance_mismatch'; errorCode: string; errorMessage: string }
  | { kind: 'no_intent_id' }
  | { kind: 'wallet_unavailable'; errorMessage: string };

export type FulfillmentRefundState = 'not_fully_refunded' | 'pending_refund' | 'fully_refunded' | 'unknown';

/** `GET /v1/payment-intents/:id/refunds`(PR 1) 의 원소 중 core 가 읽는 칸 */
export interface WalletRefundListItem {
  id: string;
  status: WalletRefundStatus;
  execution: 'AUTO' | 'MANUAL';
  amount: number;
  createdAt?: string;
}

/** 전액 환불을 기다리는 쪽이 보는 상태. `not_sent` 는 기다리기 시작한 뒤로 Wallet 에 새 환불이 없다는 뜻이다 */
export type RefundWaitState = 'completed' | 'pending' | 'failed' | 'not_sent' | 'unknown';

/** 두 서버의 시계 차이. 이만큼은 «뒤에 생긴 환불»로 본다 */
const CLOCK_SKEW_MS = 60_000;

/** 고객 주문 목록이 wallet 을 기다리며 멈추지 않게 — 넘으면 «모름»(수동 송금은 «아직»으로 보인다) */
const LIST_TIMEOUT_MS = 2_000;
const REFUND_STATUSES: ReadonlySet<string> = new Set(['SUCCEEDED', 'PENDING', 'FAILED']);

function isRefundStatus(v: string): v is WalletRefundStatus {
  return REFUND_STATUSES.has(v);
}

function toListItem(value: unknown): WalletRefundListItem | null {
  if (typeof value !== 'object' || value === null) return null;
  const r: Record<string, unknown> = Object.fromEntries(Object.entries(value));
  if (
    typeof r.id !== 'string' ||
    typeof r.status !== 'string' ||
    !isRefundStatus(r.status) ||
    (r.execution !== 'AUTO' && r.execution !== 'MANUAL') ||
    typeof r.amount !== 'number'
  ) {
    return null;
  }
  return {
    id: r.id,
    status: r.status,
    execution: r.execution,
    amount: r.amount,
    ...(typeof r.createdAt === 'string' ? { createdAt: r.createdAt } : {}),
  };
}

/**
 * Core → Wallet 환불 HTTP 클라이언트.
 *
 * WALLET_BASE_URL, WALLET_API_KEY 환경 변수로 Wallet 서비스를 지정한다.
 * 두 변수가 없으면 환불 시도 자체를 건너뛰고 `wallet_unavailable` outcome을 반환한다.
 */
@Injectable()
export class WalletRefundClient {
  private readonly logger = new Logger(WalletRefundClient.name);
  private readonly baseUrl: string | undefined;
  private readonly apiKey: string | undefined;

  constructor() {
    this.baseUrl = process.env.WALLET_BASE_URL;
    this.apiKey = process.env.WALLET_API_KEY;
  }

  /** 결제의 환불 목록. 실패·시간 초과·설정 없음은 null — 부르는 쪽이 «모름»으로 읽는다 */
  async listRefundsByIntent(intentId: string): Promise<WalletRefundListItem[] | null> {
    if (!this.baseUrl || !this.apiKey) return null;
    try {
      const response = await fetch(`${this.baseUrl}/v1/payment-intents/${encodeURIComponent(intentId)}/refunds`, {
        headers: { Authorization: `Bearer ${this.apiKey}` },
        signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
      });
      if (!response.ok) {
        this.logger.warn(`[WalletRefundClient] list refunds ${intentId} → ${response.status}`);
        return null;
      }
      const body: unknown = await response.json();
      if (!Array.isArray(body)) {
        this.logger.warn(`[WalletRefundClient] list refunds ${intentId} returned an invalid body`);
        return null;
      }
      // 읽지 못한 원소가 하나라도 있으면 «모름» — 조용히 버리면 PENDING 수동 송금이 사라져 «완료»로 읽힌다
      const items = body.map(toListItem);
      if (!items.every((i): i is WalletRefundListItem => i !== null)) {
        this.logger.warn(`[WalletRefundClient] list refunds ${intentId} contains an invalid item`);
        return null;
      }
      return items;
    } catch (err) {
      this.logger.warn(
        `[WalletRefundClient] list refunds ${intentId} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /** FO 생성 직전 Wallet 정본 확인. 읽기 실패·모호한 응답은 출고 허용으로 해석하지 않는다. */
  async fulfillmentRefundState(intentId: string): Promise<FulfillmentRefundState> {
    const refunds = await this.listRefundsByIntent(intentId);
    if (!refunds) return 'unknown';
    if (refunds.length === 0) return 'not_fully_refunded';
    if (refunds.some((refund) => !Number.isSafeInteger(refund.amount) || refund.amount <= 0)) return 'unknown';
    if (refunds.some((refund) => refund.status === 'PENDING')) return 'pending_refund';
    if (refunds.every((refund) => refund.status === 'FAILED')) return 'not_fully_refunded';

    if (!this.baseUrl || !this.apiKey) return 'unknown';
    try {
      const response = await fetch(`${this.baseUrl}/v1/payment-intents/${encodeURIComponent(intentId)}`, {
        headers: { Authorization: `Bearer ${this.apiKey}` },
        signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
      });
      if (!response.ok) {
        this.logger.warn(`[WalletRefundClient] fulfillment intent read ${intentId} → ${response.status}`);
        return 'unknown';
      }

      const body: unknown = await response.json();
      if (typeof body !== 'object' || body === null) {
        this.logger.warn(`[WalletRefundClient] fulfillment intent read ${intentId} returned an invalid body`);
        return 'unknown';
      }
      const payableAmount: unknown = Reflect.get(body, 'payableAmount');
      if (typeof payableAmount !== 'number' || !Number.isSafeInteger(payableAmount) || payableAmount <= 0) {
        this.logger.warn(`[WalletRefundClient] fulfillment intent read ${intentId} has no valid payableAmount`);
        return 'unknown';
      }

      const succeededAmount = refunds
        .filter((refund) => refund.status === 'SUCCEEDED')
        .reduce((total, refund) => total + refund.amount, 0);
      if (!Number.isSafeInteger(succeededAmount)) return 'unknown';
      return succeededAmount >= payableAmount ? 'fully_refunded' : 'not_fully_refunded';
    } catch (error) {
      this.logger.warn(
        `[WalletRefundClient] fulfillment refund read failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return 'unknown';
    }
  }

  /** `since` 뒤에 보낸 전액 환불이 어디까지 갔는가. 만든 시각을 모르는 환불은 뒤에 생긴 것으로 본다 */
  async refundWaitState(intentId: string, since: Date): Promise<RefundWaitState> {
    const state = await this.fulfillmentRefundState(intentId);
    if (state === 'fully_refunded') return 'completed';
    if (state === 'pending_refund') return 'pending';
    if (state === 'unknown') return 'unknown';

    const refunds = await this.listRefundsByIntent(intentId);
    if (!refunds) return 'unknown';
    if (refunds.some((refund) => refund.status === 'PENDING')) return 'pending';
    const from = since.getTime() - CLOCK_SKEW_MS;
    const sent = refunds.some((refund) => !refund.createdAt || !(Date.parse(refund.createdAt) < from));
    return sent ? 'failed' : 'not_sent';
  }

  async refundByIntent(
    intentId: string,
    amount: number,
    options: { kind?: WalletRefundKind; reasonCode?: string; reasonMessage?: string; correlationId: string },
  ): Promise<WalletRefundOutcome> {
    if (!this.baseUrl || !this.apiKey) {
      this.logger.warn(
        `[WalletRefundClient] WALLET_BASE_URL or WALLET_API_KEY not configured. ` +
          `Skipping refund for intent ${intentId}. correlationId=${options.correlationId}`,
      );
      return { kind: 'wallet_unavailable', errorMessage: 'WALLET_BASE_URL or WALLET_API_KEY not set' };
    }

    const url = `${this.baseUrl}/v1/payment-intents/${intentId}/refund`;
    this.logger.log(
      `[WalletRefundClient] Requesting refund: intentId=${intentId} amount=${amount} correlationId=${options.correlationId}`,
    );

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
          'Idempotency-Key': options.correlationId,
          'X-Correlation-Id': options.correlationId,
        },
        body: JSON.stringify({
          amount,
          kind: options.kind,
          reasonCode: options.reasonCode,
          reasonMessage: options.reasonMessage,
        }),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `[WalletRefundClient] Network error for intent ${intentId}: ${message}. correlationId=${options.correlationId}`,
      );
      return { kind: 'wallet_unavailable', errorMessage: message };
    }

    if (!response.ok) {
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      // Wallet BadRequestException 구조: { error, message } 또는 { message: { error, ... } }
      // Nest 버전/미들웨어에 따라 errorCode가 다른 필드에 들어올 수 있어 방어적으로 파싱한다.
      const b = body as Record<string, unknown> | null;
      const nestedMessage = typeof b?.message === 'object' ? (b.message as Record<string, unknown>) : null;
      const rawErrorCode =
        (b?.error as string | undefined) ??
        (b?.errorCode as string | undefined) ??
        (nestedMessage?.error as string | undefined) ??
        (nestedMessage?.errorCode as string | undefined) ??
        `HTTP_${response.status}`;
      const rawErrorMessage =
        (typeof b?.message === 'string' ? b.message : undefined) ??
        (typeof nestedMessage?.message === 'string' ? nestedMessage.message : undefined) ??
        response.statusText;
      const errorCode = rawErrorCode;
      const errorMessage = rawErrorMessage;

      // 남은 금액 부족은 이번 환불의 성공 증거가 아니다. 이전 부분환불·분쟁·금액 오류도 가능하다.
      // 메시지에만 코드가 담긴 응답은 표준 코드로 정규화해 CS 대사 화면까지 전달한다.
      const balanceMismatchCode = ['REFUND_AMOUNT_EXCEEDS_AVAILABLE', 'REFUND_AMOUNT_EXCEEDS_TOTAL'].find(
        (code) => errorCode === code || (typeof errorMessage === 'string' && errorMessage.includes(code)),
      );
      if (response.status === 400 && balanceMismatchCode) {
        this.logger.warn(
          `[WalletRefundClient] Refund balance mismatch for intent ${intentId}: ${balanceMismatchCode} — ${errorMessage}. correlationId=${options.correlationId}`,
        );
        return { kind: 'balance_mismatch', errorCode: balanceMismatchCode, errorMessage };
      }

      // 409 처리중 = 불확정 (규율 3). 같은 key 재시도 버킷이며 N 증가 금지.
      if (response.status === 409 && errorCode === 'IDEMPOTENCY_KEY_IN_FLIGHT') {
        this.logger.warn(
          `[WalletRefundClient] In-flight for intent ${intentId}: correlationId=${options.correlationId}`,
        );
        return { kind: 'in_flight', errorCode, errorMessage };
      }

      this.logger.error(
        `[WalletRefundClient] Wallet returned ${response.status} for intent ${intentId}: ${errorCode} ${errorMessage}`,
      );
      // 4xx = Wallet 이 확정적으로 미환불(determinate). 5xx = 불확정(환불 여부 불명).
      return { kind: 'failed', errorCode, errorMessage, determinate: response.status < 500 };
    }

    let data: WalletRefundByIntentResponse;
    try {
      // Wallet API returns `id` per refund record; normalize to `refundId` for Core types.
      const raw = (await response.json()) as { intentId: string; refunds?: Array<Record<string, unknown>> };
      data = {
        intentId: raw.intentId,
        refunds: (raw.refunds ?? []).map((r) => ({
          refundId: (r.id ?? r.refundId ?? '') as string,
          intentId: (r.intentId ?? intentId) as string,
          status: r.status as WalletRefundStatus,
          amount: Number(r.amount ?? 0),
          currency: (r.currency ?? 'KRW') as string,
          reasonCode: (r.reasonCode ?? null) as string | null,
          reasonMessage: (r.reasonMessage ?? null) as string | null,
          manualConfirmable: Boolean(r.manualConfirmable ?? false),
        })),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`[WalletRefundClient] Failed to parse Wallet response for intent ${intentId}: ${message}`);
      return { kind: 'wallet_unavailable', errorMessage: `Invalid JSON from Wallet: ${message}` };
    }

    const refunds = data.refunds ?? [];
    const hasFailed = refunds.some((r) => r.status === 'FAILED');
    const hasPending = refunds.some((r) => r.status === 'PENDING');

    if (hasFailed) {
      const failed = refunds.find((r) => r.status === 'FAILED');
      return {
        kind: 'failed',
        errorCode: failed?.reasonCode ?? 'REFUND_FAILED',
        errorMessage: failed?.reasonMessage ?? 'Wallet refund failed',
        determinate: true,
      };
    }
    if (hasPending) {
      return { kind: 'partial_pending', refunds };
    }
    return { kind: 'success', refunds };
  }
}
