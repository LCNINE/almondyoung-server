'use client';

import type { MouseEvent } from 'react';
import { Can } from '@/components/auth/can';
import {
  useRecordCustomerReturnArrival,
  useRecordCustomerReturnInspection,
} from '@/lib/services/customer-returns';
import type { CustomerReturnListItem } from '@/lib/types/dto/customer-returns';
import { cn } from '@/lib/utils/ui';
import {
  kindLabel,
  reasonLabel,
  RETURN_ATTENTION_LABELS,
  statusLabel,
} from '../../customer-return-labels';
import { canReceive } from '../../receive-form';
import { formatKstDate } from '../format';

const keepRowClosed = (event: MouseEvent) => event.stopPropagation();

function pickupQty(row: CustomerReturnListItem): number {
  if (!canReceive(row.status)) return row.expectedQty;

  return Math.max(0, row.expectedQty - row.arrivedQty) || row.expectedQty;
}

export function ReturnRow({
  row,
  picked,
  onToggle,
  onReceive,
  onOpen,
}: {
  row: CustomerReturnListItem;
  picked: boolean;
  onToggle: () => void;
  onReceive: () => void;
  onOpen: () => void;
}) {
  const receivable = canReceive(row.status);

  return (
    <tr
      className={cn(
        'cursor-pointer hover:bg-[#f9fafb]',
        picked && 'bg-[#f3f7fb]'
      )}
      onClick={onOpen}
    >
      <td className="cursor-default" onClick={keepRowClosed}>
        <Can
          run={[
            useRecordCustomerReturnArrival,
            useRecordCustomerReturnInspection,
          ]}
        >
          <input
            type="checkbox"
            aria-label={`${row.orderNo} 선택`}
            className="size-3.5 align-middle accent-[#0b6ff0]"
            checked={picked}
            disabled={!receivable}
            onChange={onToggle}
          />
        </Can>
      </td>
      <td>{kindLabel(row.kind)}</td>
      <td>
        <button type="button" className="hover:underline">
          {row.orderNo}
        </button>
      </td>
      <td>{row.customerName ?? '-'}</td>
      <td className="!text-left">
        {row.lines.map((line, index) => (
          <div key={index}>{line.productName}</div>
        ))}
      </td>
      <td>{pickupQty(row)}</td>
      <td>{reasonLabel(row.reason)}</td>
      <td>{row.pickupWaybillNo ?? '-'}</td>
      <td>{formatKstDate(row.requestedAt)}</td>
      <td>
        <StatusCell row={row} />
      </td>
      <td className="cursor-default" onClick={keepRowClosed}>
        {receivable && (
          <Can
            run={[
              useRecordCustomerReturnArrival,
              useRecordCustomerReturnInspection,
            ]}
          >
            <button
              type="button"
              className="h-7 rounded-[3px] bg-[#1c84c6] px-3 text-[12.5px] font-semibold whitespace-nowrap text-white hover:bg-[#1974ae]"
              onClick={onReceive}
            >
              입고처리
            </button>
          </Can>
        )}
      </td>
    </tr>
  );
}

/** 덜 도착은 상태 글자가 대신하므로 확인 필요 줄에서 뺀다 */
function StatusCell({ row }: { row: CustomerReturnListItem }) {
  const partial = row.attention.includes('partial_arrival');
  const reasons = row.attention.filter(
    (reason) => reason !== 'partial_arrival'
  );
  const overdue = reasons.some(
    (reason) => reason === 'refund_overdue' || reason === 'exchange_overdue'
  );

  return (
    <>
      <div>
        {partial
          ? RETURN_ATTENTION_LABELS.partial_arrival
          : statusLabel(row.kind, row.status)}
      </div>
      {reasons.map((reason) => (
        <div key={reason} className="text-[12px] font-semibold text-[#c20000]">
          {RETURN_ATTENTION_LABELS[reason]}
        </div>
      ))}
      {row.arrivedAt && (
        <div
          className={cn(
            'text-[12px] whitespace-nowrap text-[#6b7280]',
            overdue && 'text-[#c20000]'
          )}
        >
          기한 {formatKstDate(row.refundDueAt)}
        </div>
      )}
    </>
  );
}
