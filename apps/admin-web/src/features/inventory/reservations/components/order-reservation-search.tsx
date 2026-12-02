'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { shipmentStatusLabel } from '@/features/order/fulfillments/detail/fulfillment-labels';
import { fulfillmentDetailHref } from '@/features/order/fulfillments/template/detail-href';
import { useCan, useCanOpen } from '@/hooks/use-permission';
import { parseServerError } from '@/lib/api/server-error';
import {
  useReservationOrderCandidates,
  useReservationsByFulfillmentOrder,
} from '@/lib/services/inventory';
import type { ReservationOrderCandidateDto } from '@/lib/types/dto/inventory';
import { shownChannelOrderNo } from '@/lib/utils/order-no';

const CANDIDATE_LIMIT = 10;
const RESERVATION_LIMIT = 20;
const MAX_OFFSET = 10_000;

export function canAdvancePage(
  offset: number,
  limit: number,
  total: number
): boolean {
  const nextOffset = offset + limit;

  return nextOffset <= MAX_OFFSET && nextOffset < total;
}

type SubmittedSearch = {
  orderNo: string;
  limit: number;
  offset: number;
  sequence: number;
};

const ATTENTION_TEXT: Record<string, string> = {
  fulfillment_order_terminal: '끝난 출고주문에 확정 예약이 남아 있어요.',
  box_terminal: '끝난 상자에 확정 예약이 남아 있어요.',
  invalidated_confirmed: '무효로 표시됐지만 아직 재고를 잡고 있어요.',
  target_mismatch: '예약 대상과 상자 줄이 맞지 않아요.',
  line_ownership_mismatch: '상자 줄이 다른 출고주문에 연결돼 있어요.',
  sku_mismatch: '예약 상품과 상자 줄의 상품이 달라요.',
  warehouse_mismatch: '예약 창고와 상자 창고가 달라요.',
};

const FO_STATUS_TEXT: Record<string, string> = {
  created: '생성됨',
  partially_reserved: '일부 예약',
  ready: '출고 준비',
  processing: '출고 중',
  shipped: '출고 완료',
  partially_shipped: '일부 출고',
  completed: '완료',
  canceled: '취소됨',
  recovery_required: '복구 필요',
};

function orderNumber(candidate: ReservationOrderCandidateDto): string {
  return (
    candidate.displayOrderNo ?? shownChannelOrderNo(candidate.channelOrderId)
  );
}

function statusText(status: string): string {
  return FO_STATUS_TEXT[status] ?? '상태 확인 필요';
}

