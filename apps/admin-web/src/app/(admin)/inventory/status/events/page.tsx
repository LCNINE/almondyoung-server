import RouteGuard from '@/components/layout/route-guard';
import { StockEvents } from '@/features/inventory/status/components/events';

export default function InventoryStockEventsPage() {
  return (
    <RouteGuard screen="/inventory/status/events">
      <div className="flex w-full max-w-[1600px] flex-col gap-y-2 p-3">
        <StockEvents />
      </div>
    </RouteGuard>
  );
}
