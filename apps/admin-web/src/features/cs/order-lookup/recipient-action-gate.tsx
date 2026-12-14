'use client';

import { Button } from '@/components/ui/button';
import { usePermissions } from '@/hooks/use-permission';
import { RecipientPreview } from './recipient-preview';

export function RecipientActionGate({
  orderId,
  closed,
}: {
  orderId: string;
  closed: boolean;
}) {
  const { status, permissions } = usePermissions();
  const missing = [
    !permissions.has('order.order.edit') && '주문 편집',
    !permissions.has('fulfillment.shipment.override_recipient') &&
      '수령인 정보 정정',
  ].filter((label): label is string => Boolean(label));

  if (status === 'ready' && missing.length === 0) {
    return <RecipientPreview orderId={orderId} closed={closed} />;
  }

  return (
    <section
      id="cs-recipient-line"
      tabIndex={-1}
      className="rounded-md border border-gray-200 bg-white p-4"
      aria-label="받는 분·주소 변경 작업"
    >
      <h3 className="text-sm font-semibold text-gray-900">받는 분·주소 변경</h3>
      <Button type="button" disabled className="mt-3">
        수령인 정보 적용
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
