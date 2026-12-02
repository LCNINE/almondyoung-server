import RouteGuard from '@/components/layout/route-guard';
import OrderInputRoundsTemplate from '@/features/order/input/rounds';

export default function OrderInputRoundsPage() {
  return (
    <RouteGuard screen="/order/input/rounds">
      <OrderInputRoundsTemplate />
    </RouteGuard>
  );
}
