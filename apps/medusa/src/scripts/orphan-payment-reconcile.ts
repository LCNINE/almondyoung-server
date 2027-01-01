import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils';
import { capturePaymentWorkflow } from '@medusajs/core-flows';
import type { ExecArgs } from '@medusajs/framework/types';
import { handleCaptureProjection } from '../api/hooks/payment-events/route';
import { judgeWalletRefund, type WalletRefundRow } from '../modules/almond-payment/refund-data';
import { fetchWalletRefunds } from '../modules/almond-payment/wallet-refund-list';

/**
 * 고아결제(돈은 빠졌는데 주문이 없는 결제) 백스톱 리컨실.
 *
 * 정상 흐름에서는 지연 승인(deferred approval)이 고아를 원천 차단한다 — PG 승인이
 * completeCartWorkflow 의 마지막 단계에서 일어나므로 재고예약 실패는 승인 전에 롤백된다.
 * 이 잡은 그 앞뒤로 남는 잔여 케이스를 잡는 그물이다:
 *
 *   1) 주문 없음 + wallet CAPTURED  → 먼저 주문 복구를 시도하고, 그래도 안 되면 자동 환불
 *   2) 주문 없음 + wallet AUTHORIZED → intent 취소 (토스는 취소가 곧 승인취소 = 돈 반환)
 *   3) 주문 있음 + wallet CAPTURED/AUTHORIZED 인데 Medusa payment 미캡처 → 캡처 투영/실행
 *   4) 3 인데 그 결제의 payment 행을 찾을 수 없음 → 고치지 않고 `unresolved` 로 세고 error 로그를 남긴다(#881)
 *
 * core-flows 의 compensatePaymentIfNeededStep 은 Medusa payment.captured_at 만 보므로
 * (1)(2)를 잡지 못한다 — 주문 생성 실패 시엔 Medusa payment 행 자체가 없기 때문이다.
 *
 * 환경변수:
 *   ORPHAN_RECONCILE_MIN_AGE_MINUTES  기본 30 — 이보다 최근 결제는 진행 중으로 보고 건드리지 않는다
 *   ORPHAN_RECONCILE_LOOKBACK_HOURS   기본 120 — 무통장은 결제 생성 뒤 최대 24시간 안에 계좌를 받고
 *                                     그 뒤 72시간까지 입금하므로 96시간보다 길어야 한다
 *   ORPHAN_RECONCILE_AUTO_REFUND      'false' 로 두면 탐지·로깅만 하고 환불/취소는 하지 않는다
 */

interface WalletIntent {
  id: string;
  status: string;
  payableAmount: number;
}

interface ReconcileSummary {
  scanned: number;
  recovered: number;
  refunded: number;
  /** wallet 이 접수했지만 사람이 송금해야 끝나는 환불(계좌를 모르는 가상계좌). 돈은 아직 안 나갔다. */
  manualRefund: number;
  canceled: number;
  captured: number;
  /** 입금됐는데 주문의 payment 행이 그 결제를 가리키지 않아 사람이 봐야 하는 주문. */
  unresolved: number;
  failed: number;
  dryRunFindings: string[];
}

function minAgeMs(): number {
  const raw = Number(process.env.ORPHAN_RECONCILE_MIN_AGE_MINUTES);
  return (Number.isFinite(raw) && raw > 0 ? raw : 30) * 60_000;
}

function lookbackMs(): number {
  const raw = Number(process.env.ORPHAN_RECONCILE_LOOKBACK_HOURS);
  return (Number.isFinite(raw) && raw > 0 ? raw : 120) * 60 * 60_000;
}

const SCAN_PAGE_SIZE = 500;

function autoRefundEnabled(): boolean {
  return process.env.ORPHAN_RECONCILE_AUTO_REFUND !== 'false';
}

async function walletFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const baseUrl = process.env.WALLET_BASE_URL || 'http://localhost:3100';
  const apiKey = process.env.WALLET_API_KEY || 'dev-secret';
  const method = (options.method ?? 'GET').toUpperCase();

  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      ...(method !== 'GET' ? { 'Idempotency-Key': crypto.randomUUID() } : {}),
    },
    ...(method !== 'GET' && options.body == null ? { body: JSON.stringify({}) } : {}),
  });

  if (!res.ok) {
    const body: any = await res.json().catch(() => ({}));
    throw new Error(body?.error ? `${body.error}: ${body?.message ?? ''}` : `Wallet API ${res.status}: ${path}`);
  }
  return res.json() as Promise<T>;
}

