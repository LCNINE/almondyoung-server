import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  Check,
  CircleHelp,
  Package,
  Printer,
  ScanLine,
  Undo2,
  X,
} from 'lucide-react';
import { Button } from '../../core/design/Button';
import { cn } from '../../core/design/cn';
import { SCAN_STORAGE_MESSAGE } from '../../core/hardware/scan/useWorkScanQueue';
import type { ScanEvent } from '../../core/hardware/scan/ScanProvider';
import {
  useScanEmit,
  useScanObserver,
} from '../../core/hardware/scan/useScanner';
import {
  formatTrackingNo,
  splitShareLines,
  type InspectionRow,
} from '../../domains/outbound/inspection';
import type { SplitShare } from '../../domains/outbound/types';
import type { LabelItemChange } from '../../domains/outbound/waybillLabel';
import { bigTextPx, type LastBox } from './model';
import { clockOf, type RecentEntry, type RecentKind } from './recent';
import { UNCERTAIN_SCAN_MESSAGE } from './useInspectionBox';

const CARD = 'rounded-xl border border-[#e4e4e7] bg-white';

/** 출고 검수 작업 영역 — 왼쪽 송장 카드, 오른쪽 스캔칸·표·최근. 셸 <main> 이 이미 여백을 준다 */
export function WorkGrid({
  left,
  right,
  intake,
}: {
  left: ReactNode;
  right: ReactNode;
  intake?: 'open' | 'blocked';
}) {
  return (
    <div
      data-intake={intake}
      className="grid h-full min-h-0 grid-cols-[minmax(290px,.76fr)_minmax(480px,1.85fr)] gap-[22px] max-[700px]:flex max-[700px]:flex-col"
    >
      <section className="flex min-h-0 min-w-0 flex-col gap-4">{left}</section>
      <section className="flex min-h-0 min-w-0 flex-col gap-4">{right}</section>
    </div>
  );
}

const CARRIER_NAMES: Record<string, string> = { HANJIN: '한진택배' };

export function carrierName(code: string | null | undefined): string {
  if (!code) return '';

  return CARRIER_NAMES[code] ?? code;
}

interface ShipmentFacts {
  trackingNo: string;
  recipient: string;
  carrier?: string | null;
  ownerName?: string | null;
  split?: SplitShare | null;
}

function ShipmentSummary({
  trackingNo,
  recipient,
  carrier,
  ownerName,
  split,
}: ShipmentFacts) {
  const share = splitShareLines(split);
  const carrierLabel = carrierName(carrier);

  return (
    <div className="flex flex-col">
      <div className="text-xs text-[#71717a]">현재 검수 중인 송장</div>
      <h2 className="mt-3 text-[25px] leading-tight font-[650] tracking-[-0.7px] tabular-nums">
        {formatTrackingNo(trackingNo)}
      </h2>
      <div className="mt-2.5 text-xs text-[#71717a]">
        <span>{recipient}</span>
        {carrierLabel ? (
          <>
            <span className="mx-[5px] text-[#a1a1aa]">·</span>
            <span>{carrierLabel}</span>
          </>
        ) : null}
      </div>
      {ownerName ? (
        <div className="mt-3 self-start rounded-[5px] bg-[#27272a] px-2.5 py-1.5 text-[13px] font-semibold text-white">
          위탁 · {ownerName}
        </div>
      ) : null}
      {share ? (
        <div
          aria-label="나눈 상자"
          className="mt-3 rounded-lg bg-[#eff6ff] px-3 py-2 text-[#2563eb]"
        >
          <div className="text-sm font-semibold">{share.title}</div>
          <div className="text-xs">{share.detail}</div>
        </div>
      ) : null}
    </div>
  );
}

const DOT = <span className="mx-1.5 text-[#a1a1aa]">·</span>;

