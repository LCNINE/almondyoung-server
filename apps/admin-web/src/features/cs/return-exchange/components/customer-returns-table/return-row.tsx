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
  currentStatusLabel,
  kindLabel,
  reasonLabel,
  RETURN_ATTENTION_LABELS,
} from '../../customer-return-labels';
import { canReceive } from '../../receive-form';
import { formatKstDate } from '../format';

const keepRowClosed = (event: MouseEvent) => event.stopPropagation();

const isPartial = (row: CustomerReturnListItem) =>
  row.attention.includes('partial_arrival');

const pickupQty = (row: CustomerReturnListItem) =>
  isPartial(row) ? row.expectedQty - row.arrivedQty : row.expectedQty;

export function ReturnRow({
  row,
  picked,
  disabled,
  onToggle,
  onReceive,
  onOpen,
}: {
  row: CustomerReturnListItem;
  picked: boolean;
  disabled: boolean;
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
            disabled={disabled || !receivable}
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
              className="h-7 rounded-[3px] bg-[#1c84c6] px-3 text-[12.5px] font-semibold whitespace-nowrap text-white hover:bg-[#1974ae] disabled:cursor-not-allowed disabled:bg-[#a9bfd2]"
              disabled={disabled}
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

function StatusCell({ row }: { row: CustomerReturnListItem }) {
  const reasons = row.attention.filter(
    (reason) => reason !== 'partial_arrival'
  );
  const overdue = reasons.some(
    (reason) => reason === 'refund_overdue' || reason === 'exchange_overdue'
  );

  return (
    <>
      <div>
        {isPartial(row)
          ? RETURN_ATTENTION_LABELS.partial_arrival
          : currentStatusLabel(
              row.kind,
              row.status,
              !row.attention.includes('settlement_failed')
            )}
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
