import { Suspense } from 'react';
import RouteGuard from '@/components/layout/route-guard';
import DeliveryMessagesTemplate from '@/features/order/delivery-messages/template';

export default function DeliveryMessagesPage() {
  return (
    <RouteGuard screen="/order/delivery-messages">
      <Suspense fallback={null}>
        <DeliveryMessagesTemplate />
      </Suspense>
    </RouteGuard>
  );
}