/** cart_id → order_id (링크가 없으면 미포함) */
async function loadOrderLinks(scope: any, cartIds: string[]): Promise<Map<string, string>> {
  if (!cartIds.length) return new Map();
  const query = scope.resolve(ContainerRegistrationKeys.QUERY);
  const { data: links } = await query.graph({
    entity: 'order_cart',
    fields: ['cart_id', 'order_id'],
    filters: { cart_id: cartIds },
  });
  return new Map(
    (links as Array<{ cart_id: string; order_id: string }>).map((l) => [l.cart_id, l.order_id]),
  );
}

export default async function orphanPaymentReconcile({ container }: ExecArgs): Promise<ReconcileSummary> {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER);
  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  const paymentModule = container.resolve(Modules.PAYMENT);

  const now = Date.now();
  const since = new Date(now - lookbackMs());
  const cutoff = now - minAgeMs();

  const summary: ReconcileSummary = {
    scanned: 0,
    recovered: 0,
    refunded: 0,
    manualRefund: 0,
    canceled: 0,
    captured: 0,
    unresolved: 0,
    failed: 0,
    dryRunFindings: [],
  };

  const collections = await loadCollections(query, since);

  const cartIds = collections.map((c) => c?.cart?.id).filter((id): id is string => Boolean(id));
  const orderByCart = await loadOrderLinks(container, cartIds);

  for (const collection of collections) {
    const cartId: string | undefined = collection?.cart?.id;
    const session = latestWalletSession(collection?.payment_sessions ?? []);
    const intentId: string | undefined = session?.data?.intentId;
    if (!cartId || !intentId) continue;

    // 0원 주문엔 payment 행도 캡처할 돈도 없고, 이미 캡처·취소된 주문의 결제는 맞출 것이 없다.
    // 주문이 없으면 건너뛰지 않는다 — 주문 생성이 롤백되면 돈은 나간 채 payment 행만 취소로 남는다.
    const payments: any[] = collection?.payments ?? [];
    if (Number(collection?.amount) === 0) continue;
    const settled = payments.length > 0 && payments.every((p) => p.captured_at || p.canceled_at);
    if (settled && orderByCart.has(cartId)) continue;

    const createdAt = new Date(session?.created_at ?? collection?.created_at ?? 0).getTime();
    if (createdAt > cutoff) continue; // 진행 중일 수 있음 — 건드리지 않는다

    summary.scanned++;

    try {
      const intent = await walletFetch<WalletIntent>(`/v1/payment-intents/${intentId}`);
      const orderId = orderByCart.get(cartId);

      if (orderId) {
        await reconcileCapturedOrder(container, paymentModule, intentId, session.id, orderId, intent, logger, summary);
        continue;
      }

      // 주문 없음 — 돈이 움직인 상태인지에 따라 복구/환불/취소.
      if (intent.status === 'CAPTURED' || intent.status === 'PARTIALLY_CAPTURED') {
        // wallet 은 환불이 끝나도 intent 를 CAPTURED 로 둔다. 이미 환불한 결제를 아래에서 주문으로
        // 되살리면 돈 없이 출고되므로, 나갔거나 나가는 중인 환불이 있으면 끝난 건으로 본다.
        const refunds = await fetchWalletRefunds(intentId);
        if (refunds.some((refund) => refund.status !== 'FAILED')) continue;

        // 먼저 주문 복구를 시도한다(재고가 회복됐다면 주문이 살아난다).
        try {
          await handleCaptureProjection(container, intentId, `orphan-reconcile:${intentId}`, logger);
          const refreshed = await loadOrderLinks(container, [cartId]);
          if (refreshed.get(cartId)) {
            summary.recovered++;
            logger.info(`[orphan-reconcile] recovered order for intentId=${intentId} cart=${cartId}`);
            continue;
          }
        } catch (recoveryErr) {
          const msg = recoveryErr instanceof Error ? recoveryErr.message : String(recoveryErr);
          logger.warn(`[orphan-reconcile] recovery failed for intentId=${intentId}: ${msg}`);
        }

        if (!autoRefundEnabled()) {
          summary.dryRunFindings.push(`ORPHAN_CAPTURED intentId=${intentId} cart=${cartId} amount=${intent.payableAmount}`);
          logger.warn(`[orphan-reconcile] ORPHAN (report-only) intentId=${intentId} cart=${cartId}`);
          continue;
        }

        const refund = await walletFetch<{ refunds?: Array<WalletRefundRow & { execution?: string }> }>(
          `/v1/payment-intents/${intentId}/refund`,
          {
            method: 'POST',
            body: JSON.stringify({ amount: intent.payableAmount, reasonCode: 'ORPHAN_PAYMENT_RECONCILE', kind: 'PAYMENT_ERROR' }),
          },
        );
        // wallet 은 PG 가 거절한 환불도 200 + FAILED 행으로 준다.
        const rows = refund?.refunds ?? [];
        const verdict = judgeWalletRefund(rows, intent.payableAmount);
        if (!verdict.ok) throw new Error(`refund not accepted: ${verdict.reason}`);

        if (rows.some((row) => row.status === 'PENDING' && row.execution === 'MANUAL')) {
          summary.manualRefund++;
          logger.error(
            `[orphan-reconcile] orphan payment needs a manual bank refund intentId=${intentId} cart=${cartId} amount=${intent.payableAmount}`,
          );
          continue;
        }
        summary.refunded++;
        logger.error(
          `[orphan-reconcile] refunded orphan payment intentId=${intentId} cart=${cartId} amount=${intent.payableAmount}`,
        );
        continue;
      }

      if (intent.status === 'AUTHORIZED') {
        // 승인만 되고 주문이 안 만들어진 상태. 토스는 승인이 곧 출금이므로 취소로 되돌린다.
        if (!autoRefundEnabled()) {
          summary.dryRunFindings.push(`ORPHAN_AUTHORIZED intentId=${intentId} cart=${cartId}`);
          continue;
        }
        await walletFetch(`/v1/payment-intents/${intentId}/cancel`, { method: 'POST' });
        summary.canceled++;
        logger.error(`[orphan-reconcile] canceled stranded authorization intentId=${intentId} cart=${cartId}`);
      }
    } catch (err) {
      summary.failed++;
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(`[orphan-reconcile] failed for intentId=${intentId} cart=${cartId}: ${msg}`);
    }
  }

  logger.info(
    `[orphan-reconcile] done scanned=${summary.scanned} recovered=${summary.recovered} refunded=${summary.refunded} manualRefund=${summary.manualRefund} canceled=${summary.canceled} captured=${summary.captured} unresolved=${summary.unresolved} failed=${summary.failed}`,
  );
  return summary;
}

