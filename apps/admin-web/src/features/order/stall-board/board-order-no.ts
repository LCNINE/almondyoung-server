import { formatCustomerOrderNo } from '@/features/order/history/utils/customer-order-no';

export type BoardOrderNoSource = {
  orderNo: string;
  channelOrderId: string;
  orderedAt: string;
};

export function boardOrderNo(order: BoardOrderNoSource): string {
  const displayOrderNo =
    order.orderNo === order.channelOrderId ? null : order.orderNo;

  return formatCustomerOrderNo(
    displayOrderNo,
    order.orderedAt,
    order.channelOrderId
  );
}
