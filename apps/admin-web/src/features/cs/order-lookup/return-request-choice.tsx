'use client';

import { useState } from 'react';
import { RequestReturnDialog } from '@/features/cs/return-exchange/components/request-return-dialog';
import { usePermissionCheck } from '@/hooks/use-permission';
import {
  isDigitalPhase,
  type ShipmentPhase,
} from '@/lib/api/domains/orders/shipment-phase.shape';
import { useRequestCustomerReturn } from '@/lib/services/customer-returns';
import type { SalesOrderStatus } from '@/lib/types/dto/orders';

export interface ReturnRequestTarget {
  /** 자사몰 주문이 아니면 없다 */
  medusaOrderId?: string;
  status: SalesOrderStatus;
  /** 모르면 null. 접수 창이 서버에서 받을 수 있는 수량을 다시 읽는다 */
  phase: ShipmentPhase | null;
}

function blockOf({
  medusaOrderId,
  status,
  phase,
}: ReturnRequestTarget): string | null {
  if (!medusaOrderId) {
    return '자사몰 주문만 여기서 접수할 수 있습니다. 마켓 주문은 판매처 관리자센터에서 접수하세요. 수기 주문은 아직 접수할 수 없습니다.';
  }

  if (status === 'cancelled' || status === 'timeout' || phase === 'cancelled') {
    return '닫힌 주문은 반품·교환을 접수할 수 없습니다.';
  }

  if (isDigitalPhase(phase)) {
    return '디지털 상품만 있는 주문이라 돌려받을 상품이 없습니다.';
  }

  return phase === 'preparing'
    ? '우리 출고 기록에 보낸 상품이 없습니다. 발송 전이면 상품 취소하기를 쓰세요.'
    : null;
}

export function ReturnRequestChoice(target: ReturnRequestTarget) {
  const [open, setOpen] = useState(false);
  const { blockedReason } = usePermissionCheck();
  const reason = blockOf(target) ?? blockedReason(useRequestCustomerReturn);

  return (
    <>
      <button
        type="button"
        disabled={reason !== null}
        className="font-medium text-primary underline disabled:cursor-not-allowed disabled:text-gray-500 disabled:no-underline"
        onClick={() => setOpen(true)}
      >
        반품·교환 접수하기
      </button>
      <p className="mt-1 text-xs text-gray-600">
        {reason ?? '배송완료된 상품의 수량과 사유를 골라 접수합니다.'}
      </p>
      {open && target.medusaOrderId && (
        <RequestReturnDialog
          orderId={target.medusaOrderId}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
