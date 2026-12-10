import { formatCustomerOrderNo } from '@/features/order/history/utils/customer-order-no';

export type BoardOrderNoSource = {
  displayOrderNo?: string | null;
  channelOrderId: string;
  orderedAt: string;
};

export function boardOrderNo(order: BoardOrderNoSource): string {
  return formatCustomerOrderNo(
    order.displayOrderNo ?? null,
    order.orderedAt,
    order.channelOrderId
  );
}
