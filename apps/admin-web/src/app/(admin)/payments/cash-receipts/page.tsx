import RouteGuard from '@/components/layout/route-guard';
import { CashReceiptAttention } from './cash-receipt-attention';

export default function CashReceiptsPage() {
  return (
    <RouteGuard screen="/payments/cash-receipts">
      <div className="flex w-full max-w-[1600px] flex-col gap-y-2 p-3">
        <CashReceiptAttention />
      </div>
    </RouteGuard>
  );
}
