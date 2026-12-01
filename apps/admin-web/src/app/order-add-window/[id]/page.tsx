import type { Metadata } from 'next';
import RouteGuard from '@/components/layout/route-guard';
import OrderAddWindow from '@/features/order/input/add-window';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: '주문정보 입력' };

export default async function OrderAddWindowPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ line?: string | string[] }>;
}) {
  const { id } = await params;
  const { line } = await searchParams;
  const lineId = typeof line === 'string' ? line : undefined;

  return (
    <RouteGuard screen="/order-add-window/[id]">
      <OrderAddWindow key={`${id}:${lineId}`} orderId={id} lineId={lineId} />
    </RouteGuard>
  );
}
