'use client';

import Link from 'next/link';
import type { SalesOrderStatus } from '@/lib/types/dto/orders';
import { usePermissions } from '@/hooks/use-permission';
import { CanOpen } from '@/components/auth/can';
import { openOrderInputWindow } from '@/features/order/input/add-window/add-window';

const LATER_ACTIONS = [
  {
    label: '배정에서 빼기',
    reason: '아직 여기서 할 수 없습니다.',
    destination: '출고 상세에서 배정 상태를 확인하세요.',
  },
  {
    label: '먼저 보내기·순위 바꾸기',
    reason: '셀메이트 우선할당과 같은 작업인지 확인되지 않았습니다.',
    destination: '출고 상세에서 현재 배정 순위를 확인하세요.',
  },
  {
    label: '상자 나누기·합치기',
    reason: '상자와 다른 주문에 미치는 영향을 확인 중입니다.',
    destination: '출고 담당자에게 넘기세요.',
  },
  {
    label: '공급처 직배송',
    reason: '공급처와 상자 상태에 맞는 작업 연결을 확인 중입니다.',
    destination: '출고 담당자에게 넘기세요.',
  },
  {
    label: '출고 되돌리기',
    reason: '상품 취소와 다른 출고 명령입니다.',
    destination: '출고 상세에서 확인하세요.',
  },
  {
    label: '송장 무효',
    reason: '상품 취소와 다른 송장 명령입니다.',
    destination: '상자별 송장 영역에서 확인하세요.',
  },
] as const;

