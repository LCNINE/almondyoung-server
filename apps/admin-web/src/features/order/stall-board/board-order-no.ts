import { formatCustomerOrderNo } from '@/features/order/history/utils/customer-order-no';
import { readableOrderNo } from '@/lib/utils/order-no';

export type BoardOrderNoSource = {
  orderNo?: string;
  displayOrderNo?: string | null;
  channelOrderId: string;
  orderedAt: string;
};

export function boardOrderNo(order: BoardOrderNoSource): string {
  const displayOrderNo =
    order.displayOrderNo === undefined
      ? inferDisplayOrderNo(order)
      : order.displayOrderNo;

  return readableOrderNo(
    formatCustomerOrderNo(displayOrderNo, order.orderedAt, order.channelOrderId)
  );
}

function inferDisplayOrderNo(order: BoardOrderNoSource): string | null {
  return order.orderNo && order.orderNo !== order.channelOrderId
    ? order.orderNo
    : null;
}
