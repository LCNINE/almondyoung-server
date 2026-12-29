import { useCallback, useEffect, useRef, useState } from 'react';
import { preventScanEnterActivation } from '../core/hardware/scan/hidScanBoundary';
import { useScanner } from '../core/hardware/scan/useScanner';
import { KIND_LABEL } from '../domains/customer-returns/outcome';
import { RETURN_REASON_LABELS } from '../domains/customer-returns/reasons';
import { keepTally } from '../domains/customer-returns/sentReturns';
import {
  fillTally,
  isComplete,
  markCurrent,
  putMarksBack,
  scanTally,
  selectItem,
  tallyRows,
  tallyTotals,
  type Mark,
  type Tally,
  type TallyRow,
} from '../domains/customer-returns/tally';
import type { ReturnView } from '../domains/customer-returns/types';
import {
  useReturnSubmit,
  type SubmitResult,
} from '../domains/customer-returns/useReturnSubmit';
import { useFeedback } from '../station/feedback/FeedbackProvider';
import { stationKeyOf } from '../station/keys';
import { barPanelOpen } from '../station/useStationKeys';
import { MarkDialog, PickItemDialog, ShortDialog } from './ReturnAskDialogs';
import { ReturnFrame } from './ReturnFrame';
import { ReturnScanInput } from './ReturnScanInput';

type Asking =
  { kind: 'pick' } | { kind: 'short' } | { kind: 'mark'; itemId: string };

function goText(view: ReturnView, held: number) {
  if (held > 0) return '입고하고 CS에 넘기기';
  if (view.kind !== 'exchange') return '입고하고 환불하기';

  return view.exchangeReleasedAt ? '입고하기' : '입고하고 교환품 보내기';
}

const marksText = ({ rejected, held }: TallyRow) =>
  [rejected > 0 && `불량 ${rejected}`, held > 0 && `보류 ${held}`]
    .filter(Boolean)
    .join(' · ');

