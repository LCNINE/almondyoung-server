import type { ReceiptLineState } from './receiptState';

/** 선반에 넣은 입고는 취소가 아니라 실사로 실물에 맞춘다(완료는 재고 조정 권한). */
export const PUTAWAY_FIX_BY_COUNT =
  'F5 실사에서 그 선반을 세어 실물에 맞추고, 실사 완료는 물류 관리자에게 요청해 주세요.';

const heldQty = (state: ReceiptLineState) =>
  state.cancelReservations?.missingQty ?? 0;

/** 상품명과 옵션명. 상품명을 모르면 옵션명만 쓴다. */
export const receiptItemName = (item: {
  groupName?: string | null;
  skuName: string;
}) => [...new Set([item.groupName, item.skuName])].filter(Boolean).join(' ');

export interface CancelLimit {
  max: number;
  /** 옛 서버는 발주 취소의 수량을 버리고 전부 취소하므로, 한도를 안 보내면 전체만 보낸다. */
  wholeOnly: boolean;
}

export function cancelLimit(state: ReceiptLineState): CancelLimit {
  if (state.cancelableQty !== undefined) {
    return { max: state.cancelableQty, wholeOnly: false };
  }

  const cancelable = state.canCancel && heldQty(state) === 0;

  return { max: cancelable ? state.quantity : 0, wholeOnly: true };
}

export function canCancelQuantity(
  { max, wholeOnly }: CancelLimit,
  quantity: number
): boolean {
  return quantity >= (wholeOnly ? max : 1) && quantity <= max && max > 0;
}

export function cancelLimitText(state: ReceiptLineState): string {
  const { max, wholeOnly } = cancelLimit(state);

  if (wholeOnly) {
    return `지금은 ${max}개 모두만 취소할 수 있어요`;
  }

  const excluded = [
    { what: '선반에 넣은', quantity: state.putawayFromOriginQty },
    { what: '회송한', quantity: state.returnedQty },
    { what: '주문에 쓸', quantity: heldQty(state) },
  ]
    .filter(({ quantity }) => quantity > 0)
    .map(({ what, quantity }) => `${what} ${quantity}개`)
    .join(', ');

  return `최대 ${max}개${excluded ? ` (${excluded} 제외)` : ''}`;
}

function putawayText(state: ReceiptLineState): string {
  const { quantity, putawayFromOriginQty: putaway, returnedQty } = state;

  if (putaway === quantity) {
    return '모두 선반에 넣어서';
  }

  return returnedQty > 0
    ? `이미 ${putaway}개를 선반에 넣고 ${returnedQty}개를 회송해서`
    : `이미 ${putaway}개를 선반에 넣어서`;
}

/** 취소할 수 없는 입고를 지금 어떻게 끝내는지까지 말한다. */
export function cancelBlockMessage(state: ReceiptLineState): string {
  switch (state.cancelBlockReason) {
    case 'CANCELED':
      return '이미 취소된 입고예요.';
    case 'ALREADY_PUTAWAY':
      return `${putawayText(state)} 취소할 수 없어요. 적치를 먼저 취소해 주세요.`;
    case 'RETURN_EXISTS':
      return `이미 ${state.returnedQty}개를 회송한 입고라 취소할 수 없어요.${
        state.pendingQty > 0
          ? ' 관리자에게 남은 수량도 회송해 달라고 해 주세요.'
          : ''
      }`;
    case 'ORIGIN_STOCK_INCONSISTENT':
      return '입고 기록과 현재 재고가 맞지 않아요. 원위치 실물을 세어 보고 관리자에게 알려 주세요.';
    case 'NOT_TODAY':
      return '오늘 입고분만 취소할 수 있어요. 관리자에게 알려 주세요.';
    default:
      return '원입고 정보를 찾지 못했어요. 관리자에게 알려 주세요.';
  }
}
