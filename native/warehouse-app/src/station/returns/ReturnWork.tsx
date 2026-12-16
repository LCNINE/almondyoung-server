import { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '../../core/design/cn';
import { useHumanKeys, useScanner } from '../../core/hardware/scan/useScanner';
import { KIND_LABEL } from '../../domains/customer-returns/outcome';
import {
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

const SHOWN = [
  RETURNS_ACTIONS.mark.id,
  RETURNS_ACTIONS.finish.id,
  RETURNS_ACTIONS.short.id,
  RETURNS_ACTIONS.undo.id,
  RETURNS_ACTIONS.back.id,
];

/** 반품 검수 — 소포 세기와 검수를 한 화면에서. 찍으면 양품으로 세고, 방금 찍은 상품만 불량이나 보류로 바꾼다 */
export function ReturnWork({
  view,
  firstScan,
  customerMasked,
  toList,
  onActivity,
}: {
  view: ReturnView;
  firstScan?: string;
  customerMasked?: string;
  warehouseId: string;
  open(id: string, notice?: ReturnsNotice): Promise<void>;
  toList(notice?: ReturnsNotice | null): void;
  onActivity(): void;
}) {
  const { signal } = useFeedback();
  const [opening] = useState(() => {
    const first = startTally(view, firstScan);

    return { tally: first, counted: first.counts.size > 0 };
  });
  const [tally, setTally] = useState<Tally>(opening.tally);
  const tallyRef = useRef(tally);
  const [said, setSaid] = useState<Mark | null>(
    opening.counted ? 'good' : null
  );
  const [choosing, setChoosing] = useState(false);
  const [discardArmed, setDiscardArmed] = useState(false);
  const [alert, setAlert] = useState<{
    message: string;
    detail?: string;
  } | null>(null);
  const [fresh, setFresh] = useState(true);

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
  const touched = tally.counts.size > 0 || tally.history.length > 0;

  const commit = (next: Tally) => {
    tallyRef.current = next;
    setTally(next);
  };

  const touch = () => {
    onActivity();
    setDiscardArmed(false);
  };

  const onScan = (code: string) => {
    touch();
    setChoosing(false);

    const result = scanTally(view, tallyRef.current, code);
    if (result.kind === 'unknown') {
      setAlert({ message: '이 반품에 없는 상품이에요', detail: code });
      signal('error');

      return;
    }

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
    touch();
    setChoosing(false);
    commit(selectItem(tallyRef.current, itemId));
    setSaid(null);
    setFresh(true);
  };

  const mark = (from: Mark, to: Mark) => {
    touch();
    setChoosing(false);

    const next = markCurrent(
      view,
      { ...tallyRef.current, current: currentId },
      from,
      to
    );
    if (!next) {
      signal('error');

      return;
    }

    commit(next);
    setSaid(to);
  };

  const chooseOpen = () => {
    touch();
    if (!current || current.good <= 0) {
      signal('error');

      return;
    }

    setChoosing(true);
  };

  const undo = () => {
    touch();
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

  const edit = (next: (total: number) => number) => {
    touch();
    if (!current) return;

    const result = setTypedCount(
      view,
      tallyRef.current,
      current.item.id,
      next(current.counted)
    );
    if (result.kind === 'over') {
      signal('error');

      return;
    }

    commit(result.tally);
    setFresh(false);
    setSaid(null);
    setAlert(null);
  };

  const typeDigit = (digit: number) => {
    if (choosing) {
      if (digit === 1) mark('good', 'rejected');
      else if (digit === 2) mark('good', 'held');
      else signal('error');

      return;
    }

    edit((total) => (fresh ? digit : total * 10 + digit));
  };
  const typeRef = useRef(typeDigit);
  typeRef.current = typeDigit;
  useDigitCommands(useCallback((digit: number) => typeRef.current(digit), []));
  useHumanKeys((key: string) => {
    if (/^\d$/.test(key)) typeDigit(Number(key));
    else if (key === 'Backspace' && !choosing)
      edit((total) => Math.floor(total / 10));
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
    if (choosing) {
      setChoosing(false);

      return;
    }

    if (discardArmed || !touched) {
      toList();

      return;
    }

    setDiscardArmed(true);
  };

  const finish = () => {
    onActivity();
  };

  const short = () => {
    onActivity();
  };

  const actions: StationAction[] = [
    {
      ...RETURNS_ACTIONS.mark,
      enabled: !choosing && (current?.good ?? 0) > 0,
      run: chooseOpen,
    },
    {
      ...RETURNS_ACTIONS.undo,
      enabled: tally.history.length > 0,
      run: undo,
    },
    {
      ...RETURNS_ACTIONS.finish,
      enabled: complete && !choosing,
      run: finish,
    },
    {
      ...RETURNS_ACTIONS.short,
      enabled: !complete && !closed && !choosing,
      run: short,
    },
    {
      ...RETURNS_ACTIONS.back,
      label: choosing ? '취소' : RETURNS_ACTIONS.back.label,
      enabled: true,
      run: back,
    },
  ];
  useStationActions(actions);
  useStationKeyHints(KEY_HINTS);
  useShowActions(SHOWN);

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
            {alert ? (
              <p
                role="alert"
                className="text-base font-semibold text-[#b91c1c]"
              >
                {alert.message}
                {alert.detail ? (
                  <span className="ml-2 font-normal text-[#71717a]">
                    {alert.detail}
                  </span>
                ) : null}
              </p>
            ) : null}
            {discardArmed ? (
              <p className="text-base font-semibold text-[#18181b]">
                한 번 더 누르면 찍은 것을 버려요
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
                  run: short,
                  enabled: actions[3].enabled,
                },
                {
                  ...RETURNS_ACTIONS.undo,
                  run: undo,
                  enabled: actions[1].enabled,
                },
                { ...RETURNS_ACTIONS.back, run: back, enabled: true },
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
      <div className="min-w-0 flex-1">
        <strong className="block text-base leading-snug font-semibold">
          {row.item.skuName}
        </strong>
        <div data-col="marks" className="text-xs text-[#71717a] tabular-nums">
          {marks}
        </div>
      </div>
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
  view,
  onChoose,
  onMark,
  onCancel,
  onFinish,
}: {
  row: TallyRow | null;
  said: Mark | null;
  choosing: boolean;
  complete: boolean;
  held: boolean;
  view: ReturnView;
  onChoose(): void;
  onMark(from: Mark, to: Mark): void;
  onCancel(): void;
  onFinish(): void;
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
                onClick={onCancel}
                className="self-start rounded-[10px] border border-[#d4d4d8] px-4 py-2 text-[15px] font-bold"
              >
                취소 <KeyTag>Esc</KeyTag>
              </button>
            </div>
          ) : said === 'rejected' || said === 'held' ? (
            <button
              type="button"
              onClick={() => onMark(said, 'good')}
              className="self-start rounded-[10px] border border-[#d4d4d8] px-4 py-2 text-[15px] font-bold"
            >
              양품으로 되돌리기
            </button>
          ) : row.good > 0 ? (
            <button
              type="button"
              onClick={onChoose}
              className="self-start rounded-[10px] border border-[#d4d4d8] px-4 py-2 text-[15px] font-bold"
            >
              불량으로 바꾸기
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
            검수 끝내기 <KeyTag>F10</KeyTag>
          </button>
          <p className="text-sm text-[#52525b]">{finishNote(view, held)}</p>
        </div>
      ) : null}
    </section>
  );
}
