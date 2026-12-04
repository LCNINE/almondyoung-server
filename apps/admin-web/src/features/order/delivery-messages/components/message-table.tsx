import Link from 'next/link';
import { kstToday } from '@/features/order/matching/lib/date-key';
import type { DeliveryMessagePage } from '@/lib/api/domains/orders/delivery-messages.client';
import { siteLabel } from '@/lib/api/domains/sales-channel/vocabulary';
import { cn } from '@/lib/utils/ui';
import { readableOrderNo } from '@/lib/utils/order-no';
import { HighlightText } from './highlight-text';

const COLUMNS = [
  '주문일자',
  '판매처',
  '주문번호',
  '주문자/수령자',
  '상품',
  '수량',
  '상세요구사항',
];

const CELL =
  'border-r border-[#cecece] px-1 py-3 align-middle whitespace-nowrap last:border-r-0 max-md:border-r-0 max-md:p-0 max-md:whitespace-normal';
const LABELED =
  'max-md:flex max-md:justify-between max-md:gap-3 max-md:text-right max-md:before:shrink-0 max-md:before:text-muted-foreground max-md:before:content-[attr(data-l)]';
const CENTER = cn(CELL, LABELED, 'text-center');
const WRAP = 'min-w-40 whitespace-normal break-words px-2.5';

export function MessageTable({ data }: { data: DeliveryMessagePage }) {
  return (
    <table className="w-full border-collapse text-[12px] max-md:block">
      <thead className="max-md:sr-only">
        <tr>
          {COLUMNS.map((column) => (
            <th
              key={column}
              className="h-[30px] border-t-2 border-r border-b-2 border-t-[#066d9b] border-r-[#cecece] border-b-[#b2b2b2] bg-[#f8f8f8] p-1.5 text-center font-bold whitespace-nowrap last:border-r-0"
            >
              {column}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="max-md:block">
        {data.items.map((item) => (
          <tr
            key={item.salesOrderId}
            className="border-[#dbdbdb] not-first:border-t hover:bg-[#ffeeee] max-md:grid max-md:gap-1.5 max-md:px-3.5 max-md:py-3"
          >
            <td data-l="주문일자" className={CENTER}>
              {kstToday(new Date(item.orderDate))}
            </td>
            <td data-l="판매처" className={CENTER}>
              {siteLabel(item.salesChannel)}
            </td>
            <td data-l="주문번호" className={cn(CENTER, 'max-md:items-center')}>
              <Link
                href={`/order/history?orderNo=${encodeURIComponent(item.orderNo)}`}
                title={item.orderNo}
                className="inline-flex items-center text-[#025497] max-md:min-h-10"
              >
                #{readableOrderNo(item.orderNo)}
              </Link>
            </td>
            <td data-l="주문자/수령자" className={CENTER}>
              {`${item.customerName ?? '-'} / ${item.recipientName ?? '-'}`}
            </td>
            <td data-l="상품" className={cn(CELL, LABELED, WRAP)}>
              {item.firstProductName ?? '-'}
              {item.productCount > 1 ? ` 외 ${item.productCount - 1}종` : ''}
            </td>
            <td data-l="수량" className={CENTER}>
              {item.totalQty}
            </td>
            <td className={cn(CELL, WRAP)}>
              <HighlightText text={item.note} phrases={data.highlightPhrases} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
