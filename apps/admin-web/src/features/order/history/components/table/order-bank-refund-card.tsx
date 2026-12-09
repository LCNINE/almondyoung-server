'use client';

import { useState } from 'react';
import { Can } from '@/components/auth/can';
import {
  canExecuteBankRefund,
  isPendingBankRefund,
} from '@/features/payments/components/refund-table/bank-refund';
import { RefundConfirmCell } from '@/features/payments/components/refund-table/confirm-cell';
import { useConfirmRefund, useExecuteBankRefund } from '@/lib/services/wallet';
import type { RefundDto } from '@/lib/types/dto/wallet';
import { BankRefundDialog } from '../list/bank-refund-dialog';
import { LIST_ACTION } from '@/components/common/list-styles';
import { ActionLine } from '../list/list-dialog';

export function OrderBankRefundCard({ refund }: { refund: RefundDto }) {
  const [open, setOpen] = useState(false);
  const pending = isPendingBankRefund(refund);

  if (
    !pending &&
    !(
      refund.paymentMethodType === 'BANK_TRANSFER' &&
      refund.status === 'SUCCEEDED'
    )
  )
    return null;

  return (
    <div className="space-y-1.5">
      <p className="flex gap-2">
        <b>{refund.amount.toLocaleString('ko-KR')}원</b>
        <span className={pending ? 'font-bold text-[#c20000]' : undefined}>
          {pending ? '환불 계좌 필요' : '환불 완료'}
        </span>
      </p>
      {pending && (
        <>
          {canExecuteBankRefund(refund) && (
            <Can run={useExecuteBankRefund}>
              <ActionLine
                label="계좌로 환불"
                description="계좌를 입력하면 실제 돈이 나갑니다."
                onClick={() => setOpen(true)}
              />
            </Can>
          )}
          {refund.manualConfirmable && (
            <Can run={useConfirmRefund}>
              <div className="flex items-center gap-2.5">
                <RefundConfirmCell
                  refund={refund}
                  label="직접 송금했어요"
                  className={`${LIST_ACTION} no-underline`}
                />
                <span className="text-[#666]">
                  이미 송금했을 때 누릅니다. 돈은 나가지 않고 기록만 남습니다.
                </span>
              </div>
            </Can>
          )}
        </>
      )}
      {open && (
        <BankRefundDialog
          refund={refund}
          intentId={refund.intentId}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}
