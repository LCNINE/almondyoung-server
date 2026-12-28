import { parseServerError } from '@/lib/api/server-error';
import type {
  StockEventRowDto,
  StockEventType,
  StockTransitionType,
} from '@/lib/types/dto/inventory';
import { isUnknown } from './delete-reason';
import { numberText } from './stock-row';
import { stockErrorText } from './stock-write';

const MAX_RANGE_DAYS = 92;
const DAY_MS = 24 * 60 * 60 * 1000;

export const EVENT_TYPES: { value: StockEventType | ''; label: string }[] = [
  { value: '', label: '입출고구분' },
  { value: 'in', label: '입고' },
  { value: 'out', label: '출고' },
  { value: 'adjust', label: '조정' },
  { value: 'move', label: '이동' },
];

const SHIPPED_NOTICE = '송장 발송으로 나간 기록은 여기서 취소할 수 없어요';

const CANCEL_REASONS: Record<string, string> = {
  STOCK_EVENT_ALREADY_REVERSED: '이미 취소된 기록이에요',
  SHIPMENT_DISPATCH_REVERSAL_REQUIRES_RECALL: SHIPPED_NOTICE,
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

const WORK_LABELS: Partial<Record<StockTransitionType, string>> = {
  RECEIVE: '입고',
  SHIP: '출고',
  MOVE: '이동',
  SCRAP: '폐기',
  ADJUST_UP: '재고 조정',
  ADJUST_DOWN: '재고 조정',
};

const isReturn = (row: StockEventRowDto) =>
  row.transitionType === 'ADJUST_DOWN' && row.reason === 'RETURN';

export function workLabel(row: StockEventRowDto): string {
  if (isReturn(row)) return '회송';
  if (row.type === 'out') return '출고';

  return WORK_LABELS[row.transitionType] ?? '기타';
}

/** 이 화면의 선택 취소로 취소할 수 없는 까닭 */
export function cancelBlock(row: StockEventRowDto): string | null {
  if (row.receiptId) return '입고 상세에서 취소하는 기록이에요';
  if (isReturn(row)) return '회송 기록은 취소할 수 없어요';
  if (row.transitionType === 'SHIP') return SHIPPED_NOTICE;

  if (row.transitionType === 'MOVE' && row.reason === 'putaway_internal_move') {
    return '물류앱 적치에서 취소하는 기록이에요';
  }

  return null;
}

export const isCancellable = (row: StockEventRowDto) => !cancelBlock(row);

/** 창고 안 이동은 늘지도 줄지도 않아 부호가 없다. 금액이 있는 이동은 다른 창고에서 들어온 것이다 */
export function signOf(row: StockEventRowDto): '+' | '-' | '' {
  if (row.quantity < 0) return '-';

  return row.type === 'move' && typeof row.amount !== 'number' ? '' : '+';
}

export const quantityText = (row: StockEventRowDto) =>
  `${signOf(row)}${numberText(Math.abs(row.quantity))}개`;

export const amountText = (row: StockEventRowDto) =>
  typeof row.amount === 'number'
    ? `${signOf(row)}${numberText(Math.abs(row.amount))}원`
    : '-';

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
