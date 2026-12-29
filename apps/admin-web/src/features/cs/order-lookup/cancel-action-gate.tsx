'use client';

import { Button } from '@/components/ui/button';
import { usePermissions } from '@/hooks/use-permission';
import { CancelPreview } from './cancel-preview';

type Line = { id?: string; productName?: string; quantity: number };

export function CancelActionGate({
  orderId,
  lines,
  targetLineId,
  closed = false,
  walletIntentId,
}: {
  orderId: string;
  lines: Line[];
  targetLineId?: string;
  closed?: boolean;
  walletIntentId?: string | null;
}) {
  const { status, permissions } = usePermissions();
  const missing = [
    !permissions.has('order.order.edit') && '주문 편집',
    !permissions.has('order.order.cancel') && '주문 취소',
  ].filter((label): label is string => Boolean(label));

  if (status === 'ready' && missing.length === 0) {
    return (
      <CancelPreview
        orderId={orderId}
        lines={lines}
        targetLineId={targetLineId}
        closed={closed}
        paymentHref={
          walletIntentId && permissions.has('payment.payment.read')
            ? `/payments/${encodeURIComponent(walletIntentId)}`
            : undefined
        }
      />
    );
  }

  return (
    <section
      id="cs-cancel-line"
      tabIndex={-1}
      className="rounded-md border border-gray-200 bg-white p-4"
      aria-label="상품 취소 작업"
    >
      <h3 className="text-sm font-semibold text-gray-900">상품 취소</h3>
      <Button type="button" disabled className="mt-3">
        상품 취소 적용
      </Button>
      <p className="mt-2 text-sm text-gray-600">
        {status === 'ready'
          ? `필요한 권한: ${missing.join(', ')}. 권한 있는 주문 담당자에게 이 주문의 상품 취소를 넘기세요.`
          : status === 'loading'
            ? '권한을 확인 중입니다. 확인 뒤 상품 취소 작업을 열 수 있습니다.'
            : '권한을 확인하지 못했습니다. 다시 불러온 뒤에도 같으면 권한 담당자에게 문의하세요.'}
      </p>
    </section>
  );
}