export function ShipmentMeta({
  work,
  trackingNo,
  recipient,
  carrier,
  ownerName,
  split,
  batch,
}: ShipmentFacts & {
  work: string;
  batch?: { done: number; total: number } | null;
}) {
  const share = splitShareLines(split);
  const carrierLabel = carrierName(carrier);

  return (
    <div className="flex flex-wrap items-center gap-y-1.5">
      <span className="font-semibold">{work}</span>
      {DOT}
      <span>송장</span>
      <h2 className="ml-1 text-base font-bold text-[#18181b] tabular-nums">
        {formatTrackingNo(trackingNo)}
      </h2>
      {DOT}
      <span>{recipient}</span>
      {carrierLabel ? (
        <>
          {DOT}
          <span>{carrierLabel}</span>
        </>
      ) : null}
      {batch ? (
        <>
          {DOT}
          <span>
            배치 {batch.total}상자 중 {Math.min(batch.done + 1, batch.total)}
            번째
          </span>
        </>
      ) : null}
      {ownerName ? (
        <span className="ml-2.5 rounded-[5px] bg-[#27272a] px-2 py-1 text-xs font-semibold text-white">
          위탁 · {ownerName}
        </span>
      ) : null}
      {share ? (
        <span
          aria-label="나눈 상자"
          className="ml-2.5 rounded-[5px] bg-[#eff6ff] px-2 py-1 text-xs text-[#1d4ed8]"
        >
          <strong className="font-semibold">{share.title}</strong>
          {' · '}
          {share.detail}
        </span>
      ) : null}
    </div>
  );
}

export function BoxCard(props: ShipmentFacts) {
  return (
    <div className={cn(CARD, 'shrink-0 p-[22px]')}>
      <ShipmentSummary {...props} />
    </div>
  );
}

export const placeName = (code: string) =>
  /^receiving[_-]?default$/i.test(code) ? '입고 기본존' : code;

export interface ScanFeedback {
  message: string;
  detail?: string;
  item?: string;
  unapplied?: boolean;
}

export function SummaryFoot({ feedback }: { feedback: ScanFeedback | null }) {
  const base =
    'flex min-h-[85px] shrink-0 items-center gap-2 border-t border-[#e4e4e7] pt-4';

  if (!feedback) return null;

  const rejected = [feedback.item, feedback.detail].filter(Boolean).join(' ');

  return (
    <div role="alert" aria-atomic="true" className={cn(base, 'text-[#b42318]')}>
      <div className="min-w-0">
        <strong className="block text-sm leading-normal font-[650] tracking-[-0.2px]">
          {feedback.message}
        </strong>
        {rejected ? (
          <span className="mt-1 block text-xs leading-normal [overflow-wrap:anywhere]">
            {rejected}
          </span>
        ) : null}
        {feedback.unapplied ? (
          <small className="mt-[3px] block text-[11px] leading-[1.6]">
            수량 미반영 · 다음 상품을 스캔해 주세요.
          </small>
        ) : null}
      </div>
    </div>
  );
}

export function ScanField({
  placeholder,
  children,
  openWith,
  disabled,
}: {
  placeholder: string;
  children?: ReactNode;
  openWith?: { text: string; at: number } | null;
  disabled?: boolean;
}) {
  const [last, setLast] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const emit = useScanEmit();
  useScanObserver(useCallback((e: ScanEvent) => setLast(e.code), []));

  useEffect(() => {
    if (openWith) setDraft(openWith.text);
  }, [openWith]);

  const box =
    'flex min-h-[84px] w-full shrink-0 items-center gap-3.5 rounded-2xl border-[3px] border-[#1d4ed8] bg-white px-6 text-left';
  const icon = (
    <ScanLine
      className="h-[30px] w-[30px] shrink-0 text-[#1d4ed8]"
      aria-hidden
    />
  );

  if (children) {
    return (
      <div className={box}>
        {icon}
        {children}
      </div>
    );
  }

  if (draft !== null) {
    return (
      <form
        className={box}
        onSubmit={(e) => {
          e.preventDefault();
          const code = draft.trim();
          setDraft(null);
          if (code) emit({ code, source: 'hid', at: Date.now() });
        }}
      >
        {icon}
        <input
          autoFocus
          data-manual-scan
          aria-label="바코드 번호 직접 넣기"
          value={draft}
          autoComplete="off"
          placeholder="바코드 번호를 넣고 Enter"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => setDraft((now) => (now ? now : null))}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setDraft(null);
          }}
          className="min-w-0 flex-1 bg-transparent text-[28px] font-bold tabular-nums text-[#18181b] outline-none placeholder:text-xl placeholder:text-[#a1a1aa]"
        />
        <span className="shrink-0 text-[15px] text-[#3f3f46]">Esc 닫기</span>
      </form>
    );
  }

  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label="바코드 직접 넣기"
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => setDraft('')}
      className={cn(box, 'disabled:opacity-60')}
    >
      {icon}
      {last ? (
        <span
          aria-label="마지막으로 찍은 바코드"
          className="min-w-0 flex-1 truncate text-[28px] font-bold tabular-nums text-[#18181b]"
        >
          {last}
        </span>
      ) : (
        <span className="min-w-0 flex-1 truncate text-xl font-bold text-[#a1a1aa]">
          {placeholder}
        </span>
      )}
      <span className="shrink-0 text-[15px] text-[#3f3f46]">
        눌러서 직접 넣기
      </span>
    </button>
  );
}

