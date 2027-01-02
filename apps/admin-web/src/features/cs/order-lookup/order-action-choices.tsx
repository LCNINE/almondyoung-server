'use client';

import Link from 'next/link';
import type { SalesOrderStatus } from '@/lib/types/dto/orders';
import { usePermissions } from '@/hooks/use-permission';
import { CanOpen } from '@/components/auth/can';
import { openOrderInputWindow } from '@/features/order/input/add-window/add-window';
import type {
  OrderActionReadinessView,
  OrderReadinessAction,
} from './order-action-readiness.client';
import { readinessReason } from './order-action-readiness-copy';
import {
  ReturnRequestChoice,
  type ReturnRequestTarget,
} from './return-request-choice';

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
  returnTarget,
  onSelect,
  pendingActions = [],
  readiness,
}: {
  status: SalesOrderStatus;
  hasLines: boolean;
  returnHref?: string;
  returnTarget?: ReturnRequestTarget;
  onSelect?: (action: OrderWorkAction, opener: HTMLButtonElement) => void;
  pendingActions?: readonly OrderWorkAction[];
  readiness?: OrderActionReadinessView;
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
  const legacyCancelReason = closed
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
  const legacyRecipientReason = closed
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
  const legacyCompositionReason = closed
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
  const legacySendExtraReason = closed
    ? '닫힌 주문은 보낼 것을 더할 수 없습니다.'
    : access.status !== 'ready'
      ? '권한 확인 뒤 작업을 고를 수 있습니다.'
      : sendExtraMissing.length > 0
        ? `필요한 권한: ${sendExtraMissing.join(', ')}. 권한 있는 주문 담당자에게 넘기세요.`
        : null;

  const reasonFor = (
    action: OrderReadinessAction,
    fallback: string | null
  ): string | null => {
    if (!readiness) return fallback;
    if (readiness.state === 'loading')
      return '작업 가능 여부를 확인하는 중이에요.';
    if (readiness.state === 'error')
      return '작업 가능 여부를 확인하지 못했어요. 다시 확인해 주세요.';

    const verdict = readiness.data.actions[action];
    return verdict
      ? readinessReason(verdict)
      : '작업 가능 여부를 확인하지 못했어요. 다시 확인해 주세요.';
  };
  const recovery = new Set(pendingActions);
  const visible = (action: OrderReadinessAction) =>
    recovery.has(action) ||
    !readiness ||
    readiness.state !== 'ready' ||
    readiness.data.actions[action]?.state !== 'hidden';
  const cancelReason = reasonFor('cancel', legacyCancelReason);
  const recipientReason = reasonFor('recipient', legacyRecipientReason);
  const compositionReason = reasonFor(
    'line_composition',
    legacyCompositionReason
  );
  const sendExtraReason = reasonFor('send_extra', legacySendExtraReason);
  const holdVerdicts =
    readiness?.state === 'ready' ? readiness.data.shipHold : [];
  const holdVisible =
    readiness?.state !== 'ready' ||
    holdVerdicts.some((verdict) => verdict.state !== 'hidden');
  const holdCanStart = holdVerdicts.some(
    (verdict) => verdict.state === 'can_start'
  );
  const holdReason =
    readiness?.state === 'loading'
      ? '작업 가능 여부를 확인하는 중이에요.'
      : readiness?.state === 'error'
        ? '작업 가능 여부를 확인하지 못했어요. 다시 확인해 주세요.'
        : readiness?.state === 'ready' && !holdCanStart
          ? readinessReason(
              holdVerdicts.find((verdict) => verdict.state === 'blocked') ?? {
                state: 'blocked',
                reasonCode: null,
                requiredPermissions: [],
              }
            )
          : fulfillmentReason;

  return (
    <section
      aria-label="할 수 있는 일"
      className="rounded-md border border-gray-200 bg-white p-4"
    >
      <h3 className="text-sm font-semibold text-gray-900">할 수 있는 일</h3>
      <p className="mt-1 text-xs text-gray-600">
        한 작업을 고른 뒤 대상과 사유를 정하고 영향 미리보기를 확인하세요.
      </p>
      {readiness?.state === 'error' && (
        <button
          type="button"
          className="mt-2 text-xs text-primary underline"
          onClick={readiness.retry}
        >
          작업 가능 여부 다시 확인
        </button>
      )}
      <ul className="mt-3 grid gap-2 sm:grid-cols-2">
        {visible('cancel') && (
          <li className="rounded-md border border-gray-200 p-2">
            <button
              type="button"
              disabled={!recovery.has('cancel') && cancelReason !== null}
              aria-label={
                recovery.has('cancel') ? '상품 취소 결과 확인하기' : undefined
              }
              className="font-medium text-primary underline disabled:cursor-not-allowed disabled:text-gray-500 disabled:no-underline"
              onClick={(event) => onSelect?.('cancel', event.currentTarget)}
            >
              {recovery.has('cancel') ? '결과 확인하기' : '상품 취소하기'}
            </button>
            <p className="mt-1 text-xs text-gray-600">
              {recovery.has('cancel')
                ? '같은 작업 키로 결과를 확인하고 다음 작업을 정하세요.'
                : (cancelReason ??
                  '상품과 수량을 고르면 미리보기에서 되는지 알려 줍니다')}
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
        )}
        {visible('send_extra') && (
          <li className="rounded-md border border-gray-200 p-2">
            <button
              type="button"
              disabled={!recovery.has('send_extra') && sendExtraReason !== null}
              aria-label={
                recovery.has('send_extra')
                  ? '더 보내기 결과 확인하기'
                  : undefined
              }
              className="font-medium text-primary underline disabled:cursor-not-allowed disabled:text-gray-500 disabled:no-underline"
              onClick={(event) => onSelect?.('send_extra', event.currentTarget)}
            >
              {recovery.has('send_extra') ? '결과 확인하기' : '보낼 것 더하기'}
            </button>
            <p className="mt-1 text-xs text-gray-600">
              {recovery.has('send_extra')
                ? '같은 작업 키로 결과를 확인하고 다음 작업을 정하세요.'
                : (sendExtraReason ??
                  '누락·파손 재발송 / 무료 샘플·서비스. 0원 줄과 새 상자를 만듭니다.')}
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
        )}
        {visible('line_composition') && (
          <li className="rounded-md border border-gray-200 p-2">
            <button
              type="button"
              disabled={
                !recovery.has('line_composition') && compositionReason !== null
              }
              aria-label={
                recovery.has('line_composition')
                  ? '상품 변경 결과 확인하기'
                  : undefined
              }
              className="font-medium text-primary underline disabled:cursor-not-allowed disabled:text-gray-500 disabled:no-underline"
              onClick={(event) =>
                onSelect?.('line_composition', event.currentTarget)
              }
            >
              {recovery.has('line_composition')
                ? '결과 확인하기'
                : '상품 바꾸기'}
            </button>
            <p className="mt-1 text-xs text-gray-600">
              {recovery.has('line_composition')
                ? '같은 작업 키로 결과를 확인하고 다음 작업을 정하세요.'
                : (compositionReason ??
                  '보낼 SKU 구성을 바꿉니다. 금액 차이는 이 작업에서 정산하지 않음.')}
            </p>
            {pendingActions.includes('line_composition') && (
              <p role="status">상품 변경 결과 확인 필요</p>
            )}
          </li>
        )}
        {visible('recipient') && (
          <li className="rounded-md border border-gray-200 p-2">
            <button
              type="button"
              disabled={!recovery.has('recipient') && recipientReason !== null}
              aria-label={
                recovery.has('recipient')
                  ? '받는 분·주소 변경 결과 확인하기'
                  : undefined
              }
              className="font-medium text-primary underline disabled:cursor-not-allowed disabled:text-gray-500 disabled:no-underline"
              onClick={(event) => onSelect?.('recipient', event.currentTarget)}
            >
              {recovery.has('recipient')
                ? '결과 확인하기'
                : '받는 분·주소 바꾸기'}
            </button>
            <p className="mt-1 text-xs text-gray-600">
              {recovery.has('recipient')
                ? '같은 작업 키로 결과를 확인하고 다음 작업을 정하세요.'
                : (recipientReason ??
                  '이 주문의 수정 가능한 상자 전체에 적용 · 되는지는 미리보기에서 알려 줍니다')}
            </p>
            {pendingActions.includes('recipient') && (
              <p role="status">수령인 변경 결과 확인 필요</p>
            )}
          </li>
        )}
        <li className="rounded-md border border-gray-200 p-2">
          <button type="button" disabled className="font-medium text-gray-500">
            배정에서 빼기
          </button>
          <p className="mt-1 text-xs text-gray-600">
            아직 연결된 화면이 없습니다. 출고 상세에서 현재 배정 상태를
            확인하세요.
          </p>
        </li>
        {holdVisible && (
          <li className="rounded-md border border-gray-200 p-2">
            <button
              type="button"
              disabled={holdReason !== null}
              className="font-medium text-primary underline disabled:cursor-not-allowed disabled:text-gray-500 disabled:no-underline"
              onClick={scrollToFulfillment}
            >
              잠깐 멈추기·보류 풀기
            </button>
            <p className="mt-1 text-xs text-gray-600">
              {holdReason ?? '출고 상자를 고른 뒤 영향 범위를 확인하세요.'}
            </p>
          </li>
        )}
        <li className="rounded-md border border-gray-200 p-2">
          {returnTarget && <ReturnRequestChoice {...returnTarget} />}
          {returnHref ? (
            <Link
              href={returnHref}
              className="mt-1 block text-xs text-primary underline"
            >
              반품·교환 확인하기
            </Link>
          ) : (
            <button
              type="button"
              disabled
              className="mt-1 block text-xs text-gray-500"
            >
              반품·교환 확인하기
            </button>
          )}
        </li>
      </ul>
      <p className="mt-3 text-xs text-gray-600">
        출고 작업은 아래 출고 구역에서 상자를 확인하고 해당 상자 옆 단추로
        시작하세요.
      </p>
    </section>
  );
}
