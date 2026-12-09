'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { useUpdateSalesOrderMemo } from '@/lib/services/orders';
import type { OrderLineRow } from '@/features/order/history/hooks/use-order-rows';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_FORM_TABLE,
} from '@/components/common/list-styles';
import { ListDialog } from '../list/list-dialog';

export function MemoModal({
  order,
  onClose,
}: {
  order: OrderLineRow;
  onClose: () => void;
}) {
  // 열 때 본 메모와 견줘, 그 사이 바뀌었으면 서버가 덮어쓰지 않는다
  const [saved] = useState(order.memo ?? '');
  const [memo, setMemo] = useState(saved);
  const update = useUpdateSalesOrderMemo();

  const save = () =>
    update.mutate(
      { id: order.orderId, memo, expectedMemo: saved },
      {
        onSuccess: () => {
          toast.success('메모가 저장되었습니다.');
          onClose();
        },
        onError: (error) =>
          toast.error(error.message || '메모 저장 중 오류가 발생했습니다.'),
      }
    );

  return (
    <ListDialog
      title={saved ? '메모수정' : '메모추가'}
      className="sm:max-w-[560px]"
      locked={update.isPending}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className={LIST_BUTTON_PRIMARY}
            disabled={update.isPending || memo === saved}
            onClick={save}
          >
            {update.isPending ? '저장 중' : '저장'}
          </button>
          <button
            type="button"
            className={LIST_BUTTON}
            disabled={update.isPending}
            onClick={onClose}
          >
            닫기
          </button>
        </>
      }
    >
      <table className={LIST_FORM_TABLE}>
        <tbody>
          <tr>
            <th>주문번호</th>
            <td>{order.orderNo}</td>
          </tr>
          <tr>
            <th>주문자 / 수령자</th>
            <td>
              {order.customerName || '-'} / {order.receiverName || '-'}
            </td>
          </tr>
          <tr>
            <th>연락처</th>
            <td>{order.phone || '-'}</td>
          </tr>
          <tr>
            <th>주소</th>
            <td>{order.address || '-'}</td>
          </tr>
          <tr>
            <th className="align-top">
              <label htmlFor="order-memo">메모</label>
            </th>
            <td>
              <textarea
                id="order-memo"
                autoFocus
                rows={6}
                className="my-1 block w-full rounded-[2px] border border-[#b6bec6] px-2.5 py-1.5 outline-none focus:border-[#555]"
                disabled={update.isPending}
                value={memo}
                onChange={(e) => setMemo(e.target.value)}
              />
            </td>
          </tr>
        </tbody>
      </table>
    </ListDialog>
  );
}
