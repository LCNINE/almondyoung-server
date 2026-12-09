'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_FORM_TABLE,
} from '@/components/common/list-styles';
import {
  ListDialog,
  Notice,
  NoticeLine,
} from '../list/list-dialog';
import { useAdminManualRefundComplete } from '@/lib/services/orders';
import type { OrderLineRow } from '@/features/order/history/hooks/use-order-rows';

interface Props {
  order: OrderLineRow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone?: (refundStatus: string) => void;
}

export function ManualRefundCompleteModal({
  order,
  open,
  onOpenChange,
  onDone,
}: Props) {
  const [adminNote, setAdminNote] = useState('');
  const mutation = useAdminManualRefundComplete();

  const handleClose = () => {
    setAdminNote('');
    onOpenChange(false);
  };

  const handleSubmit = async () => {
    if (!order) return;
    if (order.refundNeedsBalanceReconciliation && !adminNote.trim()) {
      toast.error('환불 대사 결과와 완료 확인 근거를 메모에 남기세요.');
      return;
    }

    try {
      const result = await mutation.mutateAsync({
        id: order.orderId,
        adminNote: adminNote.trim() || undefined,
        refundLinkId: order.refundLinkId,
      });
      toast.success('환불 완료로 기록했습니다.');
      onDone?.(result.refundStatus);
      handleClose();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      toast.error(message ?? '처리 중 오류가 발생했습니다.');
    }
  };

  if (!order || !open) return null;

  const noteRequired = !!order.refundNeedsBalanceReconciliation;

  return (
    <ListDialog
      title="직접 환불 완료"
      className="sm:max-w-[560px]"
      locked={mutation.isPending}
      onClose={handleClose}
      footer={
        <>
          <button
            type="button"
            className={LIST_BUTTON_PRIMARY}
            onClick={handleSubmit}
            disabled={mutation.isPending || (noteRequired && !adminNote.trim())}
          >
            {mutation.isPending ? '처리 중...' : '환불 완료로 기록'}
          </button>
          <button
            type="button"
            className={LIST_BUTTON}
            onClick={handleClose}
            disabled={mutation.isPending}
          >
            닫기
          </button>
        </>
      }
    >
      <Notice tone="danger">
        <NoticeLine>
          <b>이 버튼으로는 돈이 나가지 않습니다.</b>
        </NoticeLine>
        <NoticeLine>
          은행이나 판매처에서 이미 환불한 것을 기록만 합니다. 실제로 환불을
          끝낸 뒤 눌러 주세요.
        </NoticeLine>
        {noteRequired && (
          <NoticeLine>
            환불 가능 금액과 요청 금액이 다릅니다. 결제 내역에서 기존 환불과
            남은 금액을 확인하고, 부족한 금액을 환불한 뒤 근거를 메모에 남겨
            주세요.
          </NoticeLine>
        )}
      </Notice>
      <table className={LIST_FORM_TABLE}>
        <tbody>
          <tr>
            <th>주문번호</th>
            <td>{order.orderNo}</td>
          </tr>
          {order.totalAmount != null && (
            <tr>
              <th>주문 금액</th>
              <td>{order.totalAmount.toLocaleString()}원</td>
            </tr>
          )}
          <tr>
            <th className="align-top">
              <label htmlFor="manual-refund-note">
                처리 메모 {noteRequired ? '(필수)' : '(선택)'}
              </label>
            </th>
            <td>
              <textarea
                id="manual-refund-note"
                rows={4}
                maxLength={500}
                placeholder="언제 어떻게 환불했는지 적어 주세요"
                className="my-1 block w-full rounded-[2px] border border-[#b6bec6] px-2.5 py-1.5 outline-none focus:border-[#555]"
                value={adminNote}
                onChange={(e) => setAdminNote(e.target.value)}
              />
              <span className="text-[#999]">{adminNote.length}/500</span>
            </td>
          </tr>
        </tbody>
      </table>
    </ListDialog>
  );
}
