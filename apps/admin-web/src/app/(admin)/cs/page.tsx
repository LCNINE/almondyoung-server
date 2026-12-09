import { Suspense } from 'react';
import RouteGuard from '@/components/layout/route-guard';
import CSManagementClient from './management/cs-management.client';

// /cs?orderId=<판매주문 내부 ID>&orderNo=<채널 주문번호>
// 기존 주문 이력 링크와 북마크도 같은 CS 작업대를 연다.
export default function CsPage() {
  return (
    <RouteGuard screen="/cs">
      <Suspense
        fallback={<div className="p-4 text-sm text-gray-500">불러오는 중…</div>}
      >
        <CSManagementClient />
      </Suspense>
    </RouteGuard>
  );
}
