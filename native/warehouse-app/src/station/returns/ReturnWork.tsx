import { useCallback, useEffect, useRef, useState } from 'react';
import { useApiClient } from '../../core/data/ApiClientProvider';
import { errorMessage } from '../../core/data/errorMessage';
import { cn } from '../../core/design/cn';
import { useHumanKeys, useScanner } from '../../core/hardware/scan/useScanner';
import {
  fetchReturn,
  isUncertainWrite,
  recordArrival,
  recordInspection,
} from '../../domains/customer-returns/api';
import {
  confirmOutcome,
  KIND_LABEL,
  putawayHint,
} from '../../domains/customer-returns/outcome';
import { hasPriorArrival } from '../../domains/customer-returns/parcel';
import {
  afterArrival,
  arrivalBody,
  inspectionBody,
  isComplete,
  markCurrent,
  scanTally,
  selectItem,
  setTypedCount,
  startTally,
  tallyRows,
  tallyTotals,
  undoLast,
  type Mark,
  type Tally,
  type TallyRow,
} from '../../domains/customer-returns/tally';
import type { ReturnView } from '../../domains/customer-returns/types';
import {
  useDigitCommands,
  useShowActions,
  useStationActions,
  useStationKeyHints,
  type KeyHint,
} from '../ActionRegistry';
import type { StationAction } from '../actions';
import { useFeedback } from '../feedback/FeedbackProvider';
import { ItemPhoto } from '../outbound/CurrentItem';
import { ScanField } from '../outbound/panels';
import { WorkFrame, WorkSentence } from '../ui/WorkFrame';
import { ReturnReasonBand } from './ReturnReasonBand';
import { RETURNS_ACTIONS } from './returnsActions';
import type { ReturnsNotice } from './returnsTypes';

const KEY_HINTS: readonly KeyHint[] = [
  { keys: '↑↓', label: '상품 고르기' },
  { keys: '0-9', label: '찍은 수' },
  { keys: '⌫', label: '지우기' },
];

const SAID: Record<Mark, string> = {
  good: '양품으로 셌어요',
  rejected: '불량으로 바꿨어요',
  held: '보류로 바꿨어요',
};

type ArrivalBody = Parameters<typeof recordArrival>[2];
type InspectionBody = Parameters<typeof recordInspection>[2];
type Pending =
  | { stage: 'arrival'; body: ArrivalBody; then: 'inspect' | 'short' }
  | { stage: 'inspection'; body: InspectionBody; view: ReturnView };
type Armed = 'finish' | 'short' | 'discard' | null;

const arrivalsInFlight = new Map<string, string>();

const STUCK = '다시 읽지 못했어요 — 이 반품을 다시 열어 확인하세요';

