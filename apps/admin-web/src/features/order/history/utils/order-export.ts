import * as XLSX from 'xlsx';
import type { SalesOrderExportRow } from '@/lib/api/domains/orders/sales-order-exports.client';
import {
  shipmentPhaseLabel,
  toShipmentPhase,
} from '@/lib/api/domains/orders/shipment-phase.shape';
import { formatCustomerOrderNo } from './customer-order-no';

const CHANNEL_LABEL: Record<string, string> = {
  medusa: '자사몰',
  naver: '네이버 스마트스토어',
  coupang: '쿠팡',
  '3pl': '수기·기타',
};

const kstDate = (iso: string) =>
  new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });

const COLUMNS: [
  header: string,
  cell: (row: SalesOrderExportRow) => string | number | null,
][] = [
  ['주문일자', (r) => kstDate(r.orderDate)],
  ['판매처', (r) => CHANNEL_LABEL[r.salesChannel] ?? r.salesChannel],
  [
    '주문번호',
    (r) =>
      formatCustomerOrderNo(r.displayOrderNo, r.orderDate, r.channelOrderId),
  ],
  ['출고단계', (r) => shipmentPhaseLabel(toShipmentPhase(r.shipmentPhase))],
  ['상품', (r) => r.productName],
  ['수량', (r) => r.quantity],
  ['단가', (r) => r.unitPrice],
  ['금액', (r) => r.totalPrice],
  ['주문합계', (r) => r.orderTotalAmount],
  ['배송비', (r) => r.shippingFee],
  ['주문자', (r) => r.customerName],
  ['수령자', (r) => r.recipientName],
  ['연락처', (r) => r.phone],
  ['우편번호', (r) => r.postalCode],
  ['주소', (r) => r.roadAddress],
  ['상세주소', (r) => r.detailAddress],
  ['배송메시지', (r) => r.deliveryNote],
  ['택배사', (r) => r.carrier],
  ['송장번호', (r) => r.trackingNos],
  ['메모', (r) => r.memo],
];

/** 글자 칸은 문자열 셀로 넣는다. 전화·송장의 앞자리 0 이 사라지거나 수식으로 읽히지 않게 */
export function buildOrderWorkbook(rows: SalesOrderExportRow[]): XLSX.WorkBook {
  const header = COLUMNS.map(([name]) => name);
  const body = rows.map((row) => COLUMNS.map(([, cell]) => cell(row) ?? ''));
  const sheet = XLSX.utils.aoa_to_sheet([header, ...body]);
  sheet['!cols'] = header.map((name) => ({
    wch:
      name === '상품' || name === '주소'
        ? 34
        : Math.max(10, name.length * 2 + 2),
  }));
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, '주문내역');

  return workbook;
}

export function saveOrderWorkbook(
  rows: SalesOrderExportRow[],
  today: string
): void {
  XLSX.writeFile(buildOrderWorkbook(rows), `주문내역_${today}.xlsx`);
}
