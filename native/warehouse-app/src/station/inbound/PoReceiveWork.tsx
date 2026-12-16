import { useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  LABEL_MAX_COPIES,
  labelSkipReasonText,
} from '@packages/domain-types/inventory-label';
import { Printer } from 'lucide-react';
import { useWarehouse } from '../../app/warehouse-context';
import { useApiClient } from '../../core/data/ApiClientProvider';
import {
  localStoragePrefs,
  type DevicePrefs,
} from '../../core/data/devicePrefs';
import { errorMessage } from '../../core/data/errorMessage';
import { ApiError } from '../../core/data/httpClient';
import { cn } from '../../core/design/cn';
import {
  printRawLabel,
  type PrintRaw,
} from '../../core/hardware/print/labelPrinter';
import { useHumanKeys, useScanner } from '../../core/hardware/scan/useScanner';
import { workSummary } from '../../core/operations/pendingWork';
import { useWorkDraft } from '../../core/operations/useWorkDraft';
import {
  useWorkAreaBlocked,
  WorkArea,
} from '../../core/operations/WorkBoundary';
import {
  REASON_CHOICES,
  type ShortReason,
} from '../../domains/inbound/inspectionState';
import { useInspectPurchaseOrder } from '../../domains/inbound/mutations';
import {
  emptyTally,
  inspectionLines,
  MAX_COUNT,
  poRows,
  poTotals,
  scanSku,
  setCount,
  setReason,
  undoLast,
  type PoTally,
} from '../../domains/inbound/poTally';
import { useExpectedArrivals } from '../../domains/inbound/queries';
import {
  playInboundSaved,
  playInboundSaveFailed,
  primeInboundSaveSound,
} from '../../domains/inbound/saveFeedback';
import type {
  ExpectedArrivalLine,
  InspectPurchaseOrderInput,
  PurchaseOrderArrival,
} from '../../domains/inbound/types';
import { useSkuByBarcode } from '../../domains/inventory/useSkuByBarcode';
import { fetchSkuLabels } from '../../domains/labels/labelApi';
import {
  readSkuLabelSize,
  usePrintLabels,
} from '../../domains/labels/usePrintLabels';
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
import { NumberKeypad } from '../ui/NumberKeypad';
import { WorkFrame, WorkSentence } from '../ui/WorkFrame';
import { InspectionDoneCard, PoInspectionScreen } from './PoInspectionScreen';
import { PO_RECEIVE_ACTIONS } from './poReceiveActions';

const KEY_HINTS: readonly KeyHint[] = [
  { keys: '↑↓', label: '상품 고르기' },
  { keys: '0-9', label: '받은 수' },
  { keys: '⌫', label: '지우기' },
];

const REASON_LABEL: Record<ShortReason, string> = {
  not_arrived: '덜 왔어요',
  damaged: '파손',
  later: '나중에 와요',
};

const REASON_NOTE: Record<ShortReason, string> = {
  not_arrived: '이번에 안 왔어요',
  damaged: '깨지거나 망가져 왔어요',
  later: '공급처가 나중에 보낸대요',
};

interface ReceiveDraft {
  tally: PoTally;
  submitted: {
    key: string;
    lines: InspectPurchaseOrderInput['lines'];
    summary: string | undefined;
    totals: { counted: number; short: number; over: number };
  } | null;
  done: {
    counted: number;
    short: number;
    over: number;
    received: number;
  } | null;
}

interface LegacyDraft {
  counts: Readonly<Record<string, number>>;
  reasons: Readonly<Record<string, unknown>>;
  step: string;
  submitted: unknown;
  done: unknown;
}

function legacyWork(saved: LegacyDraft | null) {
  if (!saved) return false;

  return (
    saved.submitted !== null ||
    saved.done !== null ||
    saved.step !== 'check' ||
    Object.keys(saved.counts).length > 0 ||
    Object.keys(saved.reasons).length > 0
  );
}

const INITIAL: ReceiveDraft = {
  tally: emptyTally(),
  submitted: null,
  done: null,
};

type Row = ReturnType<typeof poRows>[number];