export function ReturnWork({
  view: opened,
  firstScan,
  customerMasked,
  warehouseId,
  reopen,
  toList,
  onActivity,
}: {
  view: ReturnView;
  firstScan?: string;
  customerMasked?: string;
  warehouseId: string;
  reopen(view: ReturnView, notice: ReturnsNotice): void;
  toList(notice?: ReturnsNotice | null): void;
  onActivity(): void;
}) {
  const api = useApiClient();
  const { signal } = useFeedback();
  const [idempotencyKey] = useState(
    () => arrivalsInFlight.get(opened.id) ?? crypto.randomUUID()
  );
  const [view, setView] = useState(opened);
  const [opening] = useState(() => {
    const first = startTally(opened, firstScan);
    const hidden =
      opened.csResolution?.missing != null &&
      opened.lines.some((line) =>
        line.items.some(
          (item) => item.id === first.current && item.arrivedQty === 0
        )
      );

    return {
      tally: hidden ? { ...first, current: null } : first,
      counted: first.counts.size > 0,
    };
  });
  const [tally, setTally] = useState<Tally>(opening.tally);
  const tallyRef = useRef(tally);
  const [said, setSaid] = useState<Mark | null>(
    opening.counted ? 'good' : null
  );
  const [choosing, setChoosingState] = useState(false);
  const choosingRef = useRef(false);
  const [armed, setArmed] = useState<Armed>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [stuck, setStuck] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [alert, setAlert] = useState<{
    message: string;
    detail?: string;
  } | null>(null);
  const freshRef = useRef(true);
  const typedRef = useRef('');

  const openingSignaled = useRef(false);
  useEffect(() => {
    if (!opening.counted || openingSignaled.current) return;

    openingSignaled.current = true;
    signal('success');
  }, [opening, signal]);

  const closed = view.csResolution?.missing != null;
  const rows = tallyRows(view, tally).filter(
    (row) => !(closed && row.item.arrivedQty === 0)
  );
  const totals = tallyTotals(view, tally);
  const complete = isComplete(view, tally);
  const currentId = tally.current ?? rows[0]?.item.id ?? null;
  const current = rows.find((row) => row.item.id === currentId) ?? null;
  const locked = busy || pending !== null || stuck;
  const marked = totals.rejected + totals.held > 0;
  const touched = tally.counts.size > 0 || tally.history.length > 0 || marked;
  const outcome = confirmOutcome(view);
  const revert: Mark | null =
    said === 'rejected' || said === 'held'
      ? said
      : said === null && current !== null && current.held > 0
        ? 'held'
        : said === null && current !== null && current.rejected > 0
          ? 'rejected'
          : null;

  const commit = (next: Tally) => {
    tallyRef.current = next;
    setTally(next);
  };

  const setChoosing = (next: boolean) => {
    choosingRef.current = next;
    setChoosingState(next);
  };

  const setFresh = (next: boolean) => {
    freshRef.current = next;
  };

  const currentRow = () => {
    const now = tallyRows(view, tallyRef.current).filter(
      (row) => !(closed && row.item.arrivedQty === 0)
    );
    const id = tallyRef.current.current ?? now[0]?.item.id;

    return now.find((row) => row.item.id === id) ?? null;
  };

  const touch = (): boolean => {
    onActivity();
    setArmed(null);
    if (!locked && !inFlight.current) return true;

    signal('error');

    return false;
  };

  const onScan = (code: string) => {
    if (!touch()) return;

    setChoosing(false);

    const result = scanTally(view, tallyRef.current, code);
    if (result.kind === 'unknown') {
      setAlert({ message: '이 반품에 없는 상품이에요', detail: code });
      signal('error');

      return;
    }

    const hidden =
      closed &&
      result.kind === 'selected' &&
      tallyRows(view, result.tally).some(
        (row) =>
          row.item.id === result.tally.current && row.item.arrivedQty === 0
      );
    if (hidden) return;

    commit(result.tally);
    setFresh(true);
    setAlert(null);
    setSaid(result.kind === 'counted' ? 'good' : null);
    if (result.kind === 'counted') signal('success');
  };
  const scanRef = useRef(onScan);
  scanRef.current = onScan;
  useScanner(
    useCallback((event: { code: string }) => scanRef.current(event.code), [])
  );

  const select = (itemId: string) => {
    if (!touch()) return;

    setChoosing(false);
    commit(selectItem(tallyRef.current, itemId));
    setSaid(null);
    setFresh(true);
    setAlert(null);
  };

  const mark = (from: Mark, to: Mark) => {
    if (!touch()) return;

    setChoosing(false);

    const row = currentRow();
    const next = row
      ? markCurrent(
          view,
          { ...tallyRef.current, current: row.item.id },
          from,
          to
        )
      : null;
    if (!next) {
      signal('error');

      return;
    }

    commit(next);
    setSaid(to);
    setFresh(true);
    setAlert(null);
  };

  const chooseOpen = () => {
    if (!touch()) return;

    if (!current || current.good <= 0) {
      signal('error');

      return;
    }

    setChoosing(true);
  };

  const undo = () => {
    if (!touch()) return;

    setChoosing(false);

    const next = undoLast(view, tallyRef.current);
    if (!next) {
      signal('error');

      return;
    }

    commit(next);
    setSaid(null);
    setFresh(true);
  };

  const typeTotal = (next: (typed: string) => string) => {
    const row = currentRow();
    if (!touch() || !row) return;

    const typed = next(
      freshRef.current ? String(row.counted) : typedRef.current
    );
    const total = Number(typed || '0');
    if (total > row.expected) {
      signal('error');

      return;
    }

    typedRef.current = typed;
    setFresh(false);
    if (total === row.counted) return;

    const result = setTypedCount(view, tallyRef.current, row.item.id, total);
    if (result.kind === 'over') return;

    commit(result.tally);
    setSaid(null);
    setAlert(null);
  };

  const typeDigit = (digit: number) => {
    if (choosingRef.current) {
      if (digit === 1) mark('good', 'rejected');
      else if (digit === 2) mark('good', 'held');
      else signal('error');

      return;
    }

    const fresh = freshRef.current;
    typeTotal((typed) => (fresh ? String(digit) : `${typed}${digit}`));
  };
  const typeRef = useRef(typeDigit);
  typeRef.current = typeDigit;
  useDigitCommands(useCallback((digit: number) => typeRef.current(digit), []));
  useHumanKeys((key: string) => {
    if (/^\d$/.test(key)) typeDigit(Number(key));
    else if (key === 'Backspace' && !choosingRef.current)
      typeTotal((typed) => typed.slice(0, -1));
    else if ((key === 'ArrowUp' || key === 'ArrowDown') && rows.length > 0) {
      const index = Math.max(
        0,
        rows.findIndex((row) => row.item.id === currentId)
      );
      const to = Math.max(
        0,
        Math.min(rows.length - 1, index + (key === 'ArrowUp' ? -1 : 1))
      );
      select(rows[to].item.id);
    }
  });

  const back = () => {
    onActivity();
    if (inFlight.current) return;

    if (choosingRef.current) {
      setChoosing(false);

      return;
    }

    if (armed === 'discard' || (!touched && !locked)) {
      toList();

      return;
    }

    setArmed('discard');
  };

  const reread = async (error: unknown) => {
    try {
      const latest = await fetchReturn(api, view.id);
      reopen(latest, { text: errorMessage(error), tone: 'error' });
    } catch {
      setStuck(true);
      signal('error');
    }
  };

  const fail = async (error: unknown, step: Pending) => {
    if (isUncertainWrite(error)) {
      setPending(step);
      signal('error');

      return;
    }

    setPending(null);
    await reread(error);
  };

  const done = (sent: ReturnView, body: InspectionBody) => {
    const held = body.items.some((item) => item.held > 0);
    const hint = putawayHint(body.items);
    signal('complete');
    toList({
      text: `${sent.order.orderNo} 검수까지 끝냈어요 — ${held ? 'CS 확인으로 넘겼어요' : confirmOutcome(sent).done}${hint ? `. ${hint}` : ''}`,
      tone: 'info',
    });
  };

  const send = async (first: Pending) => {
    if (inFlight.current) return;

    inFlight.current = true;
    setBusy(true);
    setPending(null);

    let step = first;
    try {
      if (step.stage === 'arrival') {
        let arrived: ReturnView;
        arrivalsInFlight.set(view.id, step.body.idempotencyKey);
        try {
          arrived = await recordArrival(api, view.id, step.body);
        } catch (error) {
          await fail(error, step);

          return;
        } finally {
          arrivalsInFlight.delete(view.id);
        }

        const next = afterArrival(tallyRef.current);
        commit(next);
        setView(arrived);
        if (step.then === 'short') {
          signal('complete');
          toList({ text: '남은 물건은 CS 가 정해요', tone: 'info' });

          return;
        }

        step = {
          stage: 'inspection',
          body: { items: inspectionBody(arrived, next) },
          view: arrived,
        };
      }

      try {
        await recordInspection(api, step.view.id, step.body);
      } catch (error) {
        await fail(error, step);

        return;
      }

      done(step.view, step.body);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const finish = () => {
    onActivity();
    if (inFlight.current || stuck) return;

    if (pending) {
      if (pending.stage === 'inspection' || pending.then === 'inspect')
        void send(pending);

      return;
    }

    if (!complete || choosing) return;

    if (armed !== 'finish') {
      setArmed('finish');

      return;
    }

    setArmed(null);
    void send(
      tallyRef.current.counts.size > 0
        ? {
            stage: 'arrival',
            body: {
              warehouseId,
              items: arrivalBody(tallyRef.current),
              idempotencyKey,
            },
            then: 'inspect',
          }
        : {
            stage: 'inspection',
            body: { items: inspectionBody(view, tallyRef.current) },
            view,
          }
    );
  };

  const short = () => {
    onActivity();
    if (inFlight.current || stuck) return;

    if (pending) {
      if (pending.stage === 'arrival' && pending.then === 'short')
        void send(pending);

      return;
    }

    if (tallyRef.current.counts.size === 0 || complete || closed || choosing)
      return;

    if ((marked || hasPriorArrival(view)) && armed !== 'short') {
      setArmed('short');

      return;
    }

    setArmed(null);
    void send({
      stage: 'arrival',
      body: {
        warehouseId,
        items: arrivalBody(tallyRef.current),
        idempotencyKey,
      },
      then: 'short',
    });
  };

  const retryKey =
    pending?.stage === 'arrival' && pending.then === 'short' ? 'F11' : 'F10';
  const shown = stuck
    ? { message: STUCK }
    : pending
      ? { message: `결과를 확인하지 못했어요 — ${retryKey} 다시 보내기` }
      : alert;
  const armedNote =
    armed === 'discard'
      ? '한 번 더 누르면 찍은 것을 버려요'
      : armed === 'short'
        ? marked
          ? '불량·보류 표시는 남은 물건이 정해진 뒤 다시 골라요'
          : '한 번 더 누르면 새로 찍은 것만 도착으로 보내요'
        : null;
  const finishArmed =
    armed === 'finish'
      ? `한 번 더 누르면 ${totals.held > 0 ? 'CS 확인으로 넘겨요' : outcome.next}`
      : null;

  const actions: StationAction[] = [
    {
      ...RETURNS_ACTIONS.mark,
      enabled: !locked && !choosing && (current?.good ?? 0) > 0,
      run: chooseOpen,
    },
    {
      ...RETURNS_ACTIONS.undo,
      enabled: !locked && tally.history.length > 0,
      run: undo,
    },
    {
      ...RETURNS_ACTIONS.finish,
      label:
        pending && retryKey === 'F10'
          ? '다시 보내기'
          : RETURNS_ACTIONS.finish.label,
      enabled:
        !busy &&
        !stuck &&
        (pending ? retryKey === 'F10' : complete && !choosing),
      run: finish,
    },
    {
      ...RETURNS_ACTIONS.short,
      label:
        pending && retryKey === 'F11'
          ? '다시 보내기'
          : RETURNS_ACTIONS.short.label,
      enabled:
        !busy &&
        !stuck &&
        (pending
          ? retryKey === 'F11'
          : tally.counts.size > 0 && !complete && !closed && !choosing),
      run: short,
    },
    {
      ...RETURNS_ACTIONS.back,
      label: choosing ? '취소' : RETURNS_ACTIONS.back.label,
      enabled: !busy,
      run: back,
    },
  ];
  useStationActions(actions);
  useStationKeyHints(KEY_HINTS);
  const markDrawn =
    !choosing && current !== null && current.good > 0 && revert === null;
  useShowActions(
    choosing
      ? [RETURNS_ACTIONS.back.id]
      : [
          ...(markDrawn ? [RETURNS_ACTIONS.mark.id] : []),
          ...(complete ? [RETURNS_ACTIONS.finish.id] : []),
          RETURNS_ACTIONS.short.id,
          RETURNS_ACTIONS.undo.id,
          RETURNS_ACTIONS.back.id,
        ]
  );

  const sentence = choosing
    ? '불량인지 보류인지 고르세요'
    : complete
      ? '모두 찍었어요'
      : '상품을 찍으세요';

  return (
    <section aria-label="반품 검수" className="h-full min-h-0">
      <WorkFrame
        scan={<ScanField placeholder="상품 바코드를 스캔해 주세요" />}
        meta={
          <div className="flex flex-col gap-2">
            <span>
              {KIND_LABEL[view.kind]}
              {customerMasked ? ` · ${customerMasked} 님이 보낸 상자` : ''}
            </span>
            <ReturnReasonBand view={view} />
          </div>
        }
        sentence={
          <div className="flex flex-col gap-2">
            <WorkSentence>{sentence}</WorkSentence>
            {shown ? (
              <p
                role="alert"
                className="text-base font-semibold text-[#b91c1c]"
              >
                {shown.message}
                {'detail' in shown && shown.detail ? (
                  <span className="ml-2 font-normal text-[#71717a]">
                    {shown.detail}
                  </span>
                ) : null}
              </p>
            ) : null}
            {armedNote ? (
              <p className="text-base font-semibold text-[#18181b]">
                {armedNote}
              </p>
            ) : null}
          </div>
        }
        list={
          <ReturnLines
            rows={rows}
            totals={totals}
            currentId={currentId}
            onSelect={select}
          />
        }
        side={
          <ReturnSide
            row={current}
            said={said}
            choosing={choosing}
            complete={complete}
            held={totals.held > 0}
            armedNote={finishArmed}
            locked={locked}
            revert={revert}
            finishLabel={actions[2].label}
            view={view}
            onChoose={chooseOpen}
            onMark={mark}
            onCancel={back}
            onFinish={finish}
          />
        }
        actions={
          choosing ? null : (
            <div className="flex flex-wrap items-center gap-2.5 print:hidden">
              {[
                {
                  ...RETURNS_ACTIONS.short,
                  label: actions[3].label,
                  run: short,
                  enabled: actions[3].enabled,
                },
                {
                  ...RETURNS_ACTIONS.undo,
                  run: undo,
                  enabled: actions[1].enabled,
                },
                {
                  ...RETURNS_ACTIONS.back,
                  run: back,
                  enabled: actions[4].enabled,
                },
              ].map((action) => (
                <button
                  key={action.id}
                  type="button"
                  disabled={!action.enabled}
                  onClick={action.run}
                  className="flex items-center gap-2 rounded-[10px] border border-[#d4d4d8] bg-white px-4 py-3 text-[15px] font-bold whitespace-nowrap text-[#18181b] disabled:opacity-40"
                >
                  {action.label}
                  <KeyTag>
                    {action.key === 'Escape' ? 'Esc' : action.key}
                  </KeyTag>
                </button>
              ))}
            </div>
          )
        }
      />
    </section>
  );
}

function KeyTag({ children }: { children: string }) {
  return (
    <span className="rounded border border-current px-1.5 text-xs font-semibold opacity-70">
      {children}
    </span>
  );
}

function ReturnLines({
  rows,
  totals,
  currentId,
  onSelect,
}: {
  rows: TallyRow[];
  totals: { counted: number; expected: number };
  currentId: string | null;
  onSelect(itemId: string): void;
}) {
  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[#e4e4e7] bg-white">
      <div className="flex shrink-0 items-end justify-between gap-3 border-b border-[#e4e4e7] px-[22px] py-4">
        <h3 className="text-[15px] font-semibold text-[#3f3f46]">
          이 반품에 든 상품
          <span className="ml-2 text-xs font-normal text-[#71717a]">
            찍은 수 / 돌아올 수
          </span>
        </h3>
        <div
          role="status"
          aria-label="진행"
          className="text-[40px] leading-none font-black tabular-nums text-[#18181b]"
        >
          {totals.counted}
          <span className="text-2xl font-normal text-[#a1a1aa]">
            {` / ${totals.expected}`}
          </span>
        </div>
      </div>
      <ol
        aria-label="이 반품에 든 상품"
        className="min-h-0 flex-1 list-none overflow-auto"
      >
        {rows.map((row) => (
          <ReturnLine
            key={row.item.id}
            row={row}
            now={row.item.id === currentId}
            onSelect={() => onSelect(row.item.id)}
          />
        ))}
      </ol>
    </section>
  );
}

function ReturnLine({
  row,
  now,
  onSelect,
}: {
  row: TallyRow;
  now: boolean;
  onSelect(): void;
}) {
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (now) ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [now]);

  const barcode = row.item.barcodes[0];
  const marks = [
    ...(barcode ? [barcode] : []),
    `양품 ${row.good}`,
    `불량 ${row.rejected}`,
    ...(row.held > 0 ? [`보류 ${row.held}`] : []),
  ].join(' · ');

  return (
    <li
      ref={ref}
      data-item-id={row.item.id}
      aria-current={now ? 'true' : undefined}
      onClick={onSelect}
      className={cn(
        'flex cursor-pointer items-center gap-4 border-b border-[#f0f0f1] px-[22px] py-3 last:border-b-0',
        now && 'rounded-lg border-[3px] border-[#1d4ed8]'
      )}
    >
      <ItemPhoto
        fileIds={row.item.imageFileIds ?? []}
        emptyTestId="line-photo-empty"
        className="h-[72px] w-[72px] flex-none rounded-lg"
      />
      <button type="button" className="min-w-0 flex-1 text-left">
        <strong className="block text-base leading-snug font-semibold">
          {row.item.skuName}
        </strong>
        <div data-col="marks" className="text-xs text-[#71717a] tabular-nums">
          {marks}
        </div>
      </button>
      <div
        data-col="count"
        className="text-2xl font-bold whitespace-nowrap tabular-nums"
      >
        {row.counted}
        <span className="text-base font-normal text-[#71717a]">
          {` / ${row.expected}`}
        </span>
      </div>
    </li>
  );
}

function finishNote(view: ReturnView, held: boolean): string {
  if (held) return '보류가 있어 환불은 CS 가 정해요';

  if (view.kind !== 'exchange') return '누르면 환불 요청까지 진행돼요';

  return view.exchangeReleasedAt
    ? '교환품은 이미 출고 지시됐어요'
    : '누르면 교환품 출고 지시까지 진행돼요';
}

function ReturnSide({
  row,
  said,
  choosing,
  complete,
  held,
  armedNote,
  view,
  onChoose,
  onMark,
  onCancel,
  onFinish,
  locked,
  revert,
  finishLabel,
}: {
  row: TallyRow | null;
  said: Mark | null;
  choosing: boolean;
  complete: boolean;
  held: boolean;
  armedNote: string | null;
  view: ReturnView;
  onChoose(): void;
  onMark(from: Mark, to: Mark): void;
  onCancel(): void;
  onFinish(): void;
  locked: boolean;
  revert: Mark | null;
  finishLabel: string;
}) {
  const BIG =
    'flex w-full flex-col items-start gap-1 rounded-xl border-2 border-[#1d4ed8] bg-white px-5 py-4 text-left';

  return (
    <section
      aria-label="방금 찍은 상품"
      className="flex min-h-0 flex-1 flex-col gap-4 rounded-xl border border-[#e4e4e7] bg-white p-6"
    >
      {row ? (
        <>
          <ItemPhoto
            key={row.item.id}
            fileIds={row.item.imageFileIds ?? []}
            emptyTestId="current-photo-empty"
            className="aspect-square max-h-[260px] w-full min-h-0 rounded-xl"
          />
          <strong className="text-xl leading-snug font-bold break-keep text-[#18181b]">
            {row.item.skuName}
          </strong>
          {said ? (
            <p
              className={cn(
                'text-lg font-semibold',
                said === 'good' ? 'text-[#1d4ed8]' : 'text-[#18181b]'
              )}
            >
              {SAID[said]}
            </p>
          ) : null}
          {choosing ? (
            <div className="flex flex-col gap-2">
              <button
                type="button"
                disabled={locked}
                className={BIG}
                onClick={() => onMark('good', 'rejected')}
              >
                <span className="text-lg font-bold">
                  불량 <KeyTag>1</KeyTag>
                </span>
                <span className="text-sm text-[#52525b]">
                  팔 수 없어요. 환불은 그대로 진행돼요
                </span>
              </button>
              <button
                type="button"
                disabled={locked}
                className={BIG}
                onClick={() => onMark('good', 'held')}
              >
                <span className="text-lg font-bold">
                  보류 · CS 확인 <KeyTag>2</KeyTag>
                </span>
                <span className="text-sm text-[#52525b]">
                  판단이 어려울 때. 환불은 CS 가 정해요
                </span>
              </button>
              <button
                type="button"
                disabled={locked}
                onClick={onCancel}
                className="self-start rounded-[10px] border border-[#d4d4d8] px-4 py-2 text-[15px] font-bold"
              >
                취소 <KeyTag>Esc</KeyTag>
              </button>
            </div>
          ) : revert ? (
            <button
              type="button"
              disabled={locked}
              onClick={() => onMark(revert, 'good')}
              className="self-start rounded-[10px] border border-[#d4d4d8] px-4 py-2 text-[15px] font-bold"
            >
              양품으로 되돌리기
            </button>
          ) : row.good > 0 ? (
            <button
              type="button"
              disabled={locked}
              onClick={onChoose}
              className="self-start rounded-[10px] border border-[#d4d4d8] px-4 py-2 text-[15px] font-bold"
            >
              불량으로 바꾸기 <KeyTag>F8</KeyTag>
            </button>
          ) : null}
        </>
      ) : null}
      {complete && !choosing ? (
        <div className="mt-auto flex flex-col gap-2">
          <button
            type="button"
            onClick={onFinish}
            className="flex items-center justify-center gap-2 rounded-xl bg-[#1d4ed8] px-5 py-4 text-xl font-bold text-white"
          >
            {finishLabel} <KeyTag>F10</KeyTag>
          </button>
          <p
            className={cn(
              'text-sm',
              armedNote ? 'font-bold text-[#1d4ed8]' : 'text-[#52525b]'
            )}
          >
            {armedNote ?? finishNote(view, held)}
          </p>
        </div>
      ) : null}
    </section>
  );
}