const HUGE =
  'text-[86px] leading-[1.1] font-[650] tracking-[-4px] whitespace-nowrap tabular-nums max-[700px]:text-[68px]';

export type BigPanelContent =
  | { kind: 'alert'; message: string; detail?: string; item?: string }
  | { kind: 'notice'; title: string; message?: string }
  | { kind: 'quantity'; value: string };

/** 검수 밖 화면(새 송장·뺄 상품·빠진 박스·송장 대기, 입고·반품 스테이션)의 큰 칸 — 오류·안내·수량 하나 */
export function BigPanel({ content }: { content: BigPanelContent }) {
  const base =
    'flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-xl p-7 text-center';

  switch (content.kind) {
    case 'alert':
      return (
        <div
          role="alert"
          className={cn(
            base,
            'border-2 border-[#aa4037] bg-[#fff4f1] text-[#aa4037]'
          )}
        >
          <div className="text-2xl font-bold break-keep">{content.message}</div>
          {content.item ? (
            <div className="text-lg font-semibold text-[#27272a]">
              {content.item}
            </div>
          ) : null}
          {content.detail ? (
            <div className="text-base font-semibold tabular-nums">
              {content.detail}
            </div>
          ) : null}
        </div>
      );
    case 'notice':
      return (
        <div
          role="status"
          className={cn(base, 'border border-[#e4e4e7] bg-white')}
        >
          <div className="text-[28px] font-bold tracking-[-0.8px]">
            {content.title}
          </div>
          {content.message ? (
            <div className="text-sm text-[#71717a]">{content.message}</div>
          ) : null}
        </div>
      );
    case 'quantity':
      return (
        <div
          role="status"
          aria-label="수량"
          className={cn(base, 'border-2 border-[#2563eb] bg-white')}
        >
          <div className="text-sm font-semibold text-[#2563eb]">수량</div>
          <div
            className={cn(HUGE, 'text-[#2563eb]')}
            style={{ fontSize: Math.min(86, bigTextPx(content.value || '_')) }}
          >
            {content.value || '_'}
          </div>
        </div>
      );
  }
}

const TH =
  'bg-[#fafafa] px-5 py-3 text-left text-[11px] font-medium whitespace-nowrap text-[#71717a]';
const TD = 'border-t border-[#e4e4e7] px-5 py-4 align-middle';

/** 위치 하나면 코드만, 나뉜 줄은 위치마다 한 줄 + 위치별 수량 — 코드 중간에서 꺾이지 않게 */
export function LocationCell({
  locations,
}: {
  locations: InspectionRow['locations'];
}) {
  if (locations.length === 0) return <>—</>;
  if (locations.length === 1)
    return (
      <span className="whitespace-nowrap">{placeName(locations[0].code)}</span>
    );

  return (
    <ul className="list-none">
      {locations.map((location) => (
        <li key={location.code} className="whitespace-nowrap">
          {placeName(location.code)} ×{location.qty}
        </li>
      ))}
    </ul>
  );
}

function PanelHead({ title, meta }: { title: string; meta?: string }) {
  return (
    <div className="flex shrink-0 items-center justify-between gap-2.5 border-b border-[#e4e4e7] px-[22px] py-[19px]">
      <h3 className="text-[15px] font-semibold">{title}</h3>
      {meta ? <small className="text-xs text-[#71717a]">{meta}</small> : null}
    </div>
  );
}