function submission(
  lines: readonly ExpectedArrivalLine[],
  t: PoTally
): NonNullable<ReceiveDraft['submitted']> {
  const rows = poRows(lines, t);

  return {
    key: crypto.randomUUID(),
    lines: inspectionLines(lines, t),
    summary: workSummary(
      lines.map((line) => ({
        name: line.skuName,
        quantity: t.counts[line.skuId] ?? 0,
      }))
    ),
    totals: {
      counted: poTotals(lines, t).received,
      short: rows.reduce(
        (sum, row) => sum + Math.max(0, row.expected - row.received),
        0
      ),
      over: rows.reduce(
        (sum, row) => sum + Math.max(0, row.received - row.expected),
        0
      ),
    },
  };
}

const TOAST_MS = 2500;

const TOO_MANY = `한 번에 ${MAX_COUNT.toLocaleString('ko-KR')}개까지 셀 수 있어요`;

const pendingWrites = new Map<string, Promise<unknown>>();

function PoReceiveContent({
  poId,
  prefs,
  print,
}: {
  poId: string;
  prefs: DevicePrefs;
  print: PrintRaw;
}) {
  const { warehouseId, isSet } = useWarehouse();
  const api = useApiClient();
  const labels = usePrintLabels(prefs, print);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  );
  const navigate = useNavigate();
  const { signal } = useFeedback();
  const arrivals = useExpectedArrivals(warehouseId);
  const lookup = useSkuByBarcode();
  const inspect = useInspectPurchaseOrder();
  const draftKey = `po-receive:${warehouseId}:${poId}`;
  const draft = useWorkDraft<ReceiveDraft>(draftKey, INITIAL);
  const blocked = useWorkAreaBlocked('inbound');
  const [pad, setPad] = useState(false);
  const [choosing, setChoosingState] = useState(false);
  const choosingRef = useRef(false);
  const [armed, setArmed] = useState(false);
  const [alert, setAlert] = useState<string | null>(null);
  const freshRef = useRef(true);
  const resumed = useRef(false);
  const closing = useRef(false);
  const queue = useRef<Promise<unknown>>(
    pendingWrites.get(draftKey) ?? Promise.resolve()
  );
  const [settling, setSettling] = useState(() => pendingWrites.has(draftKey));
  const epoch = useRef(0);
  const [inflight, setInflight] = useState(0);

  const purchaseOrder = (arrivals.data?.arrivals ?? []).find(
    (arrival): arrival is PurchaseOrderArrival =>
      arrival.source === 'purchase_order' && arrival.documentId === poId
  );
  const lines = purchaseOrder?.lines ?? [];
  const linesRef = useRef<readonly ExpectedArrivalLine[]>(lines);
  linesRef.current = lines;
  const { tally, submitted } = draft.value;
  const rows = poRows(lines, tally);
  const totals = poTotals(lines, tally);
  const currentId = tally.current ?? rows[0]?.line.skuId ?? null;
  const current = rows.find((row) => row.line.skuId === currentId) ?? null;
  const sending = submitted !== null;
  const waiting = !draft.ready || blocked || settling || !arrivals.isSuccess;
  const locked = sending || waiting || draft.value.done !== null;
  const canShort = current !== null && current.received < current.expected;
  const copies = Math.min(current?.received ?? 0, LABEL_MAX_COPIES);

  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
      clearTimeout(toastTimer.current);
    };
  }, []);

  const { reload } = draft;
  useEffect(() => {
    if (!settling) return;

    void queue.current.then(() => {
      if (!mounted.current) return;

      reload();
      setSettling(false);
    });
  }, [settling, reload]);

  const setChoosing = (next: boolean) => {
    choosingRef.current = next;
    setChoosingState(next);
  };

  const change = (reduce: (t: PoTally) => PoTally) =>
    draft.update((prev) => ({ ...prev, tally: reduce(prev.tally) }));

  const sticky = useRef(false);

  const halt = (text: string) => {
    sticky.current = true;
    epoch.current += 1;
    closing.current = false;
    setAlert(text);
    signal('error');
  };

  const enqueue = (task: () => unknown, final = false) => {
    const mine = epoch.current;
    const run = queue.current
      .then(() => (!final || mine === epoch.current ? task() : undefined))
      .catch(() =>
        halt('기기에 저장하지 못했어요 · 화면의 수를 보고 다시 해 주세요')
      );
    queue.current = run;
    pendingWrites.set(draftKey, run);
    void run.then(() => {
      if (pendingWrites.get(draftKey) === run) pendingWrites.delete(draftKey);
    });

    return run;
  };

  const touch = (): boolean => {
    setArmed(false);
    if (!locked && !closing.current) return true;

    signal('error');

    return false;
  };

  const onScan = (code: string) => {
    if (!touch()) return;

    setChoosing(false);
    const found = lookup.mutateAsync(code);
    found.catch(() => {});
    setInflight((n) => n + 1);
    const run = enqueue(async () => {
      let skuId: string | undefined;
      try {
        skuId = (await found)[0]?.id;
      } catch {
        halt('상품을 확인하지 못했어요. 다시 찍어 주세요');

        return;
      }

      const seen: { outcome: 'counted' | 'not-in-order' | 'full' } = {
        outcome: 'not-in-order',
      };
      if (skuId)
        await change((t) => {
          const result = scanSku(linesRef.current, t, skuId);
          seen.outcome = result.outcome;

          return result.tally;
        });

      const { outcome } = seen;
      if (outcome === 'counted') {
        freshRef.current = true;
        if (!sticky.current) setAlert(null);
        signal('success');

        return;
      }

      setAlert(outcome === 'full' ? TOO_MANY : '이 발주에 없는 상품이에요');
      signal('error');
    });
    void run.then(() => {
      if (mounted.current) setInflight((n) => n - 1);
    });
  };
  const scanRef = useRef(onScan);
  scanRef.current = onScan;
  useScanner(
    useCallback((event: { code: string }) => scanRef.current(event.code), [])
  );

  const latestId = (t: PoTally) => t.current ?? linesRef.current[0]?.skuId;

  const pick = (to: (t: PoTally) => string | undefined) => {
    if (!touch()) return;

    setChoosing(false);
    enqueue(() => {
      freshRef.current = true;

      return change((t) => ({ ...t, current: to(t) ?? t.current }));
    });
  };

  const select = (skuId: string) => pick(() => skuId);

  const move = (step: number) =>
    pick((t) => {
      const all = linesRef.current;
      const index = Math.max(
        0,
        all.findIndex((item) => item.skuId === latestId(t))
      );

      return all[Math.max(0, Math.min(all.length - 1, index + step))]?.skuId;
    });

  const write = (next: (counted: number, fresh: boolean) => number) => {
    if (!touch()) return;

    enqueue(async () => {
      const fresh = freshRef.current;
      freshRef.current = false;
      const seen = { over: false };
      await change((t) => {
        const id = latestId(t);
        if (!id) return t;

        const value = next(t.counts[id] ?? 0, fresh);
        if (value > MAX_COUNT) {
          seen.over = true;

          return t;
        }

        return setCount(linesRef.current, t, id, value);
      });
      if (!seen.over) return;

      setAlert(TOO_MANY);
      signal('error');
    });
  };

  const typeDigit = (digit: number) => {
    if (choosingRef.current) {
      const reason = REASON_CHOICES.short[digit - 1]?.value;
      if (reason && touch()) {
        setChoosing(false);
        enqueue(() =>
          change((t) => {
            const id = latestId(t);

            return id ? setReason(t, id, reason) : t;
          })
        );
      } else signal('error');

      return;
    }

    write((counted, fresh) => (fresh ? digit : counted * 10 + digit));
  };
  const typeRef = useRef(typeDigit);
  typeRef.current = typeDigit;
  useDigitCommands(useCallback((digit: number) => typeRef.current(digit), []));
  useHumanKeys((key: string) => {
    if (/^\d$/.test(key)) typeDigit(Number(key));
    else if (key === 'Backspace' && !choosingRef.current)
      write((counted) => Math.floor(counted / 10));
    else if (key === 'ArrowUp' || key === 'ArrowDown')
      move(key === 'ArrowUp' ? -1 : 1);
  });

  const undo = () => {
    if (!touch()) return;

    setChoosing(false);
    enqueue(async () => {
      freshRef.current = true;
      const seen = { empty: false };
      await change((t) => {
        seen.empty = t.history.length === 0;

        return undoLast(t);
      });
      if (seen.empty) signal('error');
    });
  };

  const short = () => {
    if (!touch() || !canShort) return;

    setChoosing(true);
  };

  const showToast = (text: string) => {
    clearTimeout(toastTimer.current);
    setToast(text);
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  };

  const printLabel = () => {
    if (labels.busy || draft.value.done || blocked) {
      signal('error');

      return;
    }

    enqueue(async () => {
      const { tally: latest } = await draft.read();
      const skuId = latestId(latest);
      const count = Math.min(
        skuId ? (latest.counts[skuId] ?? 0) : 0,
        LABEL_MAX_COPIES
      );
      if (!skuId || count <= 0) {
        signal('error');

        return;
      }

      void sendLabels(skuId, count);
    }, true);
  };

  const sendLabels = async (skuId: string, copies: number) => {
    const size = readSkuLabelSize(prefs);
    try {
      const result = await labels.run(() =>
        fetchSkuLabels(api, { size, items: [{ skuId, copies }] })
      );
      if (result.kind === 'ignored' || !mounted.current) return;

      if (result.kind === 'sent') {
        showToast(`라벨 ${result.labels}장을 프린터로 보냈어요`);

        return;
      }

      signal('error');
      if (result.kind === 'no-printer')
        showToast('라벨 프린터를 설정에서 골라 주세요');
      else if (result.kind === 'printer-error')
        showToast('프린터로 보내지 못했어요');
      else
        showToast(
          `라벨을 만들지 못했어요 · ${result.skipped
            .map((skip) =>
              labelSkipReasonText(
                skip.reason,
                size === '30x10' ? 'sku-30x10' : 'sku-50x30'
              )
            )
            .join(' · ')}`
        );
    } catch (error) {
      if (!mounted.current) return;

      signal('error');
      showToast(errorMessage(error));
    }
  };

  const leave = (to: '/inbound' | '/putaway') =>
    void draft
      .update(() => INITIAL)
      .catch(() => {})
      .then(() => navigate({ to }));

  const back = () => {
    if (choosingRef.current) {
      setChoosing(false);

      return;
    }

    if (draft.value.done) {
      leave('/inbound');

      return;
    }

    void navigate({ to: '/inbound' });
  };

  async function submit(sent: NonNullable<ReceiveDraft['submitted']>) {
    if (!warehouseId) return;

    try {
      const result = await inspect.mutateAsync({
        poId,
        warehouseId,
        idempotencyKey: sent.key,
        lines: sent.lines,
        summary: sent.summary,
      });
      playInboundSaved();
      signal('complete');
      await draft.update((prev) => ({
        ...prev,
        submitted: null,
        done: {
          ...sent.totals,
          received: result.lines.reduce(
            (total, line) => total + line.receivedQty + line.extraQty,
            0
          ),
        },
      }));
    } catch (error) {
      playInboundSaveFailed();
      signal('error');
      if (error instanceof ApiError && error.outcome === 'rejected') {
        closing.current = false;
        setAlert(errorMessage(error));
        await draft
          .update((prev) => ({ ...prev, submitted: null }))
          .catch(() => {});

        return;
      }

      setAlert('결과를 확인하지 못했어요 · 다시 열면 이어서 확인해요');
    }
  }

  const finish = () => {
    if (
      locked ||
      closing.current ||
      choosing ||
      labels.busy ||
      lines.length === 0
    ) {
      signal('error');

      return;
    }

    if (!armed) {
      sticky.current = false;
      setArmed(true);

      return;
    }

    setArmed(false);
    primeInboundSaveSound();
    resumed.current = true;
    closing.current = true;
    enqueue(async () => {
      let sent: NonNullable<ReceiveDraft['submitted']> | null = null;
      try {
        await draft.update((prev) => {
          sent = prev.submitted ?? submission(linesRef.current, prev.tally);

          return { ...prev, submitted: sent };
        });
      } catch {
        halt('기기에 저장하지 못했어요 · 다시 눌러 주세요');

        return;
      }

      if (sent) void submit(sent);
    }, true);
  };

  useEffect(() => {
    if (resumed.current || !draft.ready || !draft.value.submitted) return;

    resumed.current = true;
    void submit(draft.value.submitted);
  });

  const actions: StationAction[] = [
    {
      ...PO_RECEIVE_ACTIONS.undo,
      enabled: !locked && (tally.history.length > 0 || inflight > 0),
      run: undo,
    },
    {
      ...PO_RECEIVE_ACTIONS.finish,
      label: totals.complete
        ? PO_RECEIVE_ACTIONS.finish.label
        : '받은 만큼만 입고 끝내기',
      enabled: !locked && !choosing && !labels.busy && lines.length > 0,
      run: finish,
    },
    {
      ...PO_RECEIVE_ACTIONS.short,
      enabled: !locked && !choosing && canShort,
      run: short,
    },
    {
      ...PO_RECEIVE_ACTIONS.label,
      enabled:
        !choosing &&
        !blocked &&
        (copies > 0 || inflight > 0) &&
        !labels.busy &&
        draft.value.done === null,
      run: printLabel,
    },
    {
      ...PO_RECEIVE_ACTIONS.back,
      label: choosing ? '취소' : PO_RECEIVE_ACTIONS.back.label,
      enabled: true,
      run: back,
    },
  ];
  useStationActions(actions);
  useStationKeyHints(KEY_HINTS);
  useShowActions(
    choosing
      ? [PO_RECEIVE_ACTIONS.back.id]
      : [
          PO_RECEIVE_ACTIONS.short.id,
          PO_RECEIVE_ACTIONS.undo.id,
          PO_RECEIVE_ACTIONS.finish.id,
          PO_RECEIVE_ACTIONS.label.id,
          PO_RECEIVE_ACTIONS.back.id,
        ]
  );

  const title = purchaseOrder?.supplier?.name ?? '공급처 없음';

  if (!isSet) {
    return (
      <p className="rounded-xl border border-[#e4e4e7] bg-white px-6 py-5 text-sm text-[#71717a]">
        창고를 먼저 선택해 주세요.
      </p>
    );
  }

  if (draft.value.done) {
    return (
      <InspectionDoneCard
        title={title}
        done={draft.value.done}
        onLeave={leave}
      />
    );
  }

  const sentence = arrivals.isPending
    ? '발주를 불러오는 중이에요'
    : arrivals.isError
      ? '발주를 불러오지 못했어요'
      : lines.length === 0 && !sending
        ? '이 발주에는 받을 상품이 없어요'
        : choosing
          ? '왜 덜 왔는지 고르세요'
          : totals.complete
            ? '모두 받았어요'
            : '상품을 찍으세요';
  const loadFailed = draft.error !== undefined && !draft.ready;
  const note = sending
    ? '보내는 중이에요'
    : armed
      ? totals.complete
        ? '한 번 더 누르면 받은 만큼 입고해요'
        : `한 번 더 누르면 받은 만큼 입고해요 · 모자란 ${totals.shortKinds}종은 덜 왔어요로 남겨요`
      : null;
  const listButtons = [
    { ...PO_RECEIVE_ACTIONS.short, ...actions[2] },
    { ...PO_RECEIVE_ACTIONS.undo, ...actions[0] },
    ...(totals.complete
      ? []
      : [{ ...PO_RECEIVE_ACTIONS.finish, ...actions[1] }]),
  ];

  return (
    <section
      aria-label="발주 입고"
      aria-busy={waiting}
      className="h-full min-h-0"
    >
      <WorkFrame
        scan={<ScanField placeholder="상품 바코드를 스캔해 주세요" />}
        meta={`입고 · ${title} · ${purchaseOrder?.type === 'foreign' ? '해외' : '국내'} 발주`}
        sentence={
          <div className="flex flex-col gap-2">
            <WorkSentence>{sentence}</WorkSentence>
            {loadFailed ? (
              <div className="flex items-center gap-3">
                <p
                  role="alert"
                  className="text-base font-semibold text-[#b91c1c]"
                >
                  기기에 저장된 작업을 읽지 못했어요
                </p>
                <button
                  type="button"
                  onClick={() => draft.reload()}
                  className="rounded-[10px] border border-[#d4d4d8] bg-white px-4 py-2 text-[15px] font-bold"
                >
                  다시 읽기
                </button>
              </div>
            ) : arrivals.isError ? (
              <div className="flex items-center gap-3">
                <p
                  role="alert"
                  className="text-base font-semibold text-[#b91c1c]"
                >
                  {errorMessage(arrivals.error)}
                </p>
                <button
                  type="button"
                  onClick={() => void arrivals.refetch()}
                  className="rounded-[10px] border border-[#d4d4d8] bg-white px-4 py-2 text-[15px] font-bold"
                >
                  다시 불러오기
                </button>
              </div>
            ) : alert ? (
              <p
                role="alert"
                className="text-base font-semibold text-[#b91c1c]"
              >
                {alert}
              </p>
            ) : null}
            {note ? (
              <p className="text-base font-semibold text-[#18181b]">{note}</p>
            ) : null}
          </div>
        }
        list={
          <PoLines
            rows={rows}
            totals={totals}
            currentId={currentId}
            onSelect={select}
          />
        }
        actions={
          choosing ? null : (
            <div className="flex flex-wrap items-center gap-2.5 print:hidden">
              {listButtons.map((action) => (
                <button
                  key={action.id}
                  type="button"
                  disabled={!action.enabled}
                  onClick={action.run}
                  className="flex items-center gap-2 rounded-[10px] border border-[#d4d4d8] bg-white px-4 py-3 text-[15px] font-bold whitespace-nowrap text-[#18181b] disabled:opacity-40"
                >
                  {action.label}
                  <KeyTag>{action.key}</KeyTag>
                </button>
              ))}
            </div>
          )
        }
        side={
          <section
            aria-label="지금 받는 상품"
            className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto rounded-xl border border-[#e4e4e7] bg-white p-6"
          >
            {current ? (
              <CurrentLine
                row={current}
                pad={pad}
                choosing={choosing}
                locked={locked}
                onTogglePad={() => {
                  enqueue(() => {
                    freshRef.current = true;
                  });
                  setPad(!pad);
                }}
                onStep={(by) => write((counted) => counted + by)}
                onDigit={typeDigit}
                onClear={() => write(() => 0)}
                onReason={(index) => typeDigit(index + 1)}
                onCancel={back}
                copies={copies}
                capped={current.received > LABEL_MAX_COPIES}
                printing={labels.busy}
                onPrint={printLabel}
              />
            ) : null}
            {totals.complete && !choosing ? (
              <button
                type="button"
                onClick={finish}
                disabled={locked}
                className="mt-auto flex items-center justify-center gap-2 rounded-xl bg-[#1d4ed8] px-5 py-4 text-xl font-bold text-white disabled:opacity-40"
              >
                {PO_RECEIVE_ACTIONS.finish.label} <KeyTag>F10</KeyTag>
              </button>
            ) : null}
          </section>
        }
      />
      {toast ? (
        <div
          role="status"
          className="pointer-events-none fixed bottom-24 left-1/2 z-50 -translate-x-1/2 rounded-xl bg-[#18181b] px-5 py-3 text-[15px] font-semibold text-white shadow-[0_12px_32px_rgba(15,23,42,0.25)]"
        >
          {toast}
        </div>
      ) : null}
    </section>
  );
}

