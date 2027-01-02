'use client';

import { shipmentStatusLabel } from '@/features/order/fulfillments/detail/fulfillment-labels';

type Box = {
  shipmentId: string;
  status: string;
  shippedAt?: string | null;
  waybill: { trackingNo: string | null; status: string } | null;
};

type UploadedWaybill = { id?: string; trackingNo: string };

type Work = {
  boxes: readonly Box[];
  uploadedWaybills?: readonly UploadedWaybill[];
};

type ReadState = 'pending' | 'ready' | 'failed';
type CountState = ReadState | 'forbidden';

const INACTIVE_BOXES = new Set(['canceled', 'superseded']);
const BEFORE_SHIPPING = new Set(['draft', 'planned']);

function shippedDate(box: Box): string {
  if (!box.shippedAt) {
    if (box.status === 'recovery_required') {
      return '발송일 없음 · 출고 처리 확인 필요';
    }

    return BEFORE_SHIPPING.has(box.status) ? '발송 전' : '발송일 확인 필요';
  }

  const date = new Date(box.shippedAt);
  if (Number.isNaN(date.getTime())) {
    return '발송일 확인 필요';
  }

  const formatted = new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);

  return `발송일 ${formatted}`;
}

export function CsSearchWorkSummary({
  work,
  workState,
  csCount,
  csCountState,
}: {
  work: Work | undefined;
  workState: ReadState;
  csCount: number | undefined;
  csCountState: CountState;
}) {
  const boxes =
    work?.boxes.filter((box) => !INACTIVE_BOXES.has(box.status)) ?? [];
  const uploaded = work?.uploadedWaybills ?? [];

  return (
    <div className="space-y-1 border-t border-gray-100 px-3 py-2 text-xs text-gray-600">
      {workState === 'pending' && <p>출고 정보 확인 중…</p>}
      {workState === 'failed' && (
        <p role="status">출고 정보를 읽지 못했어요. 다시 찾아 확인해 주세요.</p>
      )}
      {workState === 'ready' && !work && <p>출고 정보를 확인할 수 없어요.</p>}
      {workState === 'ready' &&
        work &&
        boxes.length === 0 &&
        uploaded.length === 0 && <p>현재 상자 없음</p>}
      {workState === 'ready' && work && boxes.length > 0 && (
        <ol aria-label="상자별 출고·송장" className="space-y-1">
          {boxes.map((box, index) => (
            <li key={box.shipmentId} className="break-all">
              상자 {index + 1} · {shipmentStatusLabel(box.status)} ·{' '}
              {box.waybill?.trackingNo?.trim()
                ? `송장 ${box.waybill.trackingNo.trim()}`
                : !box.waybill
                  ? '현재 송장 없음'
                  : box.waybill.status === 'pending' ||
                      box.waybill.status === 'allocated'
                    ? '송장번호 발급 중'
                    : '송장번호 확인 필요'}{' '}
              · {shippedDate(box)}
            </li>
          ))}
        </ol>
      )}
      {workState === 'ready' &&
        uploaded.map((waybill) => (
          <p key={waybill.id ?? waybill.trackingNo} className="break-all">
            셀메이트 송장 {waybill.trackingNo} · 발송일은 셀메이트에서 확인
          </p>
        ))}
      {csCountState === 'pending' && <p>CS 건수 확인 중…</p>}
      {csCountState === 'failed' && (
        <p role="status">CS 건수를 읽지 못했어요.</p>
      )}
      {csCountState === 'forbidden' && (
        <p>CS 건수 · 필요한 권한: CS 문의 조회</p>
      )}
      {csCountState === 'ready' && typeof csCount === 'number' && (
        <p>CS {csCount}건</p>
      )}
      {csCountState === 'ready' && typeof csCount !== 'number' && (
        <p role="status">CS 건수를 확인할 수 없어요.</p>
      )}
    </div>
  );
}
