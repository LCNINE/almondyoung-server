import type { RefundWait } from '@/lib/api/domains/orders/refund-wait.shape';
import type { PaymentIntentDetail } from '@/lib/types/dto/wallet';

/** 이번 금액까지 더하면 결제액을 모두 돌려주는가. 처리 중인 환불도 나갈 돈으로 센다 */
export function isFullRefund(
  intent: Pick<PaymentIntentDetail, 'payableAmount' | 'refunds'>,
  amount: number
): boolean {
  const earlier = intent.refunds
    .filter((r) => r.status === 'SUCCEEDED' || r.status === 'PENDING')
    .reduce((sum, r) => sum + r.amount, 0);
  return intent.payableAmount > 0 && earlier + amount >= intent.payableAmount;
}

/** 출고를 멈춘 뒤 이 안에 환불을 보내지 못하면 처음부터 다시 누르게 한다. 서버는 10분 뒤 보류를 푼다 */
export const REFUND_SEND_LIMIT_MS = 60_000;

export const csCancelHref = (salesOrderId: string | null | undefined): string =>
  salesOrderId
    ? `/cs/management?orderId=${encodeURIComponent(salesOrderId)}`
    : '/cs/management';

export interface RefundWaitText {
  title: string;
  body: string;
  /** 보류를 풀 수 있는 상태인가 */
  canRelease: boolean;
}

/** 끝난 기다림은 보여 줄 것이 없다. 이미 나간 주문만 남긴다 — 사람이 반품을 받아야 한다 */
export function refundWaitText(wait: RefundWait): RefundWaitText | null {
  if (wait.outcome === 'shipped') {
    return {
      title: '이미 출고된 주문이라 취소하지 못했어요',
      body: '돌려받을 상품이 있으면 CS에서 반품으로 접수해 주세요.',
      canRelease: false,
    };
  }
  if (wait.outcome !== null) return null;

  const stopped = wait.held ? '출고는 멈춰 두었어요.' : '';
  switch (wait.refundState) {
    case 'completed':
      return {
        title: '환불은 끝났는데 주문을 취소하지 못했어요',
        body: `${wait.lastError ?? ''} ${stopped} 자동으로 다시 시도하고 있어요. 계속 남아 있으면 CS에서 주문을 취소해 주세요.`.trim(),
        canRelease: false,
      };
    case 'failed':
      return {
        title: '환불이 끝나지 않았어요',
        body: `${stopped} 환불을 다시 하거나, 환불하지 않기로 했으면 보류를 풀어 주세요.`.trim(),
        canRelease: true,
      };
    case 'not_sent':
      return {
        title: '아직 보낸 환불이 없어요',
        body: `${stopped} 환불을 다시 해 주세요. 그대로 두면 10분쯤 뒤 보류가 저절로 풀려요.`.trim(),
        canRelease: true,
      };
    default:
      return {
        title: '전액 환불이 끝나기를 기다리고 있어요',
        body: `${stopped} 환불이 끝나면 주문을 자동으로 취소해요.`.trim(),
        canRelease: false,
      };
  }
}

/** 보류만으로 멈추지 못한 상자. 사람이 직접 빼거나 멈춰야 한다 */
export function refundWaitUnstopped(wait: RefundWait): string[] {
  if (wait.outcome !== null) return [];
  const lines: string[] = [];
  if (wait.runningBatches.length > 0) {
    lines.push('이미 출고 작업 중인 상자가 있어요. 배치에서 빼야 나가지 않아요.');
  }
  if (wait.shipsElsewhere) {
    lines.push('셀메이트나 공급처에서 보내는 상자가 있어요. 그쪽에서도 멈춰 주세요.');
  }
  return lines;
}
