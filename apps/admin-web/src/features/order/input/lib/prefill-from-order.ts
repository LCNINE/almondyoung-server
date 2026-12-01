import type { SalesOrderDto } from '@/lib/types/dto/orders';
import { isUuid } from './manual-order';

export type OrderPrefill = {
  customerId?: string;
  buyer: { name: string; phone: string; email: string };
  recipient: {
    name: string;
    phone: string;
    zip: string;
    addr1: string;
    addr2: string;
    msg: string;
    customsCode: string;
  };
  orderNo: string;
  salesChannel: string;
  /** 누른 줄. 못 찾으면 없음 */
  line?: OrderPrefillLine;
};

export type OrderPrefillLine = {
  variantId: string;
  name: string;
  quantity: number;
  amount: number | null;
};

const text = (source: unknown, key: string): string => {
  if (typeof source !== 'object' || source === null) {
    return '';
  }

  const value: unknown = Reflect.get(source, key);

  return typeof value === 'string' ? value : '';
};

function addressOf(raw: unknown): unknown {
  if (typeof raw !== 'string') {
    return raw;
  }

  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function prefillOf(order: SalesOrderDto, lineId?: string): OrderPrefill {
  const address = addressOf(order.shippingAddress);
  const line = order.lines?.find((l) => l.id !== undefined && l.id === lineId);

  return {
    customerId:
      order.customerId && isUuid(order.customerId)
        ? order.customerId
        : undefined,
    buyer: {
      name: order.customerName ?? '',
      phone: order.customerPhone ?? '',
      email: order.customerEmail ?? '',
    },
    recipient: {
      name: text(address, 'recipientName'),
      phone: text(address, 'phone'),
      zip: text(address, 'postalCode'),
      addr1: text(address, 'roadAddress'),
      addr2: text(address, 'detailAddress'),
      msg: text(address, 'deliveryNote'),
      customsCode: text(address, 'personalCustomsCode'),
    },
    orderNo: order.displayOrderNo ?? order.channelOrderId,
    salesChannel: String(order.salesChannel),
    ...(line
      ? {
          line: {
            variantId: line.variantId,
            name: line.productName ?? '',
            quantity: Number(line.quantity),
            amount:
              line.totalPrice ??
              (line.unitPrice != null
                ? line.unitPrice * Number(line.quantity)
                : null),
          },
        }
      : {}),
  };
}
