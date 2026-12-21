import type { Metadata } from 'next';
import RouteGuard from '@/components/layout/route-guard';
import { LabelQueuePage } from '@/features/inventory/label-queue/components/label-queue-page';

export const metadata: Metadata = { title: '바코드 인쇄대기 목록' };

export default async function InventoryLabelQueuePage({
  searchParams,
}: {
  searchParams: Promise<{ warehouseId?: string | string[] }>;
}) {
  const { warehouseId } = await searchParams;

  return (
    <RouteGuard screen="/inventory/label-queue">
      <LabelQueuePage initialWarehouseId={typeof warehouseId === 'string' ? warehouseId : undefined} />
    </RouteGuard>
  );
}
