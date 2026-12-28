import type { ReactNode } from 'react';
import { LIST_SMALL } from '@/components/common/list-styles';
import type { MergedTableColumn } from '@/components/common/merged-data-table';
import type { StockEventRowDto } from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import { receiptLineName } from '../../../inbound/lib/receipt-line-cancel';
import {
  amountText,
  occurredText,
  quantityText,
  signOf,
  typeLabel,
  workLabel,
} from '../../utils/event-row';
import { DetailButton } from './detail-button';

const SMALL = cn(LIST_SMALL, 'text-[12px]');

export const SIGN_COLORS = {
  '+': 'text-[#e3231b]',
  '-': 'text-[#0000e6]',
  '': '',
};

const name = (text: string | null) => (
  <span className="text-[#1b4f8f]">{text || '-'}</span>
);

const signed = (row: StockEventRowDto, text: string): ReactNode => (
  <span className={cn('whitespace-nowrap', SIGN_COLORS[signOf(row)])}>
    {text}
  </span>
);

export type EventWindow = { kind: 'edit' | 'note'; eventId: string };

export function eventColumns({
  showCost,
  canEdit,
  returnLineId,
  returnWindow,
  operatorName,
  onReturned,
  onDetail,
  onNote,
  onEdit,
}: {
  showCost: boolean;
  canEdit: boolean;
  returnLineId: string | null;
  /** 방금 닫은 창. 그 창을 연 단추로 초점을 돌린다 */
  returnWindow: EventWindow | null;
  operatorName: (id: string | null) => string;
  onReturned: () => void;
  onDetail: (row: StockEventRowDto) => void;
  onNote: (row: StockEventRowDto) => void;
  onEdit: (row: StockEventRowDto) => void;
}): MergedTableColumn<StockEventRowDto>[] {
  const isReturning = (kind: EventWindow['kind'], row: StockEventRowDto) =>
    returnWindow?.kind === kind && returnWindow.eventId === row.id;

  return [
    {
      key: 'occurredAt',
      label: '일자',
      width: '84px',
      render: (_, row) => occurredText(row.occurredAt).slice(0, 10),
    },
    {
      key: 'recordedAt',
      label: '입력일시',
      width: '84px',
      render: (_, row) => {
        const [day, time] = occurredText(row.recordedAt).split(' ');

        return (
          <>
            {day}
            <br />
            {time}
          </>
        );
      },
    },
    {
      key: 'supplierName',
      label: '공급처',
      width: '80px',
      render: (_, row) => name(row.supplierName),
    },
    {
      key: 'groupName',
      label: '상품명',
      render: (_, row) => name(row.groupName ?? row.skuName),
    },
    {
      key: 'skuName',
      label: '옵션명',
      width: '130px',
      render: (_, row) => name(row.skuName),
    },
    {
      key: 'barcode',
      label: '바코드번호',
      width: '116px',
      render: (_, row) => row.barcode || '-',
    },
    {
      key: 'type',
      label: '구분',
      width: '52px',
      render: (_, row) =>
        row.receiptId ? (
          <DetailButton
            name={receiptLineName(row)}
            returning={!!row.lineId && row.lineId === returnLineId}
            className="hover:underline"
            onReturned={onReturned}
            onOpen={() => onDetail(row)}
          >
            {typeLabel(row.type)}
          </DetailButton>
        ) : (
          typeLabel(row.type)
        ),
    },
    {
      key: 'quantity',
      label: '입출고수량',
      width: '88px',
      render: (_, row) => signed(row, quantityText(row)),
    },
    ...(showCost
      ? [
          {
            key: 'amount',
            label: '입출고금액',
            width: '100px',
            render: (_: unknown, row: StockEventRowDto) =>
              typeof row.amount === 'number'
                ? signed(row, amountText(row))
                : '-',
          },
        ]
      : []),
    { key: 'warehouseName', label: '창고', width: '96px' },
    {
      key: 'locationName',
      label: '위치',
      width: '78px',
      render: (_, row) => row.locationName ?? row.locationCode ?? '-',
    },
    {
      key: 'transitionType',
      label: '작업구분',
      width: '78px',
      render: (_, row) => workLabel(row),
    },
    {
      key: 'actorId',
      label: '작업자',
      width: '72px',
      render: (_, row) => operatorName(row.actorId) || '-',
    },
    {
      key: 'memo',
      label: '작업메모',
      width: '72px',
      render: (_, row) => (
        <DetailButton
          className={cn(
            SMALL,
            row.hasNote && 'border-[#1a5fa8] text-[#1a5fa8]'
          )}
          label={`${receiptLineName(row)} 작업메모 보기`}
          returning={isReturning('note', row)}
          onReturned={onReturned}
          onOpen={() => onNote(row)}
        >
          보기
        </DetailButton>
      ),
    },
    {
      key: 'editable',
      label: '기능',
      width: '76px',
      render: (_, row) =>
        row.editable &&
        canEdit && (
          <DetailButton
            className={SMALL}
            label={`${receiptLineName(row)} 수정`}
            returning={isReturning('edit', row)}
            onReturned={onReturned}
            onOpen={() => onEdit(row)}
          >
            ✎ 수정
          </DetailButton>
        ),
    },
  ];
}
