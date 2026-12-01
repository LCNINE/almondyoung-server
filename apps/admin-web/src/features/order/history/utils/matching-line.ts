import type { OrderLineDto } from '@/lib/types/dto/matching';
import type { WorkRow } from './work-rows';

/** 목록 줄을 매칭 창이 받는 모양으로 */
export function matchingLineOf(row: WorkRow): OrderLineDto {
  const { workLine } = row;

  return {
    id: row.lineId,
    variantId: row.variantId,
    productName: row.productName,
    quantity: row.quantity,
    unitPrice: row.unitPrice,
    totalPrice: row.totalPrice,
    salesOrderId: row.orderId,
    channelOrderId: row.channelOrderId,
    salesChannel: row.channel,
    customerName: row.customerName,
    customerPhone: row.phone,
    orderDate: row.orderDate,
    matchingId: workLine?.matchingId ?? undefined,
    matchingStatus: workLine?.matchingStatus ?? undefined,
    matchingStrategy: workLine?.matchingStrategy ?? undefined,
    matchedSkus: workLine?.matchedSkus ?? [],
    compositionSource: workLine?.compositionSource ?? undefined,
    composition: workLine?.composition ?? [],
  };
}