function KeyTag({ children }: { children: string }) {
  return (
    <span className="rounded border border-current px-1.5 text-xs font-semibold opacity-70">
      {children === 'Escape' ? 'Esc' : children}
    </span>
  );
}

function PoLines({
  rows,
  totals,
  currentId,
  onSelect,
}: {
  rows: Row[];
  totals: { received: number; expected: number };
  currentId: string | null;
  onSelect(skuId: string): void;
}) {
  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[#e4e4e7] bg-white">
      <div className="flex shrink-0 items-end justify-between gap-3 border-b border-[#e4e4e7] px-[22px] py-4">
        <h3 className="text-[15px] font-semibold text-[#3f3f46]">
          이 발주로 올 상품
          <span className="ml-2 text-xs font-normal text-[#71717a]">
            받은 수 / 올 수
          </span>
        </h3>
        <div
          role="status"
          aria-label="진행"
          className="text-[40px] leading-none font-black tabular-nums text-[#18181b]"
        >
          {totals.received}
          <span className="text-2xl font-normal text-[#a1a1aa]">
            {` / ${totals.expected}`}
          </span>
        </div>
      </div>
      <ol
        aria-label="이 발주로 올 상품"
        className="min-h-0 flex-1 list-none overflow-auto"
      >
        {rows.map((row) => (
          <PoLine
            key={row.line.skuId}
            row={row}
            now={row.line.skuId === currentId}
            onSelect={() => onSelect(row.line.skuId)}
          />
        ))}
      </ol>
    </section>
  );
}

