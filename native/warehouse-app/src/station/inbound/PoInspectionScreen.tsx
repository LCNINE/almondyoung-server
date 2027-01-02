import { useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { useWarehouse } from '../../app/warehouse-context';
import { errorMessage } from '../../core/data/errorMessage';
import { NumberPad } from '../../core/design/NumberPad';
import { ScreenHeader } from '../../core/design/ScreenHeader';
import { useHumanKeys, useScanner } from '../../core/hardware/scan/useScanner';
import { workSummary } from '../../core/operations/pendingWork';
import { useWorkDraft } from '../../core/operations/useWorkDraft';
import { WorkArea } from '../../core/operations/WorkBoundary';
import {
  finishAction,
  inspectionRequestLines,
  lineStatus,
  REASON_CHOICES,
  reasonsComplete,
  summarizeInspection,
  type Counts,
  type InspectionReason,
  type Reasons,
} from '../../domains/inbound/inspectionState';
import { useInspectPurchaseOrder } from '../../domains/inbound/mutations';
import { useExpectedArrivals } from '../../domains/inbound/queries';
import {
  playInboundSaved,
  playInboundSaveFailed,
  primeInboundSaveSound,
} from '../../domains/inbound/saveFeedback';
import { SaveToast, useSaveToast } from '../../domains/inbound/SaveToast';
import type {
  ExpectedArrivalLine,
  InspectPurchaseOrderInput,
  PurchaseOrderArrival,
} from '../../domains/inbound/types';
import { useSkuByBarcode } from '../../domains/inventory/useSkuByBarcode';

interface InspectionDraft {
  counts: Counts;
  reasons: Reasons;
  step: 'check' | 'diff' | 'done';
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

const INITIAL: InspectionDraft = {
  counts: {},
  reasons: {},
  step: 'check',
  submitted: null,
  done: null,
};

interface Sheet {
  skuId: string;
  how: 'scan' | 'tap';
  qty: number;
  typed: string | null;
}

type Layout = 'station' | 'handheld';

const STEPS = ['발주', '상품 찍기', '차이 확인', '완료'] as const;
const STEP_INDEX = { check: 1, diff: 2, done: 3 } as const;

function Stepper({ step }: { step: InspectionDraft['step'] }) {
  const current = STEP_INDEX[step];

  return (
    <ol className="flex flex-wrap items-center gap-2 text-sm">
      {STEPS.map((label, index) => {
        const done = index < current || step === 'done';
        const active = index === current && step !== 'done';

        return (
          <li
            key={label}
            className={`flex items-center gap-1.5 ${active ? 'font-extrabold text-[#18181b]' : done ? 'font-semibold text-[#15803d]' : 'text-[#a1a1aa]'}`}
          >
            <span
              className={`flex size-6 items-center justify-center rounded-full text-xs ${active ? 'bg-[#18181b] text-white' : done ? 'bg-[#16a34a] text-white' : 'bg-[#f4f4f5]'}`}
            >
              {done ? '✓' : index + 1}
            </span>
            {label}
            {index < STEPS.length - 1 ? (
              <span
                className={`mx-1 h-px w-6 ${done ? 'bg-[#16a34a]' : 'bg-[#e4e4e7]'}`}
              />
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

const ROW_LOOK = {
  pending: 'bg-white',
  match: 'bg-[#f0fdf4]',
  short:
    'bg-[#fef2f2] outline outline-[1.5px] -outline-offset-[1.5px] outline-[#fca5a5]',
  over: 'bg-[#fef2f2] outline outline-[1.5px] -outline-offset-[1.5px] outline-[#fca5a5]',
} as const;

const STATUS_COLOR = {
  pending: 'text-[#a1a1aa]',
  match: 'text-[#15803d]',
  short: 'text-[#dc2626]',
  over: 'text-[#dc2626]',
} as const;

function CountPanel({
  line,
  sheet,
  counted,
  layout,
  onChange,
  onSave,
  onClose,
}: {
  line: ExpectedArrivalLine;
  sheet: Sheet;
  counted: number;
  layout: Layout;
  onChange: (next: Sheet) => void;
  onSave: () => void;
  onClose: () => void;
}) {
  const handheld = layout === 'handheld';
  const [pad, setPad] = useState(false);
  const value = sheet.typed !== null ? Number(sheet.typed || 0) : sheet.qty;
  const expected = line.outstandingQty;
  const setQty = (qty: number) =>
    onChange({ ...sheet, qty: Math.max(0, qty), typed: null });
  const diffText =
    value === expected
      ? '예정과 같아요'
      : value < expected
        ? `예정보다 ${expected - value}개 적어요`
        : `예정보다 ${value - expected}개 많아요`;

  return (
    <section
      role={handheld ? 'dialog' : undefined}
      aria-label={`${line.skuName} 수량`}
      className={
        handheld
          ? 'fixed inset-x-0 bottom-0 z-40 max-h-[90vh] space-y-4 overflow-y-auto rounded-t-2xl bg-white p-5 shadow-[0_-8px_30px_rgba(0,0,0,0.15)]'
          : 'space-y-4 rounded-xl border border-[#e4e4e7] bg-white p-6'
      }
    >
      <div>
        <p className="text-lg font-bold text-[#18181b]">{line.skuName}</p>
        <p
          className={`text-xs ${sheet.how === 'scan' ? 'font-semibold text-[#15803d]' : 'text-[#71717a]'}`}
        >
          {sheet.how === 'scan' ? `찍음 · ${line.skuCode}` : '눌러서 고침'}
        </p>
      </div>

      <div>
        <p className="text-base font-semibold">몇 개 들어왔나요?</p>
        <p className="text-sm text-[#71717a]">
          {handheld
            ? `예정 ${expected}개 · 지금까지 ${counted}개 확인`
            : `예정 ${expected}개`}
        </p>
      </div>

      <div className="flex items-center justify-center gap-4">
        <button
          type="button"
          aria-label="하나 빼기"
          className="size-12 rounded-xl border border-[#d4d7dd] text-2xl"
          onClick={() => setQty(value - 1)}
        >
          −
        </button>
        <button
          type="button"
          aria-label="직접 입력"
          className={`min-w-24 text-center text-5xl font-extrabold ${pad ? 'border-b-[3px] border-[#18181b]' : 'border-b-2 border-dashed border-[#d4d4d8]'}`}
          onClick={() => {
            if (pad) onChange({ ...sheet, qty: value, typed: null });
            else onChange({ ...sheet, typed: '' });
            setPad(!pad);
          }}
        >
          <span data-testid="count-value">{value}</span>
          <span className="ml-1 text-lg font-semibold">개</span>
        </button>
        <button
          type="button"
          aria-label="하나 더하기"
          className="size-12 rounded-xl border border-[#d4d7dd] text-2xl"
          onClick={() => setQty(value + 1)}
        >
          +
        </button>
      </div>
      <p className="text-center text-xs text-[#71717a]">
        {pad ? '새 수량을 누르세요' : '눌러서 직접 입력'}
      </p>

      {pad ? (
        <NumberPad
          value={value}
          getValue={() => value}
          onChange={(next) => onChange({ ...sheet, typed: String(next) })}
        />
      ) : null}

      <div className="grid grid-cols-3 gap-2">
        <button
          type="button"
          className="h-11 rounded-lg border border-[#d4d7dd] text-sm font-semibold"
          onClick={() => setQty(0)}
        >
          0개
        </button>
        <button
          type="button"
          className="h-11 rounded-lg border border-[#d4d7dd] text-sm font-semibold"
          onClick={() => setQty(value + 10)}
        >
          +10
        </button>
        <button
          type="button"
          className="h-11 rounded-lg border border-[#d4d7dd] text-sm font-semibold"
          onClick={() => setQty(expected)}
        >
          예정 수량 {expected}개
        </button>
      </div>

      <p
        className={`text-center text-sm font-semibold ${value === expected ? 'text-[#15803d]' : 'text-[#dc2626]'}`}
      >
        {diffText}
      </p>

      <div className="flex gap-2">
        <button
          type="button"
          className="h-14 flex-1 rounded-[14px] border border-[#d4d7dd] bg-white text-base font-semibold"
          onClick={onClose}
        >
          닫기
          {handheld ? null : (
            <kbd aria-hidden className="ml-1 text-xs text-[#a1a1aa]">
              Esc
            </kbd>
          )}
        </button>
        <button
          type="button"
          className="h-14 flex-[1.4] rounded-[14px] bg-[#18181b] text-base font-extrabold text-white"
          onClick={onSave}
        >
          {value}개 확인
          {handheld ? null : (
            <kbd aria-hidden className="ml-1 text-xs text-[#a1a1aa]">
              Enter
            </kbd>
          )}
        </button>
      </div>
    </section>
  );
}

export function InspectionDoneCard({
  title,
  done,
  onLeave,
}: {
  title: string;
  done: NonNullable<InspectionDraft['done']>;
  onLeave: (to: '/inbound' | '/putaway') => void;
}) {
  const stats = [
    { label: '확인', value: done.counted, warn: false },
    { label: '부족', value: done.short, warn: done.short > 0 },
    { label: '초과', value: done.over, warn: done.over > 0 },
  ];

  return (
    <div className="mx-auto flex max-w-[520px] flex-col items-center rounded-2xl border border-[#e4e4e7] bg-white p-8 text-center">
      <span className="flex size-20 items-center justify-center rounded-full bg-[#16a34a] text-4xl text-white">
        ✓
      </span>
      <h2 className="mt-4 text-2xl font-extrabold">입고 검수 완료</h2>
      <p className="text-sm text-[#71717a]">{title}</p>
      <dl className="mt-5 grid w-full grid-cols-3 gap-2">
        {stats.map((stat) => (
          <div key={stat.label} className="rounded-xl bg-[#f4f4f5] py-3">
            <dt className="text-xs text-[#71717a]">{stat.label}</dt>
            <dd
              className={`text-xl font-extrabold ${stat.warn ? 'text-[#dc2626]' : ''}`}
            >
              {stat.value}개
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 w-full rounded-xl bg-[#f4f4f5] px-4 py-3.5 text-left text-sm leading-normal">
        <b>상품을 입고존에 놓으세요.</b>
        <br />
        적치 대기 {done.received}개로 넘어가요. 선반에 올리면 출고할 수 있어요.
      </p>
      <div className="mt-6 flex w-full gap-2.5">
        <button
          type="button"
          className="h-14 flex-1 rounded-[14px] border border-[#d4d7dd] bg-white text-base font-semibold"
          onClick={() => onLeave('/inbound')}
        >
          다른 발주 검수
        </button>
        <button
          type="button"
          className="h-14 flex-[1.4] rounded-[14px] bg-[#18181b] text-[17px] font-extrabold text-white"
          onClick={() => onLeave('/putaway')}
        >
          바로 적치하기
        </button>
      </div>
    </div>
  );
}

function PoInspectionContent({
  poId,
  layout,
}: {
  poId: string;
  layout: Layout;
}) {
  const handheld = layout === 'handheld';
  const { warehouseId, isSet } = useWarehouse();
  const navigate = useNavigate();
  const arrivals = useExpectedArrivals(warehouseId);
  const lookup = useSkuByBarcode();
  const inspect = useInspectPurchaseOrder();
  const toast = useSaveToast();
  const draft = useWorkDraft<InspectionDraft>(
    `po-inspect:${warehouseId}:${poId}`,
    INITIAL
  );
  const [sheet, setSheetState] = useState<Sheet | null>(null);
  const sheetRef = useRef(sheet);
  const setSheet = (next: Sheet | null) => {
    sheetRef.current = next;
    setSheetState(next);
  };

  const purchaseOrder = (arrivals.data?.arrivals ?? []).find(
    (arrival): arrival is PurchaseOrderArrival =>
      arrival.source === 'purchase_order' && arrival.documentId === poId
  );
  const lines = purchaseOrder?.lines ?? [];
  const inspectionLines = lines.map((line) => ({
    skuId: line.skuId,
    expected: line.outstandingQty,
  }));
  const { counts, reasons, step } = draft.value;
  const summary = summarizeInspection(inspectionLines, counts);
  const action = finishAction(summary);
  const lineOf = (skuId: string) => lines.find((line) => line.skuId === skuId);
  const sending = inspect.isPending || draft.value.submitted !== null;
  const resumed = useRef(false);
  const latest = useRef({ lines, counts });
  latest.current = { lines, counts };

  function openSheet(skuId: string, how: Sheet['how']) {
    const line = latest.current.lines.find((item) => item.skuId === skuId);
    if (!line) return;

    setSheet({
      skuId,
      how,
      qty: latest.current.counts[skuId] ?? line.outstandingQty,
      typed: null,
    });
  }

  function saveSheet() {
    const current = sheetRef.current;
    const line = current ? lineOf(current.skuId) : undefined;
    if (!current || !line) return;

    const qty =
      current.typed !== null ? Number(current.typed || 0) : current.qty;
    const status = lineStatus(line.outstandingQty, qty);
    setSheet(null);
    void draft
      .update((prev) => ({
        ...prev,
        counts: { ...prev.counts, [current.skuId]: qty },
      }))
      .catch(() => {});
    toast.show({
      kind: status.kind === 'match' ? 'ok' : 'warn',
      detail: `${line.skuName} ${qty}개 확인${status.kind === 'match' ? '' : ` · ${status.text}`}`,
    });
  }

  useScanner((event) => {
    if (step !== 'check' || sending) return;

    void lookup
      .mutateAsync(event.code)
      .then((skus) => {
        const line = latest.current.lines.find(
          (item) => item.skuId === skus[0]?.id
        );
        if (!line) {
          toast.show({ kind: 'warn', detail: '이 발주에 없는 상품이에요' });
          return;
        }

        openSheet(line.skuId, 'scan');
      })
      .catch(() =>
        toast.show({
          kind: 'warn',
          detail: '상품을 확인하지 못했어요. 다시 찍어 주세요',
        })
      );
  });

  useHumanKeys(
    sheet && step === 'check'
      ? (key) => {
          const current = sheetRef.current;
          if (!current) return;

          if (/^\d$/.test(key))
            setSheet({
              ...current,
              typed: `${current.typed ?? ''}${key}`.replace(/^0+(?=\d)/, ''),
            });
          else if (key === 'Backspace')
            setSheet({
              ...current,
              typed: (current.typed ?? String(current.qty)).slice(0, -1),
            });
          else if (key === 'Enter') saveSheet();
          else if (key === 'Escape') setSheet(null);
        }
      : null
  );

  async function submit(submitted: NonNullable<InspectionDraft['submitted']>) {
    if (!warehouseId) return;

    try {
      const result = await inspect.mutateAsync({
        poId,
        warehouseId,
        idempotencyKey: submitted.key,
        lines: submitted.lines,
        summary: submitted.summary,
      });
      playInboundSaved();
      await draft.update((prev) => ({
        ...prev,
        step: 'done',
        submitted: null,
        done: {
          ...submitted.totals,
          received: result.lines.reduce(
            (total, line) => total + line.receivedQty + line.extraQty,
            0
          ),
        },
      }));
    } catch {
      playInboundSaveFailed();
      await draft
        .update((prev) => ({ ...prev, submitted: null }))
        .catch(() => {});
    }
  }

  async function confirm() {
    if (sending) return;

    primeInboundSaveSound();
    resumed.current = true;
    const submitted = {
      key: crypto.randomUUID(),
      lines: inspectionRequestLines(inspectionLines, counts, reasons),
      summary: workSummary(
        lines.map((line) => ({
          name: line.skuName,
          quantity: counts[line.skuId] ?? 0,
        }))
      ),
      totals: {
        counted: summary.countedTotal,
        short: summary.shortTotal,
        over: summary.overTotal,
      },
    };
    await draft.update((prev) => ({ ...prev, submitted }));
    await submit(submitted);
  }

  useEffect(() => {
    if (resumed.current || !draft.ready || !draft.value.submitted) return;

    resumed.current = true;
    void submit(draft.value.submitted);
  });

  async function leave(to: '/inbound' | '/putaway') {
    await draft.update(() => INITIAL).catch(() => {});
    void navigate({ to });
  }

  const title = purchaseOrder?.supplier?.name ?? '발주 검수';

  if (!isSet) {
    return (
      <p className="rounded-xl border border-[#e4e4e7] bg-white px-6 py-5 text-sm text-[#71717a]">
        창고를 먼저 선택해 주세요.
      </p>
    );
  }

  if (step === 'done' && draft.value.done) {
    return (
      <div className="space-y-6" aria-busy={!draft.ready}>
        <Stepper step="done" />
        <InspectionDoneCard
          title={title}
          done={draft.value.done}
          onLeave={(to) => void leave(to)}
        />
      </div>
    );
  }

  const header = (
    <>
      <SaveToast toast={toast.toast} />
      <ScreenHeader title={title} backTo="/inbound" />
      <Stepper step={step} />
      {draft.error ? (
        <p role="alert">작업을 저장하지 못했어요. 저장 공간을 확인해 주세요.</p>
      ) : null}
    </>
  );

  if (step === 'diff') {
    const diffLines = lines.filter((line) =>
      summary.diffSkuIds.includes(line.skuId)
    );
    const ready = reasonsComplete(inspectionLines, counts, reasons);

    return (
      <div className="space-y-5" aria-busy={!draft.ready}>
        {header}
        <div>
          <h2 className="text-xl font-extrabold">예정과 다른 상품이 있어요</h2>
          <p className="text-sm text-[#71717a]">
            상품마다 이유를 골라 주세요 · 발주 담당자가 확인해요
          </p>
        </div>
        <ul className="space-y-3">
          {diffLines.map((line) => {
            const counted = counts[line.skuId] ?? 0;
            const status = lineStatus(line.outstandingQty, counted);
            const choices =
              counted < line.outstandingQty
                ? REASON_CHOICES.short
                : REASON_CHOICES.over;

            return (
              <li
                key={line.skuId}
                className="rounded-xl border border-[#fca5a5] bg-white p-4"
              >
                <div className="flex items-center justify-between">
                  <div>
                    <p className="font-semibold">{line.skuName}</p>
                    <p className="text-xs text-[#71717a]">
                      예정 {line.outstandingQty} · 확인 {counted}
                    </p>
                  </div>
                  <span className="font-bold text-[#dc2626]">
                    {status.text}
                  </span>
                </div>
                <div
                  role="group"
                  aria-label={line.skuName}
                  className="mt-3 flex gap-2"
                >
                  {choices.map((choice) => {
                    const on = reasons[line.skuId] === choice.value;

                    return (
                      <button
                        key={choice.value}
                        type="button"
                        aria-pressed={on}
                        disabled={sending}
                        className={`h-10 rounded-lg px-4 text-sm font-semibold ${on ? 'border border-[#18181b] bg-[#18181b] text-white' : 'border border-[#d4d7dd] bg-white text-[#3f3f46]'}`}
                        onClick={() =>
                          void draft
                            .update((prev) => ({
                              ...prev,
                              reasons: {
                                ...prev.reasons,
                                [line.skuId]: choice.value as InspectionReason,
                              },
                            }))
                            .catch(() => {})
                        }
                      >
                        {choice.label}
                      </button>
                    );
                  })}
                </div>
              </li>
            );
          })}
        </ul>
        {inspect.isError ? (
          <p role="alert" className="text-sm text-[#dc2626]">
            {errorMessage(inspect.error, 'po-receive')}
          </p>
        ) : null}
        <div className="flex gap-2.5">
          <button
            type="button"
            disabled={sending}
            className="h-14 flex-1 rounded-[14px] border border-[#d4d7dd] bg-white font-semibold"
            onClick={() =>
              void draft
                .update((prev) => ({ ...prev, step: 'check' }))
                .catch(() => {})
            }
          >
            ← 다시 찍기
          </button>
          <button
            type="button"
            disabled={!ready || sending}
            className="h-14 flex-[1.4] rounded-[14px] bg-[#18181b] font-extrabold text-white disabled:bg-[#d4d4d8]"
            onClick={() => void confirm()}
          >
            {sending
              ? '저장하고 있어요'
              : ready
                ? '이대로 입고 확정'
                : '이유를 모두 골라 주세요'}
          </button>
        </div>
      </div>
    );
  }

  const openLine = sheet ? lineOf(sheet.skuId) : undefined;
  const ordered = summary.order
    .map((skuId) => lineOf(skuId))
    .filter((line): line is ExpectedArrivalLine => line !== undefined);
  const allMatch =
    summary.seenKinds === summary.kinds && summary.diffSkuIds.length === 0;

  return (
    <div className="space-y-5" aria-busy={!draft.ready || arrivals.isLoading}>
      {header}

      <div
        className={
          handheld
            ? 'space-y-3 rounded-xl border border-[#e4e4e7] bg-white p-4'
            : 'flex items-end justify-between gap-6 rounded-xl border border-[#e4e4e7] bg-white p-6'
        }
      >
        <div>
          <h2 className={`font-extrabold ${handheld ? 'text-xl' : 'text-2xl'}`}>
            {allMatch ? '모두 맞아요' : '상품 바코드를 찍으세요'}
          </h2>
          <p className="text-sm text-[#71717a]">
            {allMatch
              ? '아래 버튼으로 검수를 끝내세요'
              : handheld
                ? '찍으면 수량을 묻고 · 바코드 없는 상품은 눌러서 확인'
                : '찍으면 오른쪽에서 수량을 확인해요'}
          </p>
        </div>
        <div className={handheld ? '' : 'w-72 text-right'}>
          <p className="text-xs text-[#71717a]">남은 수량</p>
          <p className="text-4xl font-extrabold">
            {summary.remaining}
            <span className="ml-1 text-base font-semibold">개</span>
          </p>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-[#f4f4f5]">
            <div
              className="h-full bg-[#16a34a]"
              style={{
                width: `${summary.expectedTotal ? Math.round((summary.confirmedTotal / summary.expectedTotal) * 100) : 0}%`,
              }}
            />
          </div>
          <p className="mt-1 flex justify-between text-xs text-[#71717a]">
            <span>
              확인 {summary.confirmedTotal} / 예정 {summary.expectedTotal}개
            </span>
            <span>{`${summary.seenKinds} / ${summary.kinds}종 확인`}</span>
          </p>
        </div>
      </div>

      {arrivals.isError ? (
        <p role="alert" className="text-sm text-[#dc2626]">
          {errorMessage(arrivals.error, 'po-receive')}
        </p>
      ) : null}

      <div
        className={
          handheld ? 'space-y-3' : 'grid grid-cols-[minmax(0,1fr)_380px] gap-5'
        }
      >
        <div className="space-y-3">
          {handheld ? (
            <ul className="space-y-2" inert={sheet !== null}>
              {ordered.map((line) => {
                const counted = counts[line.skuId];
                const status = lineStatus(line.outstandingQty, counted);

                return (
                  <li key={line.skuId}>
                    <button
                      type="button"
                      aria-label={line.skuName}
                      className={`flex w-full items-center gap-3 rounded-xl border border-[#e3e6ea] px-4 py-3 text-left ${ROW_LOOK[status.kind]}`}
                      onClick={() => openSheet(line.skuId, 'tap')}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold">
                          {line.skuName}
                        </span>
                        <span className="block font-mono text-xs text-[#71717a]">
                          {line.skuCode}
                        </span>
                      </span>
                      <span className="text-right">
                        <span className="block text-lg font-extrabold">
                          {counted ?? 0}
                          <span className="text-sm font-semibold text-[#71717a]">
                            {' '}
                            / {line.outstandingQty}
                          </span>
                        </span>
                        <span
                          className={`block text-xs font-semibold ${STATUS_COLOR[status.kind]}`}
                        >
                          {status.text}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <table className="w-full overflow-hidden rounded-xl border border-[#e4e4e7] bg-white text-sm">
              <thead className="bg-[#f4f4f5] text-left text-xs text-[#71717a]">
                <tr>
                  <th className="px-4 py-2.5">상품</th>
                  <th className="px-4 py-2.5">바코드</th>
                  <th className="px-4 py-2.5 text-right">예정</th>
                  <th className="px-4 py-2.5 text-right">확인</th>
                  <th className="px-4 py-2.5">상태</th>
                </tr>
              </thead>
              <tbody>
                {ordered.map((line) => {
                  const counted = counts[line.skuId];
                  const status = lineStatus(line.outstandingQty, counted);
                  const open = sheet?.skuId === line.skuId;

                  return (
                    <tr
                      key={line.skuId}
                      aria-label={line.skuName}
                      className={`cursor-pointer border-t border-[#e4e4e7] ${open ? 'bg-[#f4f4f5] shadow-[inset_4px_0_0_#18181b]' : ROW_LOOK[status.kind]}`}
                      onClick={() => openSheet(line.skuId, 'tap')}
                    >
                      <td className="px-4 py-3 font-semibold">
                        {line.skuName}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-[#71717a]">
                        {line.skuCode}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {line.outstandingQty}
                      </td>
                      <td className="px-4 py-3 text-right font-bold">
                        {counted ?? '-'}
                      </td>
                      <td
                        className={`px-4 py-3 font-semibold ${STATUS_COLOR[status.kind]}`}
                      >
                        {status.text}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {lines.length > 0 ? (
            <button
              type="button"
              disabled={sending || !draft.ready}
              className={`h-14 w-full rounded-[14px] text-base font-extrabold ${action.primary ? 'bg-[#18181b] text-white' : 'border border-[#d4d7dd] bg-white text-[#3f3f46]'}`}
              onClick={() => {
                setSheet(null);
                if (action.kind === 'complete') {
                  void confirm();
                  return;
                }

                void draft
                  .update((prev) => ({
                    ...prev,
                    step: 'diff',
                    counts: Object.fromEntries(
                      lines.map((line) => [
                        line.skuId,
                        prev.counts[line.skuId] ?? 0,
                      ])
                    ),
                  }))
                  .catch(() => {});
              }}
            >
              {sending ? '저장하고 있어요' : action.label}
            </button>
          ) : arrivals.isSuccess ? (
            <p className="text-sm text-[#71717a]">남은 발주 품목이 없어요.</p>
          ) : null}
          {inspect.isError ? (
            <p role="alert" className="text-sm text-[#dc2626]">
              {errorMessage(inspect.error, 'po-receive')}
            </p>
          ) : null}
        </div>

        {sheet && openLine ? (
          <>
            {handheld ? (
              <div
                aria-hidden
                className="fixed inset-0 z-30 bg-black/40"
                onClick={() => setSheet(null)}
              />
            ) : null}
            <CountPanel
              key={sheet.skuId}
              line={openLine}
              sheet={sheet}
              counted={counts[sheet.skuId] ?? 0}
              layout={layout}
              onChange={(next) => setSheet(next)}
              onSave={saveSheet}
              onClose={() => setSheet(null)}
            />
          </>
        ) : handheld ? null : (
          <section className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#d4d4d8] bg-white p-6 text-center">
            <p className="text-lg font-bold">상품을 찍으세요</p>
            <p className="text-sm text-[#71717a]">
              찍은 상품의 수량을 여기서 확인해요
            </p>
            <p className="text-sm text-[#71717a]">
              바코드 없는 상품은 왼쪽 목록에서 눌러요
            </p>
            <dl className="mt-5 space-y-1.5 text-sm text-[#52525b]">
              <div>
                <dt className="inline font-mono font-semibold">Enter</dt>{' '}
                <dd className="inline">예정 수량 그대로 확인</dd>
              </div>
              <div>
                <dt className="inline font-mono font-semibold">숫자 + Enter</dt>{' '}
                <dd className="inline">그 수량으로 확인</dd>
              </div>
              <div>
                <dt className="inline font-mono font-semibold">Esc</dt>{' '}
                <dd className="inline">닫기</dd>
              </div>
            </dl>
          </section>
        )}
      </div>
    </div>
  );
}

export function PoInspectionScreen({
  poId,
  layout = 'station',
}: {
  poId: string;
  layout?: Layout;
}) {
  const { warehouseId } = useWarehouse();

  return (
    <WorkArea kind="inbound">
      <PoInspectionContent
        key={`${warehouseId ?? 'no-warehouse'}:${poId}`}
        poId={poId}
        layout={layout}
      />
    </WorkArea>
  );
}
