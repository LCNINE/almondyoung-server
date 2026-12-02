import type { Metadata } from 'next';
import RouteGuard from '@/components/layout/route-guard';
import { OrderInputWindow } from '@/features/order/input/add-window';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: '개별주문입력' };

export default function OrderInputWindowPage() {
  return (
    <RouteGuard screen="/order-add-window">
      <OrderInputWindow />
    </RouteGuard>
  );
}