function PoLine({
  row,
  now,
  onSelect,
}: {
  row: Row;
  now: boolean;
  onSelect(): void;
}) {
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (now) ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [now]);

  const facts = [
    row.line.barcode ?? row.line.skuCode,
    ...(row.line.usualLocationCode
      ? [`평소 선반 ${row.line.usualLocationCode}`]
      : []),
    ...(row.reason ? [REASON_LABEL[row.reason]] : []),
  ].join(' · ');
  const done = row.state === 'done';

  return (
    <li
      ref={ref}
      data-sku-name={row.line.skuName}
      aria-current={now ? 'true' : undefined}
      onClick={onSelect}
      className={cn(
        'flex cursor-pointer items-center gap-4 border-b border-[#f0f0f1] px-[22px] py-3 last:border-b-0',
        now && 'rounded-lg border-[3px] border-[#1d4ed8]',
        done && !now && 'opacity-50'
      )}
    >
      <ItemPhoto
        fileIds={row.line.imageFileIds ?? []}
        emptyTestId="line-photo-empty"
        className="h-[72px] w-[72px] flex-none rounded-lg"
      />
      <button type="button" className="min-w-0 flex-1 text-left">
        <strong className="block text-base leading-snug font-semibold">
          {row.line.skuName}
        </strong>
        <div className="text-xs text-[#71717a] tabular-nums">{facts}</div>
      </button>
      <div className="flex flex-col items-end gap-0.5">
        <div
          data-col="count"
          className="text-2xl font-bold whitespace-nowrap tabular-nums"
        >
          {row.received}
          <span className="text-base font-normal text-[#71717a]">
            {` / ${row.expected}`}
          </span>
        </div>
        {done ? (
          <span className="text-xs font-semibold text-[#52525b]">다 받음</span>
        ) : row.state === 'over' ? (
          <span className="text-xs font-semibold text-[#18181b]">
            {`${row.received - row.expected}개 더 옴`}
          </span>
        ) : null}
      </div>
    </li>
  );
}

