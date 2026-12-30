'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useCan } from '@/hooks/use-permission';
import { useOrderWorkView } from '@/lib/services/orders/order-work-view';
import { formatCustomerOrderNo } from '@/features/order/history/utils/customer-order-no';
import { parseServerError } from '@/lib/api/server-error';
import { csShipmentPhaseText } from './cs-shipment-phase';
import { readRelatedOrders, type RelatedOrder } from './related-orders.client';

/** 한 쪽(최대 10건)씩 셀메이트 송장을 함께 읽는다 */
function RelatedOrderRows({ orders }: { orders: RelatedOrder[] }) {
  const work = useOrderWorkView(
    orders
      .filter((order) => order.phase === 'preparing')
      .map((order) => order.salesOrderId)
  );
  const unreadOf = (salesOrderId: string) =>
    work.works.has(salesOrderId)
      ? null
      : work.failed
        ? '조회 실패'
        : work.ready
          ? '확인 불가'
          : '확인 중';

  return (
    <>
      {orders.map((order) => (
        <li
          key={order.salesOrderId}
          className="rounded border border-gray-200 p-2 text-sm"
        >
          <Link
            href={`?orderId=${encodeURIComponent(order.salesOrderId)}`}
            className="font-medium text-primary underline focus-visible:ring-2 focus-visible:ring-primary"
          >
            {formatCustomerOrderNo(
              order.displayOrderNo,
              order.orderedAt,
              order.channelOrderId
            )}
          </Link>
          <span className="ml-2 text-gray-600">
            {new Date(order.orderedAt).toLocaleDateString('ko-KR', {
              timeZone: 'Asia/Seoul',
            })}
            {' · '}
            {csShipmentPhaseText(
              order.phase,
              work.works.get(order.salesOrderId)?.uploadedWaybills?.length ?? 0,
              unreadOf(order.salesOrderId)
            )}
          </span>
          <span className="block text-xs text-gray-600">
            {order.matchedBy === 'customer'
              ? '회원이 같음'
              : '주문자 연락처가 같음'}
            {order.sameAddress ? ' · 같은 배송지' : ''}
          </span>
        </li>
      ))}
    </>
  );
}

export function RelatedOrders({ salesOrderId }: { salesOrderId: string }) {
  const permission = useCan(['order.order.read']);
  const allowed = permission.status === 'ready' && permission.allowed;
  const related = useInfiniteQuery({
    queryKey: ['cs', 'related-orders', salesOrderId],
    queryFn: ({ pageParam }) => readRelatedOrders(salesOrderId, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    enabled: allowed,
    retry: false,
  });
  const pages = related.data?.pages ?? [];
  const orders = pages.flatMap((page) => page.items);
  const reason = pages[0]?.phoneMatchUnavailable;
  const status = related.error ? parseServerError(related.error).status : null;

  return (
    <section
      aria-label="같은 고객의 다른 주문"
      className="min-w-0 rounded-md border border-gray-200 bg-white p-4"
    >
      <h2 className="text-base font-semibold text-gray-900">
        같은 고객의 다른 주문
      </h2>
      <p className="mt-1 text-xs text-gray-600">
        회원 또는 주문자 연락처가 같은 주문입니다. 연락처만 같은 경우 동일인인지
        확인해 주세요.
      </p>

      {permission.status === 'loading' && (
        <p className="mt-3 text-sm text-gray-600">주문 조회 권한 확인 중…</p>
      )}
      {permission.status === 'error' && (
        <p role="alert" className="mt-3 text-sm text-red-700">
          주문 조회 권한을 확인하지 못했습니다.
        </p>
      )}
      {permission.status === 'ready' && !permission.allowed && (
        <p role="alert" className="mt-3 text-sm text-red-700">
          다른 주문을 보려면 주문 조회 권한이 필요합니다.
        </p>
      )}

      {allowed && related.isPending && (
        <p className="mt-3 text-sm text-gray-600">다른 주문을 불러오는 중…</p>
      )}
      {allowed && related.isError && (
        <p role="alert" className="mt-3 text-sm text-red-700">
          {status === 403
            ? '다른 주문을 보려면 주문 조회 권한이 필요합니다.'
            : '다른 주문을 읽지 못했습니다.'}{' '}
          <button
            type="button"
            className="underline"
            onClick={() => void related.refetch()}
          >
            다시 읽기
          </button>
        </p>
      )}

      {allowed && pages.length > 0 && (
        <>
          {reason === 'masked' && (
            <p className="mt-3 text-xs text-amber-800">
              이 주문의 연락처는 안심번호(050)이거나 일부가 가려져 있어 연락처로
              다른 주문을 찾지 못합니다. 회원이 같은 주문은 계속 표시합니다.
            </p>
          )}
          {reason === 'unavailable' && (
            <p className="mt-3 text-xs text-amber-800">
              이 주문의 주문자 연락처가 없거나 비교할 수 없어 연락처로 찾지
              못합니다. 회원이 같은 주문은 계속 표시합니다.
            </p>
          )}
          {orders.length === 0 ? (
            <p className="mt-3 text-sm text-gray-600">
              현재 기준으로 확인된 다른 주문이 없습니다.
            </p>
          ) : (
            <ul className="mt-3 max-h-64 space-y-2 overflow-y-auto">
              {pages.map((page) => (
                <RelatedOrderRows
                  key={page.items[0]?.salesOrderId ?? 'empty'}
                  orders={page.items}
                />
              ))}
            </ul>
          )}

          {related.hasNextPage && (
            <button
              type="button"
              className="mt-3 text-sm text-primary underline disabled:text-gray-500"
              disabled={related.isFetchingNextPage}
              onClick={() => void related.fetchNextPage()}
            >
              {related.isFetchingNextPage ? '더 읽는 중…' : '더 보기'}
            </button>
          )}
        </>
      )}
    </section>
  );
}
