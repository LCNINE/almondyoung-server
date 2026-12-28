import type {
  InboundReceiptLineDto,
  StockHolderDto,
} from '@/lib/types/dto/inventory';

export type ReceiptLineCancelRoute =
  | 'purchase_order'
  | 'direct'
  | 'inbound_shipment';

/** 입고 라인의 취소가 어느 길로 가는지. 선적 입고는 이 화면에서 취소하지 않는다(core 가 409). */
export function receiptLineCancelRoute(
  source: InboundReceiptLineDto['source'] | null | undefined
): ReceiptLineCancelRoute {
  if (source === 'purchase_order') return 'purchase_order';
  if (source === 'inbound_shipment') return 'inbound_shipment';
  return 'direct';
}

export const INBOUND_SHIPMENT_CANCEL_NOTICE =
  '선적 상자 입고는 물류앱에서 상자째 취소해요';

export function receiptLineName(
  line: Pick<InboundReceiptLineDto, 'skuName' | 'groupName'>
): string | null {
  if (!line.skuName) return null;
  if (!line.groupName || line.groupName === line.skuName) return line.skuName;

  return `${line.groupName} ${line.skuName}`;
}

type CancelTextLine = Pick<
  InboundReceiptLineDto,
  | 'quantity'
  | 'putawayFromOriginQty'
  | 'returnedQty'
  | 'canceledQty'
  | 'source'
  | 'canCancel'
  | 'cancelBlockReason'
>;

/** 취소하거나 회송할 수 있는 수량 */
export type LineLimit = {
  max: number;
  /** 입고존을 거치지 않고 선반으로 바로 받았다 */
  onShelf: boolean;
  heldBy: StockHolderDto[];
};

const count = (value: number) => `${value.toLocaleString('ko-KR')}개`;

export const holdersText = (heldBy: StockHolderDto[]) =>
  heldBy
    .map(
      ({ orderNo, quantity }) => `${orderNo ?? '번호 없음'}(${count(quantity)})`
    )
    .join(', ');

export function limitText(
  { max, onShelf }: LineLimit,
  work: '취소' | '회송'
): string {
  if (max === 0) return `지금은 ${work}할 수 있는 수량이 없어요.`;

  return `${onShelf ? '' : '아직 선반에 안 넣은 '}${count(max)}까지 ${work}할 수 있어요.`;
}

function cancelBlockedText(line: CancelTextLine): string | null {
  const {
    quantity,
    putawayFromOriginQty: putaway,
    returnedQty: returned,
  } = line;

  if (
    line.canceledQty >= quantity ||
    line.cancelBlockReason === 'ALREADY_CANCELED'
  ) {
    return '이미 취소한 입고예요';
  }

  if (putaway + returned + line.canceledQty >= quantity) {
    if (putaway > 0 && returned > 0) {
      return `이미 ${count(putaway)}를 적치하고 ${count(returned)}를 회송해서 취소할 수 없어요`;
    }

    return putaway > 0
      ? `이미 ${count(putaway)}를 적치해서 취소할 수 없어요`
      : `이미 ${count(returned)}를 회송해서 취소할 수 없어요`;
  }

  if (line.canCancel !== false) return null;

  if (line.cancelBlockReason === 'INSUFFICIENT_ORIGIN_STOCK') {
    return '받은 자리에 재고가 모자라 취소할 수 없어요';
  }

  return '지금은 취소할 수 없는 입고예요';
}

/** 취소할 수 있는 수량이 하나도 없는 까닭과 할 일 */
export function receiptLineCancelText(line: CancelTextLine): {
  blocked: string | null;
  hint: string | null;
} {
  const unlockable =
    line.cancelBlockReason === 'PUTAWAY_EXISTS' &&
    line.source !== 'inbound_shipment';

  return {
    blocked: cancelBlockedText(line),
    hint: unlockable
      ? '오늘 적치한 것은 물류앱에서 적치를 취소한 뒤 입고를 취소할 수 있어요'
      : null,
  };
}

export const cancelEffectText = (
  source: InboundReceiptLineDto['source'],
  quantity: number
) =>
  source === 'purchase_order'
    ? `재고와 발주에서 받은 수량이 각각 ${count(quantity)} 줄어들어요.`
    : `재고에서 ${count(quantity)}가 빠져요.`;