/** 송장이 바뀐 줄 `위치 | 상품 | 송장 → 지금`(목업 ④) */
export function ChangeTable({
  changes,
}: {
  changes: readonly LabelItemChange[];
}) {
  return (
    <section
      className={cn(CARD, 'flex min-h-0 flex-1 flex-col overflow-hidden')}
    >
      <PanelHead title="송장이 바뀐 상품" />
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr>
              <th className={TH}>로케이션</th>
              <th className={TH}>상품</th>
              <th className={cn(TH, 'text-right')}>송장 → 지금</th>
            </tr>
          </thead>
          <tbody>
            {changes.map((change) => (
              <tr key={`${change.locationCode}-${change.skuId}`}>
                <td
                  className={cn(TD, 'text-xs whitespace-nowrap tabular-nums')}
                >
                  {change.locationCode}
                </td>
                <td className={cn(TD, 'font-semibold')}>{change.name}</td>
                <td className={cn(TD, 'text-right text-lg tabular-nums')}>
                  <span className="text-[#71717a] line-through">
                    {change.printedQty}
                  </span>{' '}
                  → <strong>{change.currentQty}</strong>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const RECENT_ICON: Record<RecentKind, typeof Check> = {
  waybill: ScanLine,
  scan: Check,
  returned: Undo2,
  shipped: Package,
  printed: Printer,
  error: X,
  check: CircleHelp,
};
const RECENT_TONE: Record<RecentKind, string> = {
  waybill: 'text-[#2563eb]',
  scan: 'text-[#2563eb]',
  returned: 'text-[#9a681c]',
  shipped: 'text-[#2563eb]',
  printed: 'text-[#9a681c]',
  error: 'text-[#b42318]',
  check: 'text-[#9a681c]',
};

function recentText(entry: RecentEntry): string {
  if (entry.kind === 'shipped')
    return `${formatTrackingNo(entry.text)} 출고 완료`;
  if (entry.kind === 'printed')
    return `${formatTrackingNo(entry.text)} 새 송장 출력`;
  if (entry.kind === 'waybill') return formatTrackingNo(entry.text);
  if (entry.kind === 'check')
    return `${formatTrackingNo(entry.text)} 처리 여부 확인 중 — 아래 «확인할 일»`;

  return entry.text;
}

/** 최근 스캔 — 비었으면 그리지 않는다(U2) */
export function RecentList({
  entries,
  grow = false,
}: {
  entries: readonly RecentEntry[];
  grow?: boolean;
}) {
  if (entries.length === 0) return null;

  return (
    <ol
      aria-label="최근 스캔"
      className={cn(
        'list-none overflow-hidden rounded-[10px] border border-[#e4e4e7] bg-white px-[19px] py-1.5 text-xs text-[#71717a]',
        grow ? 'min-h-0 flex-1' : 'max-h-[172px] shrink-0'
      )}
    >
      {entries.map((entry) => {
        const Icon = RECENT_ICON[entry.kind];

        return (
          <li
            key={entry.id}
            className={cn(
              'grid h-10 grid-cols-[64px_26px_minmax(0,1fr)_auto] items-center border-b border-[#f0f0f1] last:border-b-0',
              entry.kind === 'error' && 'font-semibold text-[#b42318]'
            )}
          >
            <span className="tabular-nums">{clockOf(entry.at)}</span>
            <Icon
              className={cn('h-4 w-4', RECENT_TONE[entry.kind])}
              aria-hidden
            />
            <span
              className={cn(
                'flex min-w-0 items-center',
                entry.kind !== 'error' && 'text-[#27272a]'
              )}
            >
              {entry.kind === 'returned' ? (
                <span className="mr-1.5 shrink-0 rounded bg-[#fff1d9] px-1.5 py-0.5 text-[11px] font-semibold text-[#9a681c]">
                  되돌림
                </span>
              ) : null}
              <span className="truncate">{recentText(entry)}</span>
            </span>
            <span className="font-semibold tabular-nums text-[#27272a]">
              {entry.qty
                ? `${entry.kind === 'returned' ? '−' : '+'}${entry.qty}`
                : ''}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** 송장 대기 위의 직전 박스(목업 ①) — 출고 완료, 또는 보충 대기로 간 박스와 가져올 것 */
export function DoneBanner({ last }: { last: LastBox }) {
  if (last.kind === 'shipped')
    return (
      <div className="flex shrink-0 items-center gap-4 rounded-xl border border-[#c9dfcf] bg-[#e6f1e9] px-[22px] py-5">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#365d42] text-white">
          <Check className="h-6 w-6" aria-hidden />
        </span>
        <span className="text-[22px] font-[650] tracking-[-0.5px] tabular-nums">
          {formatTrackingNo(last.trackingNo)}
        </span>
        <span className="text-base font-semibold text-[#365d42]">
          출고 완료
        </span>
      </div>
    );

  return (
    <div className="flex shrink-0 flex-col gap-2 rounded-2xl bg-white p-[22px]">
      <h3 className="text-base font-bold text-[#3f3f46]">
        <span className="tabular-nums">
          {formatTrackingNo(last.trackingNo)}
        </span>
        {' · 모자란 상품 채우기'}
      </h3>
      <ul className="flex flex-col gap-1">
        {last.items.map((item) => (
          <li
            key={`${item.locationCode}-${item.name}`}
            className="flex items-baseline gap-2"
          >
            <span className="shrink-0 font-black whitespace-nowrap text-[#1d4ed8] tabular-nums">
              {placeName(item.locationCode)}
            </span>
            <span className="min-w-0 flex-1 truncate font-bold">
              {item.name}
            </span>
            <span className="shrink-0 font-bold tabular-nums">{`${item.qty}개`}</span>
          </li>
        ))}
      </ul>
      {last.print.kind === 'failed' ? (
        <p role="alert" className="text-[15px] font-bold text-[#b91c1c]">
          {last.print.message}
        </p>
      ) : null}
    </div>
  );
}

/** 송장 대기 화면이 보이는 지금 배치 — 남은 상자 = 출고 안 된 상자(빠진 상자는 세지 않는다). 남은 상자가 있을 때만 보인다 */
export interface WaitingBatch {
  code: string;
  name: string | null;
  done: number;
  total: number;
}

export function WaitingBatchLine({ batch }: { batch: WaitingBatch }) {
  return (
    <span role="status" aria-label="지금 배치" className="tabular-nums">
      {batch.name ? `${batch.name} · ` : ''}
      {batch.code}
      {DOT}
      남은 상자{' '}
      <strong className="text-[#1d4ed8]">{batch.total - batch.done}</strong>
      {` / ${batch.total}`}
    </span>
  );
}

export function AlertLine({ alert }: { alert: ScanFeedback | null }) {
  if (!alert) return null;

  const extra = [alert.item, alert.detail].filter(Boolean).join(' ');

  return (
    <p role="alert" className="text-[17px] font-bold text-[#b91c1c]">
      {alert.message}
      {extra ? (
        <span className="ml-2 font-normal tabular-nums [overflow-wrap:anywhere]">
          {extra}
        </span>
      ) : null}
    </p>
  );
}

/** §5.6 — 송장 바코드가 훼손됐을 때 사람이 친다. Enter 로 보내고 Esc 로 닫는다 */
export function ManualWaybillInput({
  initial,
  onSubmit,
  onClose,
}: {
  initial: string;
  onSubmit(code: string): void;
  onClose(): void;
}) {
  const [value, setValue] = useState(initial);

  return (
    <form
      className="min-w-0 flex-1"
      onSubmit={(e) => {
        e.preventDefault();
        const code = value.trim();
        if (code) onSubmit(code);
      }}
    >
      <input
        aria-label="송장번호"
        autoFocus
        autoComplete="off"
        inputMode="numeric"
        placeholder="송장번호 입력 또는 스캔"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
        className="w-full bg-transparent text-[28px] font-bold tabular-nums text-[#18181b] outline-none placeholder:text-xl placeholder:text-[#a1a1aa]"
      />
    </form>
  );
}

export function scanWaitingMessage(count: number): string {
  return `연결이 끊겨 상품 스캔 ${count}개를 보내지 못하고 있어요. 연결되면 자동으로 보내요. 같은 상품은 다시 찍지 마세요.`;
}

/** 다시 연 박스에 남은 결과 모름 — 무엇을 확인하고 있는지 보여 같은 상품을 또 찍지 않게 한다 */
export function ScanChecking({
  scans,
}: {
  scans: ReadonlyArray<{ name: string; quantity: number }>;
}) {
  return (
    <div
      role="status"
      className="shrink-0 space-y-1 rounded-xl bg-[#fff1d9] p-4 text-sm text-[#9a681c]"
    >
      <p className="font-semibold">
        처리 여부를 확인하고 있어요. 이 상품은 다시 찍지 마세요.
      </p>
      <ul className="list-none">
        {scans.map((scan, i) => (
          <li key={i} className="font-semibold tabular-nums">
            {scan.name} ×{scan.quantity}
          </li>
        ))}
      </ul>
      <p className="text-xs">
        결과는 아래 상태바 «확인할 일»에서 다시 확인할 수 있어요. 다른 상자는
        그대로 찍어도 돼요.
      </p>
    </div>
  );
}

export function QueueTrouble({
  storage,
  onRetry,
}: {
  storage: boolean;
  onRetry(): void;
}) {
  return (
    <div
      role="alert"
      className="shrink-0 space-y-3 rounded-xl border border-[#d58c85] bg-[#fff4f1] p-4 text-sm text-[#b42318]"
    >
      <p className="font-semibold">
        {storage ? SCAN_STORAGE_MESSAGE : UNCERTAIN_SCAN_MESSAGE}
      </p>
      <Button onClick={onRetry}>처리 내역 확인</Button>
    </div>
  );
}