function CurrentLine({
  row,
  pad,
  choosing,
  locked,
  onTogglePad,
  onStep,
  onDigit,
  onClear,
  onReason,
  onCancel,
  copies,
  capped,
  printing,
  onPrint,
}: {
  row: Row;
  pad: boolean;
  choosing: boolean;
  locked: boolean;
  onTogglePad(): void;
  onStep(by: number): void;
  onDigit(digit: number): void;
  onClear(): void;
  onReason(index: number): void;
  onCancel(): void;
  copies: number;
  capped: boolean;
  printing: boolean;
  onPrint(): void;
}) {
  const STEP =
    'size-14 rounded-xl border border-[#d4d4d8] text-3xl font-bold disabled:opacity-40';

  return (
    <>
      <ItemPhoto
        key={row.line.skuId}
        fileIds={row.line.imageFileIds ?? []}
        emptyTestId="current-photo-empty"
        className="aspect-square max-h-[240px] w-full min-h-0 rounded-xl"
      />
      <strong className="text-xl leading-snug font-bold break-keep text-[#18181b]">
        {row.line.skuName}
      </strong>
      {choosing ? (
        <div className="flex flex-col gap-2">
          {REASON_CHOICES.short.map((choice, index) => (
            <button
              key={choice.value}
              type="button"
              disabled={locked}
              onClick={() => onReason(index)}
              className="flex w-full flex-col items-start gap-1 rounded-xl border-2 border-[#1d4ed8] bg-white px-5 py-3 text-left"
            >
              <span className="text-lg font-bold">
                {choice.label} <KeyTag>{String(index + 1)}</KeyTag>
              </span>
              <span className="text-sm text-[#52525b]">
                {REASON_NOTE[choice.value]}
              </span>
            </button>
          ))}
          <button
            type="button"
            onClick={onCancel}
            className="self-start rounded-[10px] border border-[#d4d4d8] px-4 py-2 text-[15px] font-bold"
          >
            취소 <KeyTag>Esc</KeyTag>
          </button>
        </div>
      ) : (
        <>
          <div className="flex items-center justify-center gap-4">
            <button
              type="button"
              aria-label="하나 빼기"
              disabled={locked}
              className={STEP}
              onClick={() => onStep(-1)}
            >
              −
            </button>
            <button
              type="button"
              aria-label={`받은 수 ${row.received}`}
              disabled={locked}
              onClick={onTogglePad}
              className={cn(
                'min-w-28 text-center text-6xl font-black tabular-nums',
                pad
                  ? 'border-b-[3px] border-[#1d4ed8]'
                  : 'border-b-2 border-dashed border-[#d4d4d8]'
              )}
            >
              {row.received}
            </button>
            <button
              type="button"
              aria-label="하나 더하기"
              disabled={locked}
              className={STEP}
              onClick={() => onStep(1)}
            >
              +
            </button>
          </div>
          <button
            type="button"
            disabled={copies <= 0 || printing}
            onClick={onPrint}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#d4d4d8] bg-white px-4 py-3 text-[15px] font-bold text-[#18181b] disabled:opacity-40"
          >
            <Printer className="size-4" strokeWidth={2.2} aria-hidden />
            {`상품 라벨 ${copies}장 출력`}
            <KeyTag>F12</KeyTag>
          </button>
          {capped ? (
            <p className="-mt-2 text-center text-xs text-[#71717a]">
              한 번에 200장까지 뽑아요
            </p>
          ) : null}
          {pad ? (
            <NumberKeypad
              onDigit={onDigit}
              onClear={onClear}
              onDone={onTogglePad}
            />
          ) : (
            <p className="text-center text-sm leading-relaxed text-[#52525b]">
              {`${row.expected}개가 와야 해요 · 찍을 때마다 1개씩 늘어요`}
              <br />
              상자째 받으면 숫자를 눌러 먼저 입력하세요
            </p>
          )}
        </>
      )}
    </>
  );
}

