'use client';

import Link from 'next/link';
import type { SalesOrderStatus } from '@/lib/types/dto/orders';
import { usePermissions } from '@/hooks/use-permission';
import { CanOpen } from '@/components/auth/can';
import { openOrderInputWindow } from '@/features/order/input/add-window/add-window';

const FULFILLMENT_ACTIONS = [
  {
    label: '재고 배정 순위 바꾸기',
    description:
      '출고 상자에서 우선·보통·후순위·배정 보류를 고른 뒤 다른 주문의 재고 영향도 미리 확인합니다. 실제 발송은 별도입니다.',
    next: '«순위 바꾸기»는 상자 상세가 아닌 상담 출고 구역의 단추입니다. 배정 보류는 발송 보류·배정 제외와 다릅니다. 작성 중인 창고 상자가 없으면 메뉴가 보이지 않습니다. 단추가 안 보이면 권한도 확인해 주세요.',
  },
  {
    label: '상자 나누기·합치기',
    description:
      '출고 구역에서 상자 상세를 열고 «분할» 또는 «묶음»을 누르세요.',
    next: '이미 나간 상자는 나눌 수 없습니다.',
  },
  {
    label: '공급처 직배송',
    description: '출고 구역에서 상자 상세를 열고 «공급처 직배송»을 누르세요.',
    next: '작성 중인 창고 상자에서 보입니다. 이미 맡긴 상자는 «송장 넣기·창고로 되돌리기»를 누르세요.',
  },
  {
    label: '출고 되돌리기',
    description: '출고 구역에서 상자 상세를 열고 «출고 되돌리기»를 누르세요.',
    next: '발송 기록이 없으면 단추가 보이지 않습니다.',
  },
  {
    label: '송장 무효',
    description: '출고 구역에서 상자 상세의 «무효화»를 누르세요.',
    next: '이미 나간 상자는 출고 되돌리기가 먼저 필요합니다.',
  },
] as const;

export type OrderWorkAction =
  | 'cancel'
  | 'recipient'
  | 'line_composition'
  | 'send_extra';

function scrollToFulfillment() {
  document
    .getElementById('cs-fulfillment-section')
    ?.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

export function OrderActionChoices({
  status,
  hasLines,
  returnHref,
  onSelect,
  pendingActions = [],
}: {
  status: SalesOrderStatus;
  hasLines: boolean;
  returnHref?: string;
  onSelect?: (action: OrderWorkAction, opener: HTMLButtonElement) => void;
  pendingActions?: readonly OrderWorkAction[];
}) {
  const access = usePermissions();
  const fulfillmentMissing = [
    !access.permissions.has('fulfillment.order.read') && '출고 현황 조회',
    !access.permissions.has('fulfillment.shipment.read') && '출고 작업 조회',
  ].filter((item): item is string => Boolean(item));
  const fulfillmentReason =
    access.status !== 'ready'
      ? '권한 확인 뒤 출고 작업을 고를 수 있습니다.'
      : fulfillmentMissing.length > 0
        ? `필요한 권한: ${fulfillmentMissing.join(', ')}. 권한 있는 출고 담당자에게 넘기세요.`
        : null;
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
            onClick={(event) => onSelect?.('cancel', event.currentTarget)}
          >
            상품 취소하기
          </button>
          <p className="mt-1 text-xs text-gray-600">
            {cancelReason ?? '상품 줄·수량을 고른 뒤 Core 미리보기로 최종 판정'}
          </p>
          {pendingActions.includes('cancel') && (
            <p role="status">취소 결과 확인 필요</p>
          )}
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
            onClick={(event) => onSelect?.('send_extra', event.currentTarget)}
          >
            보낼 것 더하기
          </button>
          <p className="mt-1 text-xs text-gray-600">
            {sendExtraReason ??
              '누락·파손 재발송 / 무료 샘플·서비스. 0원 줄과 새 상자를 만듭니다.'}
          </p>
          {pendingActions.includes('send_extra') && (
            <p role="status">더 보내기 결과 확인 필요</p>
          )}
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
            onClick={(event) =>
              onSelect?.('line_composition', event.currentTarget)
            }
          >
            상품 바꾸기
          </button>
          <p className="mt-1 text-xs text-gray-600">
            {compositionReason ??
              '보낼 SKU 구성을 바꿉니다. 금액 차이는 이 작업에서 정산하지 않음.'}
          </p>
          {pendingActions.includes('line_composition') && (
            <p role="status">상품 변경 결과 확인 필요</p>
          )}
        </li>
        <li className="rounded-md border border-gray-200 p-2">
          <button
            type="button"
            disabled={recipientReason !== null}
            className="font-medium text-primary underline disabled:cursor-not-allowed disabled:text-gray-500 disabled:no-underline"
            onClick={(event) => onSelect?.('recipient', event.currentTarget)}
          >
            받는 분·주소 바꾸기
          </button>
          <p className="mt-1 text-xs text-gray-600">
            {recipientReason ??
              '이 주문의 수정 가능한 상자 전체에 적용 · Core 영향 미리보기로 최종 판정'}
          </p>
          {pendingActions.includes('recipient') && (
            <p role="status">수령인 변경 결과 확인 필요</p>
          )}
        </li>
        <li className="rounded-md border border-gray-200 p-2">
          <button type="button" disabled className="font-medium text-gray-500">
            배정에서 빼기
          </button>
          <p className="mt-1 text-xs text-gray-600">
            아직 연결된 화면이 없습니다. 출고 상세에서 현재 배정 상태를
            확인하세요.
          </p>
        </li>
        {FULFILLMENT_ACTIONS.map((action) => (
          <li
            key={action.label}
            className="rounded-md border border-gray-200 p-2"
          >
            <button
              type="button"
              disabled={fulfillmentReason !== null}
              className="font-medium text-primary underline disabled:cursor-not-allowed disabled:text-gray-500 disabled:no-underline"
              onClick={scrollToFulfillment}
            >
              {action.label}
            </button>
            <p className="mt-1 text-xs text-gray-600">
              {fulfillmentReason ?? action.description}
            </p>
            {!fulfillmentReason && (
              <p className="mt-1 text-xs text-gray-600">{action.next}</p>
            )}
          </li>
        ))}
        <li className="rounded-md border border-gray-200 p-2">
          <button
            type="button"
            disabled={fulfillmentReason !== null}
            className="font-medium text-primary underline disabled:cursor-not-allowed disabled:text-gray-500 disabled:no-underline"
            onClick={scrollToFulfillment}
          >
            잠깐 멈추기·보류 풀기
          </button>
          <p className="mt-1 text-xs text-gray-600">
            {fulfillmentReason ?? '출고 상자를 고른 뒤 영향 범위를 확인하세요.'}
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
      <p className="mt-3 text-xs text-gray-600">
        상자 상세에 단추가 없으면 상자 상태나 처리 권한 때문일 수 있습니다. 권한
        있는 출고 담당자에게 넘기세요.
      </p>
    </section>
  );
}
