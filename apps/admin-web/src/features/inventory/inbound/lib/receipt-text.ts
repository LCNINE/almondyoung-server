import type {
  InboundReceiptHistoryLineDto,
  InboundReceiptLineDto,
  InboundWorkLogDto,
  InboundWorkLogType,
} from '@/lib/types/dto/inventory';
import { occurredText } from '../../status/utils/event-row';

export const SOURCE_LABELS: Record<InboundReceiptLineDto['source'], string> = {
  direct: '직접 입고',
  purchase_order: '발주 입고',
  inbound_shipment: '선적 상자 입고',
};

const WORK_LABELS: Record<InboundWorkLogType, string> = {
  INBOUND: '입고',
  PUTAWAY: '적치',
  RETURN: '회송',
  CANCEL: '취소',
};

const count = (value: number) => `${value.toLocaleString('ko-KR')}개`;

export const isCanceledLine = (
  line: Pick<InboundReceiptLineDto, 'canceledQty'>
) => line.canceledQty > 0;

const isFullyCanceled = (
  line: Pick<InboundReceiptLineDto, 'canceledQty' | 'quantity'>
) => isCanceledLine(line) && line.canceledQty >= line.quantity;

export function pendingText(line: InboundReceiptHistoryLineDto): string | null {
  if (isFullyCanceled(line) || !line.isStagingOrigin || line.pendingQty <= 0) {
    return null;
  }

  return line.putawayFromOriginQty > 0
    ? `${count(line.pendingQty)}는 아직 선반에 안 넣었어요`
    : '아직 선반에 안 넣었어요';
}

export function lineStateText(line: InboundReceiptHistoryLineDto): string {
  const parts = [count(line.quantity)];

  if (isFullyCanceled(line)) return [...parts, '취소됨'].join(' · ');

  if (line.returnedQty >= line.quantity) {
    return [...parts, '모두 회송함'].join(' · ');
  }

  if (line.canceledQty > 0) parts.push(`${count(line.canceledQty)} 취소`);
  if (line.returnedQty > 0) parts.push(`${count(line.returnedQty)} 회송`);

  if (line.canceledQty + line.returnedQty >= line.quantity) {
    return parts.join(' · ');
  }

  const pending = pendingText(line);

  if (pending) {
    if (line.putawayFromOriginQty > 0) {
      parts.push(`${count(line.putawayFromOriginQty)} 넣음`);
    }

    parts.push(pending);
  } else if (line.isStagingOrigin) {
    parts.push('선반에 모두 넣음');
  } else if (line.originLocationCode) {
    parts.push(`${line.originLocationCode} 선반에 넣음`);
  }

  return parts.join(' · ');
}

export type WorkLogRow = {
  id: string;
  at: string;
  work: string;
  name: string;
  quantity: number | null;
  shelf: string;
};

function shelfText(
  log: InboundWorkLogDto,
  onlyLine: InboundReceiptHistoryLineDto | null
): string {
  if (log.type === 'RETURN' || log.type === 'CANCEL') {
    return log.fromLocationName ?? '-';
  }

  if (log.type === 'INBOUND') {
    return log.toLocationName ?? onlyLine?.originLocationCode ?? '-';
  }

  return log.toLocationName ?? '-';
}

export function workLogRows(
  logs: InboundWorkLogDto[],
  lines: InboundReceiptHistoryLineDto[]
): WorkLogRow[] {
  const onlyLine = lines.length === 1 ? lines[0] : null;
  const receiptName = onlyLine
    ? (onlyLine.skuName ?? '-')
    : `상품 ${count(lines.length)}`;

  return [...logs]
    .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))
    .map((log) => ({
      id: log.id,
      at: occurredText(log.timestamp),
      work: `${WORK_LABELS[log.type]}${log.canceledAt ? '(취소됨)' : ''}`,
      name: log.skuName ?? (log.type === 'INBOUND' ? receiptName : '-'),
      quantity: log.quantity,
      shelf: shelfText(log, onlyLine),
    }));
}
