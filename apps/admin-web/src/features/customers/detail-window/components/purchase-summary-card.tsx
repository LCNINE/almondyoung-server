'use client';

import { ShoppingBag } from 'lucide-react';
import { useCan } from '@/hooks/use-permission';
import { useCustomerPurchaseDetail } from '@/lib/services/analytics/customer-purchases';

const won = (value: number) => `${value.toLocaleString('ko-KR')}원`;

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-gray-500">{label}</div>
      <div className="truncate text-sm font-medium tabular-nums text-gray-900">{value}</div>
    </div>
  );
}

/** 회원의 누적 구매 지표 한 줄. 구매 지표 보기 권한이 없으면 그리지 않는다. */
export function PurchaseSummaryCard({ customerId }: { customerId: string }) {
  const can = useCan(['customer.purchase.read']);
  const allowed = can.status === 'ready' && can.allowed;
  const { data, isLoading, isError } = useCustomerPurchaseDetail(customerId, allowed);
  if (!allowed) return null;

  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <div className="mb-3 flex items-center gap-1.5 text-sm font-semibold text-gray-800">
        <ShoppingBag className="size-4 text-indigo-500" />
        구매 요약
        <span className="text-xs font-normal text-gray-400">최초 주문금액 − 환불, 취소 주문 제외</span>
      </div>
      {isLoading ? (
        <div className="text-sm text-gray-400">불러오는 중…</div>
      ) : isError ? (
        <div className="text-sm text-red-500">구매 요약을 불러오지 못했습니다.</div>
      ) : !data ? (
        <div className="text-sm text-gray-400">구매 내역이 없습니다.</div>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <Metric label="순구매액" value={won(data.netAmount)} />
          <Metric label="환불액" value={won(data.refundedAmount)} />
          <Metric label="구매횟수" value={`${data.orderCount}회 (${data.purchaseDays}일)`} />
          <Metric label="객단가" value={won(data.averageOrderValue)} />
          <Metric label="마지막 구매" value={`${data.lastPurchaseOn} · ${data.daysSinceLastPurchase}일 전`} />
          <Metric
            label="재구매 주기"
            value={data.averageRepurchaseCycleDays === null ? '재구매 없음' : `${data.averageRepurchaseCycleDays}일`}
          />
        </div>
      )}
    </section>
  );
}