export function PoReceiveWork({
  poId,
  prefs = localStoragePrefs,
  print = printRawLabel,
}: {
  poId: string;
  prefs?: DevicePrefs;
  print?: PrintRaw;
}) {
  const { warehouseId } = useWarehouse();
  const legacy = useWorkDraft<LegacyDraft | null>(
    `po-inspect:${warehouseId}:${poId}`,
    null
  );
  if (legacy.error !== undefined && !legacy.ready)
    return (
      <div className="flex items-center gap-3 rounded-xl border border-[#e4e4e7] bg-white px-6 py-5">
        <p role="alert" className="text-base font-semibold text-[#b91c1c]">
          기기에 저장된 작업을 읽지 못했어요
        </p>
        <button
          type="button"
          onClick={() => legacy.reload()}
          className="rounded-[10px] border border-[#d4d4d8] bg-white px-4 py-2 text-[15px] font-bold"
        >
          다시 읽기
        </button>
      </div>
    );

  if (!legacy.ready) return null;

  if (legacyWork(legacy.value))
    return <PoInspectionScreen poId={poId} layout="station" />;

  return (
    <WorkArea kind="inbound">
      <PoReceiveContent
        key={`${warehouseId ?? 'no-warehouse'}:${poId}`}
        poId={poId}
        prefs={prefs}
        print={print}
      />
    </WorkArea>
  );
}
