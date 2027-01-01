import type { OrderRejectionReason } from './order-rejection';

/** wallet 이 토스 가상계좌까지 닫고 답한다. 웹훅을 부르는 쪽(channel-adapter)의 제한 10초보다 짧게 끊는다. */
const CANCEL_TIMEOUT_MS = 8_000;

/**
 * 주문을 만들 수 없게 된 결제를 이유와 함께 취소한다. wallet 이 계좌를 닫고, 이유를 결제 화면과 메일로 알린다.
 * 이미 입금됐거나 끝난 결제면 취소하지 않고 `NOT_CANCELABLE` 을 돌려준다. 그 밖의 실패는 던진다.
 */
export async function cancelRejectedIntent(
  intentId: string,
  reason: OrderRejectionReason,
): Promise<'CANCELED' | 'NOT_CANCELABLE'> {
  const base = process.env.WALLET_BASE_URL || 'http://localhost:3100';
  const key = process.env.WALLET_API_KEY || 'dev-secret';
  const res = await fetch(`${base}/v1/payment-intents/${encodeURIComponent(intentId)}/cancel`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
      'Idempotency-Key': crypto.randomUUID(),
    },
    body: JSON.stringify({ orderRejection: reason }),
    signal: AbortSignal.timeout(CANCEL_TIMEOUT_MS),
  });
  if (res.ok) return 'CANCELED';

  const body = (await res.json().catch(() => null)) as { error?: unknown; message?: unknown } | null;
  if (body?.error === 'INTENT_NOT_CANCELABLE') return 'NOT_CANCELABLE';
  throw new Error(`wallet 결제 취소 실패(intentId=${intentId}, HTTP ${res.status}): ${String(body?.error ?? body?.message ?? '')}`);
}
