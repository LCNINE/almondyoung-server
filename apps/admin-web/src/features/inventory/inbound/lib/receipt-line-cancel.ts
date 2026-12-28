import type { InboundReceiptLineDto } from '@/lib/types/dto/inventory';

export type ReceiptLineCancelRoute = 'purchase_order' | 'direct' | 'inbound_shipment';

/** 입고 라인의 취소가 어느 길로 가는지. 선적 입고는 이 화면에서 취소하지 않는다(core 가 409). */
export function receiptLineCancelRoute(
  source: InboundReceiptLineDto['source'] | null | undefined
): ReceiptLineCancelRoute {
  if (source === 'purchase_order') return 'purchase_order';
  if (source === 'inbound_shipment') return 'inbound_shipment';
  return 'direct';
}

export const INBOUND_SHIPMENT_SOURCE_LABEL = '선적 입고';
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
  | 'source'
  | 'skuName'
  | 'groupName'
  | 'canCancel'
  | 'cancelBlockReason'
>;

export type ReceiptLineCancelText = {
  subject: string;
  effect: string | null;
  blocked: string | null;
  hint: string | null;
};

const count = (value: number) => `${value.toLocaleString('ko-KR')}개`;

function cancelBlockedText(line: CancelTextLine): string | null {
  const putaway = line.putawayFromOriginQty;
  const returned = line.returnedQty;

  if (putaway > 0 && returned > 0) {
    return `이미 ${count(putaway)}를 적치하고 ${count(returned)}를 회송해서 취소할 수 없어요`;
  }

  if (putaway > 0) return `이미 ${count(putaway)}를 적치해서 취소할 수 없어요`;
  if (returned > 0) return `이미 ${count(returned)}를 회송해서 취소할 수 없어요`;
  if (line.canCancel !== false) return null;
  if (line.cancelBlockReason === 'ALREADY_CANCELED') return '이미 취소한 입고예요';

  if (line.cancelBlockReason === 'INSUFFICIENT_ORIGIN_STOCK') {
    return '받은 자리에 재고가 모자라 취소할 수 없어요';
  }

  return '지금은 취소할 수 없는 입고예요';
}

function cancelHintText(line: CancelTextLine): string | null {
  const unlockable =
    line.cancelBlockReason === 'PUTAWAY_EXISTS' &&
    line.returnedQty === 0 &&
    line.source !== 'inbound_shipment';

  return unlockable
    ? '오늘 적치한 것은 물류앱에서 적치를 취소한 뒤 입고를 취소할 수 있어요'
    : null;
}

function cancelEffectText(line: CancelTextLine): string | null {
  const route = receiptLineCancelRoute(line.source);

  if (route === 'inbound_shipment') return null;

  if (route === 'purchase_order') {
    return `재고에서 ${count(line.quantity)}가 빠지고, 발주는 다시 받을 수 있는 상태로 돌아가요.`;
  }

  return `재고에서 ${count(line.quantity)}가 빠져요.`;
}

export function receiptLineCancelText(line: CancelTextLine): ReceiptLineCancelText {
  const name = receiptLineName(line);
  const blocked = cancelBlockedText(line);

  return {
    subject: name ? `${name} ${count(line.quantity)}` : count(line.quantity),
    effect: blocked ? null : cancelEffectText(line),
    blocked,
    hint: cancelHintText(line),
  };
}
