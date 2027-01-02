'use client';

import dayjs from 'dayjs';
import type { RefundDto } from '@/lib/types/dto/wallet';
import {
  CS_TYPE_LABEL,
  csActorText,
  csRecordsOf,
  isRefundRow,
} from '../../utils/cs-lines';
import { optionTextOf } from '../../utils/option-text';
import type { WorkRow } from '../../utils/work-rows';
import { csManagementLink } from '../../utils/cs-management-link';
import { CsActions } from './cs-actions';
import {
  LIST_FORM_TABLE,
  LIST_SMALL,
  LIST_TABLE,
} from '@/components/common/list-styles';
import { ListDialog, SectionTitle } from './list-dialog';

/** C/S상태 칸을 눌러 여는 처리 창 */
export function CsDialog({
  row,
  rows,
  bankRefunds,
  operatorName,
  canCancelOrder,
  canWriteMemo,
  onMemo,
  onCancel,
  onManualRefund,
  onClose,
}: {
  row: WorkRow;
  /** 이 주문의 줄 */
  rows: WorkRow[];
  bankRefunds: RefundDto[];
  operatorName: (id: string | null | undefined) => string;
  canCancelOrder: boolean;
  canWriteMemo: boolean;
  onMemo: (row: WorkRow) => void;
  onCancel: (row: WorkRow) => void;
  onManualRefund: (row: WorkRow) => void;
  onClose: () => void;
}) {
  const first = rows.find((r) => r.isFirstOfOrder) ?? row;
  // 다른 상품의 환불을 처리하지 않게 이 환불이 걸린 줄에서만 환불 처리를 연다
  const refund = isRefundRow(row, first)
    ? {
        refundStatus: first.refundStatus,
        refundLinkId: first.refundLinkId,
        refundEstimateAmount: first.refundEstimateAmount,
        manualReason: first.manualReason,
        refundAwaitingDecision: first.refundAwaitingDecision,
        refundNeedsBalanceReconciliation:
          first.refundNeedsBalanceReconciliation,
      }
    : {
        refundStatus: undefined,
        refundLinkId: undefined,
        refundEstimateAmount: undefined,
        manualReason: undefined,
        refundAwaitingDecision: false,
        refundNeedsBalanceReconciliation: false,
      };
  const shown: WorkRow = {
    ...row,
    ...refund,
    repeated: false,
    warehouseCancelPendingQty:
      rows.find((r) => r.lineId === row.lineId && !r.repeated)
        ?.warehouseCancelPendingQty ?? row.warehouseCancelPendingQty,
  };
  const records = csRecordsOf(row);
  const csCancelLink = csManagementLink(row.orderId, row.lineId, 'cancel_line');

  return (
    <ListDialog title="C/S 처리" className="sm:max-w-[760px]" onClose={onClose}>
      <table className={LIST_FORM_TABLE}>
        <tbody>
          <tr>
            <th>주문번호</th>
            <td>{row.orderNo}</td>
          </tr>
          <tr>
            <th>상품</th>
            <td>
              <b>{row.productName}</b>
              <span className="ml-1.5 text-[#6a58b5]">{optionTextOf(row)}</span>
            </td>
          </tr>
        </tbody>
      </table>

      <SectionTitle>C/S 기록</SectionTitle>
      <table className={LIST_TABLE}>
        <thead>
          <tr>
            <th className="w-[150px]">처리일시</th>
            <th className="w-[90px]">C/S 유형</th>
            <th>내용</th>
            <th className="w-[90px]">상태</th>
            <th className="w-[120px]">처리자</th>
          </tr>
        </thead>
        <tbody>
          {records.map((r) => (
            <tr key={r.key} className="text-center">
              <td>{dayjs(r.at).format('YYYY-MM-DD HH:mm')}</td>
              <td>{CS_TYPE_LABEL[r.type]}</td>
              <td>{r.note || '-'}</td>
              <td className={r.done ? undefined : 'font-bold text-[#c20000]'}>
                {r.done ? '처리완료' : '미처리'}
              </td>
              <td>{csActorText(r.actorId, operatorName) || '-'}</td>
            </tr>
          ))}
          {records.length === 0 && (
            <tr>
              <td colSpan={5} className="py-3 text-center">
                C/S 기록 없음
              </td>
            </tr>
          )}
        </tbody>
      </table>

      <SectionTitle>
        메모
        {canWriteMemo && (
          <button
            type="button"
            className={LIST_SMALL}
            // 상세를 못 읽은 주문은 지금 메모를 모른다. 빈 칸에서 고치면 저장된 메모를 덮는다
            disabled={!row.memoLoaded}
            title={
              row.memoLoaded
                ? undefined
                : '주문 상세를 불러온 뒤 메모를 고칠 수 있습니다.'
            }
            onClick={() => onMemo(row)}
          >
            {row.memo ? '메모수정' : '메모추가'}
          </button>
        )}
      </SectionTitle>
      <p className="border border-[#dbdbdb] px-5 py-1.5 break-words whitespace-pre-wrap">
        {row.memo || <span className="text-[#999]">메모 없음</span>}
      </p>

      <SectionTitle>취소·환불</SectionTitle>
      <CsActions
        row={shown}
        bankRefunds={bankRefunds}
        canCancelOrder={canCancelOrder}
        onCancel={() => onCancel(row)}
        onManualRefund={() => onManualRefund(first)}
        csCancelHref={
          csCancelLink.hasLineTarget ? csCancelLink.href : undefined
        }
      />
    </ListDialog>
  );
}