export function ReturnReceive({
  view: opened,
  tally: started,
  customer,
  warehouseId,
  notices,
  onList,
  onSettled,
}: {
  view: ReturnView;
  tally: Tally;
  customer: string;
  warehouseId: string;
  notices: string[];
  onList(): void;
  onSettled(result: SubmitResult): void;
}) {
  const { signal } = useFeedback();
  const { view, busy, pending, submit, retry } = useReturnSubmit(
    opened,
    warehouseId,
    { remember: true }
  );
  const [tally, setTally] = useState(started);
  const latestTally = useRef(tally);
  const [alerts, setAlerts] = useState(notices);
  const [asking, setAsking] = useState<Asking | null>(null);
  const sending = useRef(false);

  const closed = view.csResolution?.missing != null;
  const rows = tallyRows(view, tally).filter(
    (row) => !closed || row.item.arrivedQty > 0
  );
  const totals = tallyTotals(view, tally);
  const complete = isComplete(view, tally);
  const locked = busy || pending !== null;
  const marking =
    asking?.kind === 'mark'
      ? rows.find((row) => row.item.id === asking.itemId)
      : undefined;

  const show = (next: Tally) => {
    latestTally.current = next;
    setTally(next);
  };

  const edit = (changed: Tally) => {
    const next = putMarksBack(view, changed);
    show(next);
    setAlerts([]);
    keepTally(view.id, next);
  };

  const refuse = (message: string) => {
    setAlerts([message]);
    signal('error');
  };

  const onCode = (code: string) => {
    if (locked || sending.current || asking || barPanelOpen())
      return signal('error');

    const result = scanTally(view, latestTally.current, code);

    if (result.kind === 'unknown') return refuse('이 반품에 없는 상품이에요');
    if (result.kind === 'selected') return refuse('이 상품은 이미 다 찍었어요');

    edit(result.tally);
    signal('success');
  };

  const send = async (work: () => Promise<SubmitResult>) => {
    if (sending.current) return;

    sending.current = true;
    setAsking(null);
    setAlerts([]);

    const result = await work();
    sending.current = false;

    if (result.kind === 'uncertain') signal('error');
    else if (result.kind !== 'ignored') onSettled(result);
  };

  const go = () => {
    if (asking || sending.current || barPanelOpen()) return signal('error');
    if (pending) return void send(() => retry(show));
    if (!isComplete(view, latestTally.current)) return signal('error');

    void send(() => submit(latestTally.current, 'inspect', show));
  };

  const move = (itemId: string, from: Mark, to: Mark) => {
    const next = markCurrent(
      view,
      selectItem(latestTally.current, itemId),
      from,
      to
    );

    if (next) edit(next);
  };

  const askBad = () =>
    setAsking(
      rows.length > 1
        ? { kind: 'pick' }
        : { kind: 'mark', itemId: rows[0].item.id }
    );

  const leave = () => {
    if (sending.current) return signal('error');

    onList();
  };

  const latest = useRef({ onCode, go });
  latest.current = { onCode, go };
  useScanner(
    useCallback(
      ({ code }: { code: string }) => latest.current.onCode(code.trim()),
      []
    )
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (stationKeyOf(event) !== 'F10') return;

      event.preventDefault();

      if (!event.repeat) {
        latest.current.go();
      }
    };
    window.addEventListener('keydown', onKey);

    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const kind = KIND_LABEL[view.kind];
  const why = [
    RETURN_REASON_LABELS.get(view.reason) ?? view.reason,
    view.note,
  ].filter(Boolean);
  const messages = pending ? ['결과를 확인하지 못했어요'] : alerts;

  return (
    <ReturnFrame
      back="목록"
      accountLock="목록으로 나가면 바꿀 수 있어요"
      onBack={leave}
    >
      <div>
        <h1>{customer ? `${customer} 님 ${kind}` : kind}</h1>
        <div className="ret-sub mt-1">{why.join(' · ')}</div>
      </div>
      {!complete && !locked && (
        <ReturnScanInput placeholder="상품을 찍어 주세요" />
      )}
      {messages.length > 0 && (
        <div role="alert" className="ret-alert">
          {messages.map((message) => (
            <div key={message}>{message}</div>
          ))}
        </div>
      )}
      <section className="ship-card ret-card" aria-label="이 반품의 상품">
        {rows.map((row) => (
          <div
            key={row.item.id}
            className="ret-row"
            role="group"
            aria-label={row.item.skuName}
          >
            <span className="min-w-0 flex-1">
              <b className="ret-name">{row.item.skuName}</b>
              {marksText(row) && <b>{marksText(row)}</b>}
            </span>
            <span className="ret-count">
              {row.counted}
              <span className="ret-sub"> / {row.expected}</span>
            </span>
          </div>
        ))}
      </section>
      <div
        className="ret-actions"
        onKeyDown={(event) => preventScanEnterActivation(event.nativeEvent)}
      >
        {pending ? (
          <button type="button" className="ret-go" onClick={go}>
            다시 보내기<span className="ret-key">F10</span>
          </button>
        ) : complete ? (
          <>
            <button
              type="button"
              className="ret-go"
              disabled={busy}
              onClick={go}
            >
              {goText(view, totals.held)}
              <span className="ret-key">F10</span>
            </button>
            {!busy && (
              <button type="button" className="ret-more" onClick={askBad}>
                상태가 안 좋은 상품이 있어요
              </button>
            )}
          </>
        ) : (
          !busy && (
            <div className="ret-links">
              <button
                type="button"
                className="ret-more"
                onClick={() => edit(fillTally(view, latestTally.current))}
              >
                안 찍고 전부 채우기
              </button>
              {tally.counts.size > 0 && (
                <button
                  type="button"
                  className="ret-more"
                  onClick={() => setAsking({ kind: 'short' })}
                >
                  이것만 왔어요
                </button>
              )}
            </div>
          )
        )}
      </div>
      {asking?.kind === 'pick' && (
        <PickItemDialog
          rows={rows}
          onPick={(itemId) => setAsking({ kind: 'mark', itemId })}
          onClose={() => setAsking(null)}
        />
      )}
      {marking && (
        <MarkDialog
          row={marking}
          kind={view.kind}
          onMove={(from, to) => move(marking.item.id, from, to)}
          onClose={() => setAsking(null)}
        />
      )}
      {asking?.kind === 'short' && (
        <ShortDialog
          missing={totals.expected - totals.counted}
          onSubmit={() =>
            void send(() => submit(latestTally.current, 'short', show))
          }
          onClose={() => setAsking(null)}
        />
      )}
    </ReturnFrame>
  );
}
