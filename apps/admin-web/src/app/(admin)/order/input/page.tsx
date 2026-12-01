import RouteGuard from '@/components/layout/route-guard';
import OrderInputTemplate from '@/features/order/input/vendors';

export default function OrderInputPage() {
  return (
    <RouteGuard screen="/order/input">
      <OrderInputTemplate />
    </RouteGuard>
  );
}
