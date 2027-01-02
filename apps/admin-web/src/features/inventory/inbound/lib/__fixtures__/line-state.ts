import type { InboundLineStateDto } from '@/lib/types/dto/inventory';

/** 손대지 않은 직접 입고 3개 */
export const lineStateOf = (
  over: Partial<InboundLineStateDto> = {}
): InboundLineStateDto => ({
  lineId: 'l-1',
  source: 'direct',
  quantity: 3,
  putawayFromOriginQty: 0,
  returnedQty: 0,
  canceledQty: 0,
  canCancel: true,
  cancelBlockReason: null,
  cancelableQty: 3,
  returnableQty: 3,
  cancelReservations: null,
  ...over,
});
