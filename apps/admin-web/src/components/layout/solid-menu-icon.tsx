import { cn } from '@/lib/utils/ui';

const CART =
  'M.7 1.5h2.2c.4 0 .7.2.8.6L4 3.5h10.9c.5 0 .9.5.7 1l-1.2 5.2c-.1.4-.4.6-.8.6H5.4l.2 1h7.6v1.5H4.9a.8.8 0 0 1-.8-.6L2.2 3H.7ZM5.9 13a1.25 1.25 0 1 1 0 2.5 1.25 1.25 0 0 1 0-2.5ZM12.4 13a1.25 1.25 0 1 1 0 2.5 1.25 1.25 0 0 1 0-2.5Z';
const BOX =
  'M4 1.5h3.4v4H1l1.3-3.1c.3-.6.9-.9 1.7-.9ZM8.6 1.5H12c.8 0 1.4.3 1.7.9L15 5.5H8.6ZM1 6.7h14V13a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 13Z';
const CUBES =
  'M8 .6l3.5 1.5v4L8 7.6 4.5 6.1v-4ZM5.7 3v2.4l1.7.7V3.7ZM10.3 3v2.4l-1.7.7V3.7ZM4.2 7.4l3.4 1.5v4.5l-3.4 1.5L.8 13.4V8.9ZM2 9.9v2.8l1.6.7v-2.8ZM6.4 9.9v2.8l-1.6.7v-2.8ZM11.8 7.4l3.4 1.5v4.5l-3.4 1.5-3.4-1.5V8.9ZM9.6 9.9v2.8l1.6.7v-2.8ZM14 9.9v2.8l-1.6.7v-2.8Z';
const LINK =
  'M6.7 9.3a3.6 3.6 0 0 1 0-5.1l2-2a3.6 3.6 0 0 1 5.1 5.1l-1.4 1.4a5 5 0 0 0-.3-1.9l.4-.8a1.7 1.7 0 0 0-2.4-2.4l-2 2a1.7 1.7 0 0 0 0 2.4c.2.2.3.2.2.5l-.8.8c-.3.3-.6.2-.8 0ZM9.3 6.7a3.6 3.6 0 0 1 0 5.1l-2 2a3.6 3.6 0 0 1-5.1-5.1l1.4-1.4c0 .7.1 1.3.3 1.9l-.4.8a1.7 1.7 0 0 0 2.4 2.4l2-2a1.7 1.7 0 0 0 0-2.4c-.2-.2-.3-.2-.2-.5l.8-.8c.3-.3.6-.2.8 0Z';

// 16x16 안에 그린 속이 찬 아이콘. 겹친 안쪽 모양은 구멍이 된다.
const PATHS: Readonly<Record<string, string>> = {
  'order-shipment': CART,
  'customer-service':
    'M8 1.5a7 7 0 0 0-7 7V13a1.5 1.5 0 0 0 1.5 1.5H5v-6H2.7a5.3 5.3 0 0 1 10.6 0H11v6h2.5A1.5 1.5 0 0 0 15 13V8.5a7 7 0 0 0-7-7Z',
  'product-management': BOX,
  'inventory-product': CUBES,
  'account-management':
    'M5.5 2a2.8 2.8 0 1 1 0 5.6 2.8 2.8 0 0 1 0-5.6ZM0 14v-1.6a3.9 3.9 0 0 1 3.9-3.9h3.2a3.9 3.9 0 0 1 3.9 3.9V14ZM11.7 3.4a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4ZM10.6 8.8h1.9A3.5 3.5 0 0 1 16 12.3V14h-3.7v-1.6a5 5 0 0 0-1.7-3.6Z',
  'sales-statistics':
    'M1 2h1.8v10.2H15V14H1ZM4.4 7h2v4.2h-2ZM8 3.6h2v7.6H8ZM11.6 5.6h2v5.6h-2Z',
  'order-history':
    'M2.5 2h11A1.5 1.5 0 0 1 15 3.5v9a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 12.5v-9A1.5 1.5 0 0 1 2.5 2ZM3 5.4v2.2h4V5.4ZM9 5.4v2.2h4V5.4ZM3 9.6v2.2h4V9.6ZM9 9.6v2.2h4V9.6Z',
  'order-input': `${CART}M9.1 4.6h1.3V6h1.4v1.3h-1.4v1.4H9.1V7.3H7.7V6h1.4Z`,
  matching: LINK,
  consolidation: CUBES,
  'delivery-messages':
    'M5.5 1.8a3 3 0 1 1 0 6 3 3 0 0 1 0-6ZM.2 14v-1.4a3.9 3.9 0 0 1 3.9-3.9h2.8a3.9 3.9 0 0 1 3.9 3.9V14ZM10 7.1l1.1-1.1 1.3 1.3 2.5-2.6L16 5.8l-3.6 3.7Z',
  'waybill-issue':
    'M6.5 1h3v4.8h3L8 10.4 3.5 5.8h3ZM1.5 10.4h3.4L8 13.2l3.1-2.8h3.4c.3 0 .5.2.5.5v3.6c0 .3-.2.5-.5.5h-13a.5.5 0 0 1-.5-.5v-3.6c0-.3.2-.5.5-.5ZM12 12.5v1.2h1.3v-1.2Z',
  'outbound-batches':
    'M6 2a2 2 0 0 1 4 0h2.5A1.5 1.5 0 0 1 14 3.5v11a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 14.5v-11A1.5 1.5 0 0 1 3.5 2ZM8 1.4a.7.7 0 1 0 0 1.4.7.7 0 0 0 0-1.4ZM4.5 9.3l1.2-1.2 1.5 1.5 3.1-3.1 1.2 1.2-4.3 4.3Z',
  'delivery-check': BOX,
  fulfillments:
    'M6.5.8a5.7 5.7 0 0 1 4.6 9l4 4-1.4 1.4-4-4A5.7 5.7 0 1 1 6.5.8ZM6.5 2.9a3.6 3.6 0 1 0 0 7.2 3.6 3.6 0 0 0 0-7.2Z',
  'stall-board':
    'M8 1.8a8 8 0 0 1 6.9 12 1 1 0 0 1-.9.5H2a1 1 0 0 1-.9-.5A8 8 0 0 1 8 1.8ZM10.6 4.8l-2.1 4.8a1.7 1.7 0 1 0 1.2.5l2-4.8Z',
  'print-orders':
    'M4 1h8v4H4ZM2 6h12a2 2 0 0 1 2 2v4.2h-2.6V10H2.6v2.2H0V8a2 2 0 0 1 2-2ZM4 11.2h8V15H4Z',
  'event-failures':
    'M8 1c.5 0 .9.3 1.2.7l6.3 11c.5 1-.1 2.3-1.2 2.3H1.7C.6 15 0 13.7.5 12.7l6.3-11C7.1 1.3 7.5 1 8 1ZM7.1 5.5l.3 4.5h1.2l.3-4.5ZM8 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z',
};

export function hasSolidMenuIcon(id: string): boolean {
  return id in PATHS;
}

export function SolidMenuIcon({
  id,
  className,
}: {
  id: string;
  className?: string;
}) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 16 16"
      fill="currentColor"
      fillRule="evenodd"
      className={cn('shrink-0', className)}
    >
      <path d={PATHS[id]} />
    </svg>
  );
}
