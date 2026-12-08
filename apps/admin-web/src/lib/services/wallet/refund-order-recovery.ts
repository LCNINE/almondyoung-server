import { salesOrders } from '@/lib/api/domains/orders';
import { walletApi } from '@/lib/api/domains/wallet';
import type { PaymentIntentDetail } from '@/lib/types/dto/wallet';

export function isFullyRefundedMedusaOrder(
  intent: PaymentIntentDetail
): boolean {
  return (
    typeof intent.metadata?.medusaSessionId === 'string' &&
    intent.payableAmount > 0 &&
    typeof intent.refundedAmount === 'number' &&
    intent.refundedAmount >= intent.payableAmount
  );
}

/** Re-read Wallet before cancelling; a timeout from refund must never trigger another refund. */
export async function recoverRefundedMedusaOrder(intentId: string) {
  const intent = await walletApi.getPaymentIntentDetail(intentId);
  if (!isFullyRefundedMedusaOrder(intent))
    return { status: 'not_fully_refunded', skipped: undefined } as const;

  return salesOrders.cancelSalesOrderByIntent(intentId);
}
