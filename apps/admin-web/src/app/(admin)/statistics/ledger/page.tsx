import RouteGuard from '@/components/layout/route-guard';
import CustomerLedgerTemplate from '@/features/customer-ledger/template';

export default function StatisticsLedgerPage() {
  return (
    <RouteGuard screen="/statistics/ledger">
      <div className="flex w-full max-w-[1600px] flex-col gap-y-2 p-3">
        <CustomerLedgerTemplate />
      </div>
    </RouteGuard>
  );
}
