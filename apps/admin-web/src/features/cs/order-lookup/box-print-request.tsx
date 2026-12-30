'use client';

import { useRef, useState } from 'react';
import { Can } from '@/components/auth/can';
import { Button } from '@/components/ui/button';
import type { WaybillPrintRequest } from '@/lib/api/domains/orders/waybill-print-requests.client';
import { getServerDenyMessage, parseServerError } from '@/lib/api/server-error';
import {
  useCancelWaybillPrint,
  useRequestWaybillPrint,
} from '@/lib/services/orders/waybill-print-requests';

const WHEN = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const when = (at: string | null) =>
  at ? ` (${WHEN.format(new Date(at))})` : '';

const REFUSALS: Record<string, string> = {
  WAYBILL_PRINT_REQUEST_STARTED:
    '창고에서 이미 출력을 눌러 거둘 수 없어요. 종이를 쓰지 말아야 하면 창고에 알려 주세요.',
  WAYBILL_PRINT_REQUEST_CLOSED: '이미 닫힌 요청이에요.',
  WAYBILL_PRINT_REQUEST_CHANGED:
    '그사이 요청 상태가 바뀌었어요. 지금 상태를 보고 다시 눌러 주세요.',
  WAYBILL_PRINT_REQUEST_NO_WAREHOUSE:
    '우리 창고에서 보내지 않는 상자라 출력을 요청할 수 없어요.',
  WAYBILL_LABEL_NOT_ALLOCATED:
    '창고에서 아직 출고 작업을 시작하지 않은 상자라 뽑을 송장이 없어요.',
  WAYBILL_LABEL_UNAVAILABLE:
    '직접 등록했거나 한진이 아닌 송장이라 우리 창고에서 다시 뽑을 수 없어요.',
  WAYBILL_NOT_DISPATCHABLE:
    '아직 쓸 수 있는 송장이 아니에요. 출고 상세에서 송장 상태를 확인해 주세요.',
  WAYBILL_STALE:
    '주소나 상품이 바뀌어 이 송장은 쓸 수 없어요. 출고 상세에서 송장 상태를 확인해 주세요.',
};

// 송장 거절은 응답 code 가 모두 CONFLICT 이고 사유는 메시지 앞머리에만 있다
function refusal(error: unknown): string {
  const reason = /^([A-Z_]+):/.exec(parseServerError(error).message)?.[1];
  return (reason && REFUSALS[reason]) || getServerDenyMessage(error);
}

const isRefused = (error: unknown) => {
  const { status } = parseServerError(error);
  return status !== null && status >= 400 && status < 500;
};

function statusText(request: WaybillPrintRequest): string {
  switch (request.outcome) {
    case 'printed':
      return `창고에서 뽑은 종이를 확인했어요${when(request.closedAt)}`;
    case 'not_printed':
      return `창고에서 뽑지 않고 닫았어요${when(request.closedAt)}. 이유는 창고에 물어봐 주세요.`;
    case 'canceled':
      return `출력 요청을 거뒀어요${when(request.closedAt)}`;
    case null:
      return request.attempts > 0
        ? `창고에서 출력을 눌렀어요${when(request.lastAttemptAt)}. 종이가 나왔는지는 아직 확인 전이에요.`
        : `창고에 출력을 요청했어요${when(request.requestedAt)}. 아직 창고에서 누르지 않았어요.`;
  }
}

type Notice =
  | { kind: 'refused'; text: string }
  | { kind: 'cancel_unknown' }
  | { kind: 'request_unknown'; seenId: string | null };

export function BoxPrintRequest({
  shipmentId,
  boxLabel,
  latest,
  canAsk,
}: {
  shipmentId: string;
  boxLabel: string;
  latest: WaybillPrintRequest | null;
  canAsk: boolean;
}) {
  const request = useRequestWaybillPrint();
  const cancel = useCancelWaybillPrint();
  const [notice, setNotice] = useState<Notice | null>(null);
  // 응답을 잃은 요청의 키. 그 요청이 보이기 전까지는 같은 키로만 다시 보낸다
  const attempt = useRef<{ key: string; seenId: string | null } | null>(null);
  const busy = request.isPending || cancel.isPending;
  const latestId = latest?.id ?? null;
  const open = latest !== null && latest.outcome === null;
  const unknown =
    notice?.kind === 'request_unknown' && notice.seenId === latestId;

  function ask() {
    if (attempt.current?.seenId !== latestId) attempt.current = null;
    attempt.current ??= { key: crypto.randomUUID(), seenId: latestId };
    const { key, seenId } = attempt.current;
    setNotice(null);
    request.mutate(
      { shipmentId, requestKey: key },
      {
        onSuccess: () => {
          attempt.current = null;
        },
        onError: (error) => {
          if (isRefused(error)) {
            attempt.current = null;
            setNotice({ kind: 'refused', text: refusal(error) });
          } else {
            setNotice({ kind: 'request_unknown', seenId });
          }
        },
      }
    );
  }

  function takeBack(id: string) {
    setNotice(null);
    cancel.mutate(id, {
      onError: (error) =>
        setNotice(
          isRefused(error)
            ? { kind: 'refused', text: refusal(error) }
            : { kind: 'cancel_unknown' }
        ),
    });
  }

  const alert =
    notice?.kind === 'refused'
      ? notice.text
      : unknown
        ? '응답을 받지 못해 요청이 남았는지 확인하지 못했어요. 다시 보내도 요청은 하나만 남아요.'
        : notice?.kind === 'cancel_unknown' && open
          ? '응답을 받지 못해 요청을 거뒀는지 확인하지 못했어요. 다시 눌러 주세요.'
          : null;

  return (
    <div className="mt-2 space-y-2 text-xs">
      {latest && (
        <p role="status" className="text-gray-700">
          {statusText(latest)}
        </p>
      )}
      {alert && (
        <p role="alert" className="text-red-700">
          {alert}
        </p>
      )}
      {open && latest.attempts === 0 && (
        <Can run={useCancelWaybillPrint}>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            aria-description={boxLabel}
            onClick={() => takeBack(latest.id)}
          >
            요청 거두기
          </Button>
        </Can>
      )}
      {!open && canAsk && (
        <Can run={useRequestWaybillPrint}>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            aria-description={boxLabel}
            onClick={ask}
          >
            {unknown ? '같은 요청 다시 보내기' : '창고에 출력 요청'}
          </Button>
        </Can>
      )}
    </div>
  );
}