export function OrderActionChoices({
  status,
  hasLines,
  returnHref,
}: {
  status: SalesOrderStatus;
  hasLines: boolean;
  returnHref?: string;
}) {
  const access = usePermissions();
  const missing = [
    !access.permissions.has('order.order.edit') && '주문 편집',
    !access.permissions.has('order.order.cancel') && '주문 취소',
  ].filter((item): item is string => Boolean(item));
  const closed = status === 'cancelled' || status === 'timeout';
  const cancelReason = closed
    ? '이미 닫힌 주문입니다. 반품·교환 진행 내역에서 다음 작업을 확인하세요.'
    : !hasLines
      ? '취소할 상품 줄이 없습니다. 주문 상품을 다시 확인하세요.'
      : access.status !== 'ready'
        ? '권한 확인 뒤 작업을 고를 수 있습니다.'
        : missing.length > 0
          ? `필요한 권한: ${missing.join(', ')}. 권한 있는 주문 담당자에게 넘기세요.`
          : null;
  const recipientMissing = [
    !access.permissions.has('order.order.edit') && '주문 편집',
    !access.permissions.has('fulfillment.shipment.override_recipient') &&
      '수령인 정보 정정',
  ].filter((item): item is string => Boolean(item));
  const recipientReason = closed
    ? '닫힌 주문은 새 수령인 정정을 시작할 수 없습니다. 이전 작업 결과는 확인할 수 있습니다.'
    : access.status !== 'ready'
      ? '권한 확인 뒤 작업을 고를 수 있습니다.'
      : recipientMissing.length > 0
        ? `필요한 권한: ${recipientMissing.join(', ')}. 권한 있는 주문 담당자에게 넘기세요.`
        : null;
  const compositionMissing = [
    !access.permissions.has('order.order.edit') && '주문 편집',
    !access.permissions.has('order.matching.write') && '상품매칭',
  ].filter((item): item is string => Boolean(item));
  const compositionReason = closed
    ? '닫힌 주문은 상품 구성을 바꿀 수 없습니다.'
    : !hasLines
      ? '바꿀 상품 줄이 없습니다.'
      : access.status !== 'ready'
        ? '권한 확인 뒤 작업을 고를 수 있습니다.'
        : compositionMissing.length > 0
          ? `필요한 권한: ${compositionMissing.join(', ')}. 권한 있는 주문 담당자에게 넘기세요.`
          : null;
  const sendExtraMissing = [
    !access.permissions.has('order.order.edit') && '주문 편집',
    !access.permissions.has('order.claim.write') && '추가 발송',
  ].filter((item): item is string => Boolean(item));
  const sendExtraReason = closed
    ? '닫힌 주문은 보낼 것을 더할 수 없습니다.'
    : access.status !== 'ready'
      ? '권한 확인 뒤 작업을 고를 수 있습니다.'
      : sendExtraMissing.length > 0
        ? `필요한 권한: ${sendExtraMissing.join(', ')}. 권한 있는 주문 담당자에게 넘기세요.`
        : null;

  return (
    <section
      aria-label="할 수 있는 일"
      className="rounded-md border border-gray-200 bg-white p-4"
    >
      <h3 className="text-sm font-semibold text-gray-900">할 수 있는 일</h3>
      <p className="mt-1 text-xs text-gray-600">
        한 작업을 고른 뒤 대상과 사유를 정하고 영향 미리보기를 확인하세요.
      </p>
      <ul className="mt-3 grid gap-2 sm:grid-cols-2">
        <li className="rounded-md border border-gray-200 p-2">
          <button
            type="button"
            disabled={cancelReason !== null}
            className="font-medium text-primary underline disabled:cursor-not-allowed disabled:text-gray-500 disabled:no-underline"
            onClick={() =>
              document
                .getElementById('cs-cancel-line')
                ?.scrollIntoView({ block: 'start', behavior: 'smooth' })
            }
          >
            상품 취소하기
          </button>
          <p className="mt-1 text-xs text-gray-600">
            {cancelReason ?? '상품 줄·수량을 고른 뒤 Core 미리보기로 최종 판정'}
          </p>
          {closed && returnHref && (
            <Link
              href={returnHref}
              className="mt-1 block text-xs text-primary underline"
            >
              반품·교환 진행 내역
            </Link>
          )}
        </li>
        <li className="rounded-md border border-gray-200 p-2">
          <button
            type="button"
            disabled={sendExtraReason !== null}
            className="font-medium text-primary underline disabled:cursor-not-allowed disabled:text-gray-500 disabled:no-underline"
            onClick={() =>
              document
                .getElementById('cs-send-extra-line')
                ?.scrollIntoView({ block: 'start', behavior: 'smooth' })
            }
          >
            보낼 것 더하기
          </button>
          <p className="mt-1 text-xs text-gray-600">
            {sendExtraReason ??
              '누락·파손 재발송 / 무료 샘플·서비스. 0원 줄과 새 상자를 만듭니다.'}
          </p>
          <CanOpen
            screen="/order-add-window"
            fallback={
              <p className="mt-1 text-xs text-gray-600">
                유상 상품 추가는 주문 추가 창 권한이 있는 담당자에게 넘기세요.
              </p>
            }
          >
            <button
              type="button"
              className="mt-1 text-xs text-primary underline"
              onClick={openOrderInputWindow}
            >
              유상 상품 추가는 주문 추가 창 열기
            </button>
          </CanOpen>
        </li>
        <li className="rounded-md border border-gray-200 p-2">
          <button
            type="button"
            disabled={compositionReason !== null}
            className="font-medium text-primary underline disabled:cursor-not-allowed disabled:text-gray-500 disabled:no-underline"
            onClick={() =>
              document
                .getElementById('cs-line-composition-line')
                ?.scrollIntoView({ block: 'start', behavior: 'smooth' })
            }
          >
            상품 바꾸기
          </button>
          <p className="mt-1 text-xs text-gray-600">
            {compositionReason ??
              '보낼 SKU 구성을 바꿉니다. 금액 차이는 이 작업에서 정산하지 않음.'}
          </p>
        </li>
        <li className="rounded-md border border-gray-200 p-2">
          <button
            type="button"
            disabled={recipientReason !== null}
            className="font-medium text-primary underline disabled:cursor-not-allowed disabled:text-gray-500 disabled:no-underline"
            onClick={() =>
              document
                .getElementById('cs-recipient-line')
                ?.scrollIntoView({ block: 'start', behavior: 'smooth' })
            }
          >
            받는 분·주소 바꾸기
          </button>
          <p className="mt-1 text-xs text-gray-600">
            {recipientReason ??
              '이 주문의 수정 가능한 상자 전체에 적용 · Core 영향 미리보기로 최종 판정'}
          </p>
        </li>
        {LATER_ACTIONS.map((action) => (
          <li
            key={action.label}
            className="rounded-md border border-gray-200 p-2"
          >
            <button
              type="button"
              disabled
              className="font-medium text-gray-500"
            >
              {action.label}
            </button>
            <p className="mt-1 text-xs text-gray-600">
              {action.reason} {action.destination}
            </p>
          </li>
        ))}
        <li className="rounded-md border border-gray-200 p-2">
          <button
            type="button"
            className="font-medium text-primary underline"
            onClick={() =>
              document
                .getElementById('cs-fulfillment-section')
                ?.scrollIntoView({ block: 'start', behavior: 'smooth' })
            }
          >
            잠깐 멈추기·보류 풀기
          </button>
          <p className="mt-1 text-xs text-gray-600">
            출고 상자를 고른 뒤 영향 범위를 확인하세요.
          </p>
        </li>
        <li className="rounded-md border border-gray-200 p-2">
          {returnHref ? (
            <Link
              href={returnHref}
              className="font-medium text-primary underline"
            >
              반품·교환 확인하기
            </Link>
          ) : (
            <button
              type="button"
              disabled
              className="font-medium text-gray-500"
            >
              반품·교환 확인하기
            </button>
          )}
          <p className="mt-1 text-xs text-gray-600">
            상품 취소와 다른 작업입니다. 반품·교환 화면에서 진행 내역을
            확인하세요.
          </p>
        </li>
      </ul>
    </section>
  );
}