export function OrderReservationSearch() {
  const [input, setInput] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState<SubmittedSearch | null>(null);
  const [selected, setSelected] = useState<ReservationOrderCandidateDto | null>(
    null
  );
  const [reservationOffset, setReservationOffset] = useState(0);
  const sequence = useRef(0);

  const readPermission = useCan(['inventory.stock.read']);
  const detailPermission = useCanOpen('/order/fulfillments');
  const readAllowed =
    readPermission.status === 'ready' && readPermission.allowed;

  const candidateQuery = useReservationOrderCandidates(submitted, readAllowed);
  const activeSearch =
    readAllowed && submitted && input.trim() === submitted.orderNo
      ? submitted
      : null;
  const candidateData =
    activeSearch &&
    candidateQuery.isSuccess &&
    !candidateQuery.isFetching &&
    candidateQuery.data.limit === CANDIDATE_LIMIT &&
    candidateQuery.data.offset === activeSearch.offset
      ? candidateQuery.data
      : null;

  const activeCandidate = activeSearch && candidateData ? selected : null;
  const foId = activeCandidate?.fulfillmentOrderId ?? null;
  const reservationPage = {
    limit: RESERVATION_LIMIT,
    offset: reservationOffset,
  };
  const reservationQuery = useReservationsByFulfillmentOrder(
    foId,
    reservationPage,
    readAllowed
  );
  const reservationData =
    foId &&
    reservationQuery.isSuccess &&
    !reservationQuery.isFetching &&
    reservationQuery.data.fulfillmentOrderId === foId &&
    reservationQuery.data.limit === RESERVATION_LIMIT &&
    reservationQuery.data.offset === reservationOffset
      ? reservationQuery.data
      : null;

  const clearSelection = () => {
    setSelected(null);
    setReservationOffset(0);
  };

  const handleInputChange = (value: string) => {
    setInput(value);
    setInputError(null);
    setSubmitted(null);
    clearSelection();
  };

  const submit = () => {
    const orderNo = input.trim();

    clearSelection();
    if (!orderNo) {
      setInputError('주문번호를 입력해 주세요.');
      setSubmitted(null);
      return;
    }
    if (orderNo.length > 255) {
      setInputError('주문번호는 255자 이내로 입력해 주세요.');
      setSubmitted(null);
      return;
    }

    setInputError(null);
    setSubmitted({
      orderNo,
      limit: CANDIDATE_LIMIT,
      offset: 0,
      sequence: ++sequence.current,
    });
  };

  const moveCandidatePage = (offset: number) => {
    if (!activeSearch) return;

    clearSelection();
    setSubmitted({ ...activeSearch, offset, sequence: ++sequence.current });
  };

  const selectCandidate = (candidate: ReservationOrderCandidateDto) => {
    setSelected(candidate);
    setReservationOffset(0);
  };

  let searchMessage: string | null = null;

  if (readPermission.status === 'loading') {
    searchMessage = '재고 조회 권한을 확인하고 있습니다.';
  } else if (readPermission.status === 'error') {
    searchMessage =
      '권한 정보를 불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요.';
  } else if (!readPermission.allowed) {
    searchMessage = '재고 예약 조회 권한이 없습니다.';
  } else if (inputError) {
    searchMessage = inputError;
  } else if (!activeSearch) {
    searchMessage = '주문번호를 입력하고 검색해 주세요.';
  } else if (candidateQuery.isFetching || candidateQuery.isPending) {
    searchMessage = '주문을 찾고 있습니다.';
  } else if (candidateQuery.isError) {
    searchMessage = parseServerError(candidateQuery.error).denied
      ? '주문 후보 조회 권한이 없습니다.'
      : '주문 검색에 실패했습니다. 다시 검색해 주세요.';
  } else if (!candidateData) {
    searchMessage = '검색 결과를 확인하지 못했습니다. 다시 검색해 주세요.';
  } else if (candidateData.total === 0) {
    searchMessage = '일치하는 주문이 없습니다. 주문번호를 확인해 주세요.';
  }

  let reservationMessage: string | null = null;

  if (activeCandidate && !foId) {
    reservationMessage = '이 주문에는 아직 출고주문이 없습니다.';
  } else if (
    foId &&
    (reservationQuery.isFetching || reservationQuery.isPending)
  ) {
    reservationMessage = '선택한 주문의 예약을 조회하고 있습니다.';
  } else if (foId && reservationQuery.isError) {
    reservationMessage = parseServerError(reservationQuery.error).denied
      ? '출고주문 예약 조회 권한이 없습니다.'
      : '출고주문 예약 조회에 실패했습니다. 다시 조회해 주세요.';
  } else if (foId && reservationData?.total === 0) {
    reservationMessage = '이 출고주문에 확정 예약이 없습니다.';
  }

  return (
    <div className="px-4">
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor="reservation-order-query" className="text-xs">
            주문번호
          </Label>
          <Input
            id="reservation-order-query"
            value={input}
            onChange={(event) => handleInputChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing)
                submit();
            }}
            placeholder="고객 주문번호 또는 채널 주문 ID"
            className="w-72"
          />
        </div>
        <Button
          type="button"
          size="sm"
          onClick={submit}
          disabled={!readAllowed || candidateQuery.isFetching}
        >
          주문 검색
        </Button>
      </div>

      {searchMessage ? (
        <p role="status" className="mb-3 text-sm text-muted-foreground">
          {searchMessage}
        </p>
      ) : null}

      {candidateData && candidateData.items.length > 0 ? (
        <div className="mb-4 space-y-3">
          <p className="text-sm text-muted-foreground">
            일치하는 주문 {candidateData.total}건 · 예약을 볼 주문을 선택해
            주세요.
          </p>
          <ul aria-label="주문 검색 결과" className="space-y-2">
            {candidateData.items.map((candidate) => (
              <li key={candidate.salesOrderId}>
                <Button
                  type="button"
                  variant={
                    selected?.salesOrderId === candidate.salesOrderId
                      ? 'secondary'
                      : 'outline'
                  }
                  aria-pressed={
                    selected?.salesOrderId === candidate.salesOrderId
                  }
                  className="h-auto max-w-full whitespace-normal text-left"
                  onClick={() => selectCandidate(candidate)}
                >
                  주문 {orderNumber(candidate)} · {candidate.salesChannel} ·
                  채널 ID {shownChannelOrderNo(candidate.channelOrderId)} ·{' '}
                  {candidate.fulfillmentOrderId
                    ? `출고주문 ${statusText(candidate.fulfillmentStatus ?? '')}`
                    : '출고주문 없음'}
                </Button>
              </li>
            ))}
          </ul>
          <div className="flex items-center gap-2 text-sm">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={activeSearch!.offset === 0}
              onClick={() =>
                moveCandidatePage(activeSearch!.offset - CANDIDATE_LIMIT)
              }
            >
              이전 주문
            </Button>
            <span>
              {activeSearch!.offset + 1}–
              {Math.min(
                activeSearch!.offset + candidateData.items.length,
                candidateData.total
              )}{' '}
              / {candidateData.total}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={
                !canAdvancePage(
                  activeSearch!.offset,
                  CANDIDATE_LIMIT,
                  candidateData.total
                )
              }
              onClick={() =>
                moveCandidatePage(activeSearch!.offset + CANDIDATE_LIMIT)
              }
            >
              다음 주문
            </Button>
          </div>
          {activeSearch &&
          activeSearch.offset + CANDIDATE_LIMIT > MAX_OFFSET &&
          activeSearch.offset + CANDIDATE_LIMIT < candidateData.total ? (
            <p className="text-sm text-muted-foreground">
              더 많은 주문을 찾으려면 주문번호를 좁혀 검색해 주세요.
            </p>
          ) : null}
        </div>
      ) : null}

      {activeCandidate ? (
        <div className="space-y-3">
          <h3 className="text-sm font-semibold">
            주문 {orderNumber(activeCandidate)}의 예약
          </h3>
          {foId &&
          detailPermission.status === 'ready' &&
          detailPermission.allowed ? (
            <Link
              href={fulfillmentDetailHref(foId)}
              className="text-sm text-primary underline"
            >
              출고주문 상세 보기
            </Link>
          ) : foId && detailPermission.status === 'ready' ? (
            <p className="text-sm text-muted-foreground">
              출고주문 상세는 별도 조회 권한이 필요합니다.
            </p>
          ) : foId && detailPermission.status === 'error' ? (
            <p className="text-sm text-muted-foreground">
              상세 화면 권한을 확인하지 못했습니다.
            </p>
          ) : foId ? (
            <p className="text-sm text-muted-foreground">
              상세 화면 권한을 확인하고 있습니다.
            </p>
          ) : null}

          {reservationMessage ? (
            <p role="status" className="text-sm text-muted-foreground">
              {reservationMessage}
            </p>
          ) : null}

          {foId && reservationQuery.isError && !reservationQuery.isFetching ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void reservationQuery.refetch()}
            >
              예약 다시 조회
            </Button>
          ) : null}

          {foId && reservationData && reservationData.items.length > 0 ? (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">
                확정 예약 {reservationData.total}건 · 모두 현재 가용재고에서
                차감 중입니다.
              </p>
              <ul aria-label="출고주문 예약 결과" className="space-y-2">
                {reservationData.items.map((reservation) => (
                  <li
                    key={reservation.reservationId}
                    className="rounded-md border p-3 text-sm"
                  >
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span>주문 {orderNumber(activeCandidate)}</span>
                      <span>
                        상자 {reservation.boxId.slice(0, 8)} ·{' '}
                        {shipmentStatusLabel(reservation.boxStatus)}
                      </span>
                      <span>
                        예약 확정 ·{' '}
                        {reservation.quantity.toLocaleString('ko-KR')}개
                      </span>
                      {detailPermission.status === 'ready' &&
                      detailPermission.allowed ? (
                        <Link
                          href={fulfillmentDetailHref(foId, reservation.boxId)}
                          className="text-primary underline"
                        >
                          상자 상세 보기
                        </Link>
                      ) : null}
                    </div>
                    {reservation.attentionReasons.length > 0 ? (
                      <ul
                        className="mt-2 space-y-1 text-amber-800"
                        aria-label="점검 필요"
                      >
                        {reservation.attentionReasons.map((reason) => (
                          <li key={reason}>
                            점검 필요 ·{' '}
                            {ATTENTION_TEXT[reason] ??
                              '예약 연결 상태를 확인해 주세요.'}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                ))}
              </ul>
              <div className="flex items-center gap-2 text-sm">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={reservationOffset === 0}
                  onClick={() =>
                    setReservationOffset(
                      Math.max(0, reservationOffset - RESERVATION_LIMIT)
                    )
                  }
                >
                  이전 예약
                </Button>
                <span>
                  {reservationOffset + 1}–
                  {Math.min(
                    reservationOffset + reservationData.items.length,
                    reservationData.total
                  )}{' '}
                  / {reservationData.total}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={
                    !canAdvancePage(
                      reservationOffset,
                      RESERVATION_LIMIT,
                      reservationData.total
                    )
                  }
                  onClick={() =>
                    setReservationOffset(reservationOffset + RESERVATION_LIMIT)
                  }
                >
                  다음 예약
                </Button>
              </div>
              {reservationOffset + RESERVATION_LIMIT > MAX_OFFSET &&
              reservationOffset + RESERVATION_LIMIT < reservationData.total ? (
                <p className="text-sm text-muted-foreground">
                  예약 조회 한도에 도달했습니다. 추가 확인을 요청해 주세요.
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