async function loadCollections(query: any, since: Date): Promise<any[]> {
  const all: any[] = [];
  for (let skip = 0; ; skip += SCAN_PAGE_SIZE) {
    const { data } = await query.graph({
      entity: 'payment_collection',
      fields: [
        'id',
        'amount',
        'created_at',
        'cart.id',
        'payment_sessions.id',
        'payment_sessions.data',
        'payment_sessions.created_at',
        'payments.id',
        'payments.captured_at',
        'payments.canceled_at',
      ],
      filters: { created_at: { $gte: since.toISOString() } },
      pagination: { take: SCAN_PAGE_SIZE, skip, order: { created_at: 'ASC' } },
    });
    all.push(...data);
    if (data.length < SCAN_PAGE_SIZE) return all;
  }
}

/** 결제가 다시 시작됐다면 고객이 마지막으로 본 결제가 가장 늦게 만든 세션이다. */
function latestWalletSession(sessions: any[]): any {
  return sessions
    .filter((session) => session?.data?.intentId)
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())[0];
}

/**
 * 주문은 있는데 Medusa 결제가 미캡처인 경우를 맞춘다.
 * - wallet CAPTURED  → 캡처 투영(handleCaptureProjection: DB-only, PG 재호출 없음)
 * - wallet AUTHORIZED → 실제 캡처 실행(capturePaymentWorkflow → wallet /capture)
 */
async function reconcileCapturedOrder(
  scope: any,
  paymentModule: any,
  intentId: string,
  sessionId: string,
  orderId: string,
  intent: WalletIntent,
  logger: any,
  summary: ReconcileSummary,
): Promise<void> {
  const payments = await paymentModule.listPayments({ payment_session_id: sessionId }, {});
  const payment = payments[0];
  if (!payment) {
    if (['CAPTURED', 'PARTIALLY_CAPTURED', 'AUTHORIZED'].includes(intent.status)) {
      summary.unresolved++;
      logger.error(
        `[orphan-reconcile] PAID BUT UNLINKED order=${orderId} intentId=${intentId} status=${intent.status} amount=${intent.payableAmount} — the order's payment does not point at this intent, fix by hand`,
      );
    }
    return;
  }
  if (payment.captured_at || payment.canceled_at) return;

  if (intent.status === 'CAPTURED') {
    await handleCaptureProjection(scope, intentId, `orphan-reconcile:${intentId}`, logger);
    summary.captured++;
    logger.info(`[orphan-reconcile] projected missing capture for intentId=${intentId} payment=${payment.id}`);
    return;
  }

  if (intent.status === 'AUTHORIZED') {
    await capturePaymentWorkflow(scope).run({ input: { payment_id: payment.id } });
    summary.captured++;
    logger.info(`[orphan-reconcile] captured authorized payment intentId=${intentId} payment=${payment.id}`);
  }
}
