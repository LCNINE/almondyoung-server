import RouteGuard from '@/components/layout/route-guard';
import CustomerPurchaseListTemplate from '@/features/customer-purchases/template';

/** 정상 회원 중 구매 고객의 누적 구매·환불·재구매 지표. */
export default function CustomerPurchasesPage() {
  return (
    <RouteGuard screen="/account/customer-purchases">
      <div className="flex w-full max-w-[1600px] flex-col gap-y-2 p-3">
        <CustomerPurchaseListTemplate />
      </div>
    </RouteGuard>
  );
}
