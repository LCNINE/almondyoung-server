import { parseServerError } from '@/lib/api/server-error';
import type {
  StockEventRowDto,
  StockEventType,
  StockTransitionType,
} from '@/lib/types/dto/inventory';
import { isUnknown } from './delete-reason';
import { reversalMemo, TRANSITION_LABELS } from './stock-moves';
import { stockErrorText } from './stock-write';

const MAX_RANGE_DAYS = 92;
const DAY_MS = 24 * 60 * 60 * 1000;

export const EVENT_TYPES: { value: StockEventType | ''; label: string }[] = [
  { value: '', label: '전체' },
  { value: 'in', label: '입고' },
  { value: 'out', label: '출고' },
  { value: 'adjust', label: '조정' },
  { value: 'move', label: '이동' },
];

const CANCEL_REASONS: Record<string, string> = {
  STOCK_EVENT_ALREADY_REVERSED: '이미 취소된 기록이에요',
  SHIPMENT_DISPATCH_REVERSAL_REQUIRES_RECALL:
    '송장 발송으로 나간 기록은 여기서 취소할 수 없어요',
  RETURN_EVENT_REVERSAL_NOT_ALLOWED: '반품 기록은 여기서 취소할 수 없어요',
};

const STOCK_CODES = [
  'BATCH_CONTROLLED_STOCK',
  'INBOUND_ORIGIN_STOCK_PROTECTED',
  'INBOUND_ORIGIN_STOCK_INCONSISTENT',
];

const KST_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' });

const KST_TIME = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Seoul',
  dateStyle: 'short',
  timeStyle: 'short',
});

export const kstToday = () => KST_DAY.format(new Date());

export const occurredText = (iso: string) => KST_TIME.format(new Date(iso));

export const typeLabel = (type: StockEventType) =>
  EVENT_TYPES.find((item) => item.value === type)?.label ?? '기타';

export const transitionLabel = (type: StockTransitionType) =>
  TRANSITION_LABELS[type] ?? '기타';

const OWN_CANCEL: Array<{
  type: StockTransitionType;
  reason: string;
  memo: string;
}> = [
  {
    type: 'MOVE',
    reason: 'putaway_internal_move',
    memo: '물류앱 적치에서 취소하는 기록이에요',
  },
  {
    type: 'ADJUST_DOWN',
    reason: 'RETURN',
    memo: '회송 기록은 취소할 수 없어요',
  },
];

const ownCancelMemo = (row: StockEventRowDto) =>
  OWN_CANCEL.find(
    ({ type, reason }) => row.transitionType === type && row.reason === reason
  )?.memo;

export const isCancellable = (row: StockEventRowDto) =>
  !row.cancelled && !row.isReversal && !row.receiptId && !ownCancelMemo(row);

export function daysSinceText(iso: string, today = kstToday()): string {
  const day = KST_DAY.format(new Date(iso));
  const days = Math.round((Date.parse(today) - Date.parse(day)) / DAY_MS);

  return days > 0 ? `${days}일` : '오늘';
}

export function rangeError(from: string, to: string): string {
  const days =
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS;

  if (Number.isNaN(days)) return '기간을 넣어 주세요';
  if (days < 0) return '시작일이 종료일보다 늦어요';
  if (days >= MAX_RANGE_DAYS) {
    return `기간은 ${MAX_RANGE_DAYS}일까지 볼 수 있어요`;
  }

  return '';
}

export function eventMemo(row: StockEventRowDto) {
  const { reason, cancelled, isReversal } = row;

  if (isReversal) return reversalMemo(reason);

  const own = ownCancelMemo(row);
  const text = row.memo || (own ? null : reason);

  if (cancelled) return text ? `취소됨 · ${text}` : '취소됨';

  return own ?? (text || '-');
}

export function cancelReason(err: unknown): string {
  if (isUnknown(err)) {
    return '응답을 받지 못해 취소됐는지 확인하지 못했어요. 목록을 새로 불러와 확인해 주세요';
  }

  const { status, code, message } = parseServerError(err);

  if (status === 403) return '취소할 권한이 없어요';
  if (code && Object.hasOwn(CANCEL_REASONS, code)) return CANCEL_REASONS[code];
  if (code && STOCK_CODES.includes(code)) return stockErrorText(err);
  if (message.startsWith('주문이 잡아 둔 재고라')) {
    return '주문이 잡아 둔 재고라 취소할 수 없어요';
  }
  if (status === 400 && /not found/i.test(message)) {
    return '기록을 찾지 못했어요. 목록을 새로 불러와 확인해 주세요';
  }
  if (status === 400 && message.startsWith('PENDING/VOIDED')) {
    return '이미 상태가 바뀐 기록이라 취소할 수 없어요';
  }

  return '서버가 거절해 취소하지 못했어요. 목록을 새로 불러와 확인해 주세요';
}
