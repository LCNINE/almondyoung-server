import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useApiClient } from '../../core/data/ApiClientProvider';
import type { DevicePrefs } from '../../core/data/devicePrefs';
import { loadFailed } from '../../core/data/loadFailed';
import { cn } from '../../core/design/cn';
import { LoadFailure } from '../../core/design/LoadFailure';
import type { PrintRaw } from '../../core/hardware/print/labelPrinter';
import { formatTrackingNo } from '../../domains/outbound/inspection';
import {
  finishPrintRequest,
  refreshPrintRequests,
  startPrintRequest,
  usePrintRequests,
  type PrintRequest,
} from '../../domains/outbound/printRequests';
import { labelErrorMessage } from '../../domains/outbound/waybillLabel';
import { printWaybill } from './printWaybill';

const TIME = new Intl.DateTimeFormat('ko-KR', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'Asia/Seoul',
});

type Devices = { prefs: DevicePrefs; print: PrintRaw };

/** CS 가 남긴 송장 출력 요청. 창고 담당자가 눌러야 나오고, 종이를 본 사람이 닫는다. 비었으면 그리지 않는다. */
export function PrintRequestPanel({
  warehouseId,
  ...devices
}: { warehouseId: string } & Devices) {
  const query = usePrintRequests(warehouseId);
  const requests = query.data ?? [];
  const failed = loadFailed(query);
  if (requests.length === 0 && !failed) return null;

  return (
    <section
      aria-label="CS 출력 요청"
      className="flex shrink-0 flex-col gap-3 rounded-2xl bg-white p-[22px]"
    >
      <h3 className="text-base font-bold text-[#3f3f46]">
        CS 출력 요청
        {query.data ? (
          <span className="ml-1.5 tabular-nums">{requests.length}건</span>
        ) : null}
      </h3>
      {failed ? (
        <LoadFailure
          className="text-[15px]"
          message="CS 출력 요청을 불러오지 못했어요."
          error={query.error}
          stale={requests.length > 0}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      ) : null}
      <ol className="flex max-h-[360px] flex-col gap-2 overflow-y-auto">
        {requests.map((request) => (
          <RequestRow key={request.id} request={request} {...devices} />
        ))}
      </ol>
    </section>
  );
}

function RequestRow({
  request,
  prefs,
  print,
}: { request: PrintRequest } & Devices) {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [discard, setDiscard] = useState(false);
  const [unsent, setUnsent] = useState(false);
  // state 는 다음 렌더에야 보인다 — 같은 틱의 연타를 ref 로 막는다.
  const running = useRef(false);

  const act = async (work: () => Promise<string | null>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      setError(await work());
    } catch (cause) {
      setError(labelErrorMessage(cause));
    } finally {
      // 새 횟수를 읽은 뒤에 버튼을 푼다 — 옛 횟수로 다시 누르면 서버가 거절한다.
      await refreshPrintRequests(queryClient);
      running.current = false;
      setBusy(false);
    }
  };

  const send = () =>
    act(async () => {
      let reached = false;
      let sent = false;
      setDiscard(false);
      setUnsent(false);
      const outcome = await printWaybill(
        {
          api,
          prefs,
          print: async (target, data) => {
            await startPrintRequest(api, request);
            reached = true;
            await print(target, data);
            sent = true;
          },
        },
        request.shipmentId
      );
      void queryClient.invalidateQueries({
        queryKey: ['waybill-label-states'],
      });
      if (outcome.ok) return null;
      setDiscard(sent);
      setUnsent(reached && !sent);

      return reached
        ? outcome.message
        : `${outcome.message} 프린터로 보내지 않았어요.`;
    });

  const close = (outcome: 'printed' | 'not_printed') =>
    act(async () => {
      await finishPrintRequest(api, request, outcome);
      return null;
    });

  const pressed = request.attempts > 0;

  return (
    <li className="flex flex-col gap-2 rounded-[14px] border border-[#d4d4d8] px-4 py-3">
      <div className="flex flex-wrap items-baseline gap-x-2 text-[15px] text-[#3f3f46]">
        <span className="font-bold whitespace-nowrap text-[#18181b] tabular-nums">
          {request.trackingNo
            ? formatTrackingNo(request.trackingNo)
            : '지금 쓸 송장이 없어요'}
        </span>
        <span className="whitespace-nowrap">
          {TIME.format(new Date(request.requestedAt))} 요청
        </span>
      </div>
      {pressed ? (
        <p className="text-[15px] font-semibold text-[#18181b]">
          {request.lastAttemptAt
            ? `${TIME.format(new Date(request.lastAttemptAt))}에 `
            : ''}
          출력을 눌렀어요. 프린터에 종이가 나왔는지 먼저 확인해 주세요.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-[15px] text-red-700">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {pressed && !discard ? (
          <RowButton
            primary={!unsent}
            disabled={busy}
            onClick={() => void close('printed')}
          >
            종이 나왔어요
          </RowButton>
        ) : null}
        {request.trackingNo ? (
          <RowButton
            primary={!pressed || discard || unsent}
            disabled={busy}
            onClick={() => void send()}
          >
            {pressed ? '다시 출력' : '송장 출력'}
          </RowButton>
        ) : null}
        <RowButton disabled={busy} onClick={() => void close('not_printed')}>
          안 뽑고 닫기
        </RowButton>
      </div>
    </li>
  );
}

/** 포커스를 받지 않는다 — 스캐너 끝의 Enter 가 버튼을 누르면 안 된다. */
function RowButton({
  primary = false,
  disabled,
  onClick,
  children,
}: {
  primary?: boolean;
  disabled: boolean;
  onClick(): void;
  children: string;
}) {
  return (
    <button
      type="button"
      tabIndex={-1}
      data-primary={primary}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cn(
        'min-h-11 rounded-[10px] px-3.5 text-[15px] font-bold whitespace-nowrap disabled:opacity-60',
        primary
          ? 'bg-[#1d4ed8] text-white'
          : 'border border-[#d4d4d8] bg-white text-[#18181b]'
      )}
    >
      {children}
    </button>
  );
}
