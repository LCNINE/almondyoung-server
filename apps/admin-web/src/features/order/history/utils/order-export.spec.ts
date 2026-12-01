import * as XLSX from 'xlsx';
import type { SalesOrderExportRow } from '@/lib/api/domains/orders/sales-order-exports.client';
import { buildOrderWorkbook } from './order-export';

const row: SalesOrderExportRow = {
  salesOrderId: 'o',
  salesOrderLineId: 'l',
  orderDate: '2026-11-30T16:00:00.000Z',
  salesChannel: 'medusa',
  orderNo: '1',
  channelOrderId: 'order_1',
  displayOrderNo: '7846',
  status: 'confirmed',
  shipmentPhase: 'preparing',
  customerName: '홍예시',
  recipientName: '홍예시',
  phone: '01000000000',
  postalCode: '01234',
  roadAddress: '예시로 1',
  detailAddress: '=1+1',
  deliveryNote: null,
  productName: '상품',
  variantId: 'v',
  quantity: 2,
  unitPrice: 100,
  totalPrice: 200,
  orderTotalAmount: 200,
  shippingFee: 0,
  memo: null,
  trackingNos: '0012345',
  carrier: 'HANJIN',
};

describe('buildOrderWorkbook', () => {
  it('한국 날짜, 앞자리 0, 수식처럼 보이는 글자를 그대로 둔다', () => {
    const sheet = buildOrderWorkbook([row]).Sheets['주문내역'];
    const [record] = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet);

    expect(record).toMatchObject({
      주문일자: '2026-12-01',
      판매처: '자사몰',
      연락처: '01000000000',
      우편번호: '01234',
      송장번호: '0012345',
      상세주소: '=1+1',
      수량: 2,
    });
    expect(Object.values(sheet).some((cell) => cell?.f)).toBe(false);
  });
});
