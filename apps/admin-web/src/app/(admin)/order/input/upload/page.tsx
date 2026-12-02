import RouteGuard from '@/components/layout/route-guard';
import OrderUploadTemplate from '@/features/order/input/upload';

export default async function OrderUploadPage({
  searchParams,
}: {
  searchParams: Promise<{ vendor?: string | string[] }>;
}) {
  const { vendor } = await searchParams;
  const vendorId = typeof vendor === 'string' ? vendor : '';

  return (
    <RouteGuard screen="/order/input/upload">
      <OrderUploadTemplate key={vendorId} initialVendorId={vendorId} />
    </RouteGuard>
  );
}
