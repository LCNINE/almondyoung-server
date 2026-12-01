import RouteGuard from '@/components/layout/route-guard';
import ConsignmentWaybillsTemplate from '@/features/order/consignment-waybills/template';

export default function ConsignmentWaybillsPage() {
  return (
    <RouteGuard screen="/order/consignment-waybills">
      <ConsignmentWaybillsTemplate />
    </RouteGuard>
  );
}
