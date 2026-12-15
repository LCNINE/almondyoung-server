'use client';

import { Button } from '@/components/ui/button';
import { usePermissions } from '@/hooks/use-permission';
import { SendExtraPreview } from './send-extra-preview';

type Line = {
  id?: string;
  productName?: string;
  quantity: number;
  unitPrice?: number;
  totalPrice?: number;
};

export function SendExtraActionGate({
  orderId,
  lines,
  closed,
  originalTotalAmount,
}: {
  orderId: string;
  lines: Line[];
  closed: boolean;
  originalTotalAmount: number | null;
}) {
  const { status, permissions } = usePermissions();
  const missing = [
    !permissions.has('order.order.edit') && '주문 편집',
    !permissions.has('order.claim.write') && '추가 발송',
  ].filter((label): label is string => Boolean(label));

  if (status === 'ready' && missing.length === 0) {
    return (
      <SendExtraPreview
        orderId={orderId}
        lines={lines}
        closed={closed}
        originalTotalAmount={originalTotalAmount}
      />
    );
  }

  return (
    <section
      id="cs-send-extra-line"
      tabIndex={-1}
      className="rounded-md border border-gray-200 bg-white p-4"
      aria-label="보낼 것 더하기 작업"
    >
      <h3 className="text-sm font-semibold text-gray-900">
        보낼 것 더하기(누락·파손 재발송 / 무료 샘플·서비스)
      </h3>
      <Button type="button" disabled className="mt-3">
        보낼 것 더하기 적용
      </Button>
      <p className="mt-2 text-sm text-gray-600">
        {status === 'ready'
          ? `필요한 권한: ${missing.join(', ')}. 권한 있는 주문 담당자에게 넘기세요.`
          : status === 'loading'
            ? '권한을 확인 중입니다. 확인 뒤 작업을 열 수 있습니다.'
            : '권한을 확인하지 못했습니다. 다시 불러온 뒤 권한 담당자에게 문의하세요.'}
      </p>
    </section>
  );
}
