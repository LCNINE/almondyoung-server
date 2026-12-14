import { useCallback, useEffect, useRef, useState } from 'react';
import { useApiClient } from '../../core/data/ApiClientProvider';
import { errorMessage } from '../../core/data/errorMessage';
import { cn } from '../../core/design/cn';
import { useHumanKeys, useScanner } from '../../core/hardware/scan/useScanner';
import {
  isUncertainWrite,
  recordArrival,
  recordInspection,
} from '../../domains/customer-returns/api';
import { inspectionItems } from '../../domains/customer-returns/inspection';
import {
  confirmOutcome,
  putawayHint,
} from '../../domains/customer-returns/outcome';
import { receivingStageOf } from '../../domains/customer-returns/stage';
import {
  arrivalItems,
  hasPriorArrival,
  scanIntoParcel,
  setParcelCount,
  type ParcelCounts,
} from '../../domains/customer-returns/parcel';
import type { ReturnView } from '../../domains/customer-returns/types';
import {
  useDigitCommands,
  useStationActions,
  useStationKeyHints,
  type KeyHint,
} from '../ActionRegistry';
import type { StationAction } from '../actions';
import { useFeedback } from '../feedback/FeedbackProvider';
import { BigPanel, WorkGrid, type BigPanelContent } from '../outbound/panels';
import { ReturnReasonBand } from './ReturnReasonBand';
import { ShelfCode } from './ShelfCode';
import { RETURNS_ACTIONS } from './returnsActions';
import type { ReturnsNotice } from './returnsTypes';

type ArrivalBody = Parameters<typeof recordArrival>[2];
/** 도착 뒤에 할 일 — 도착만(검수 화면 또는 목록) 또는 모두 양품 검수까지 */
type Then = 'arrive' | 'inspect';

/**
 * «한 번 더 눌러 확정» 대기 — send: 이미 받은 소포가 있는 반품의 도착만(F10, 다 오는 소포면 F11),
 * allGood: 이번 소포로 다 와서 도착·검수(모두 양품)를 한 번에(F10), discard: Esc 센 수량 버리기
 */
type Armed =
  | { kind: 'send'; key: 'F10' | 'F11' }
  | { kind: 'allGood' }
  | { kind: 'discard' }
  | null;

// 바코드가 안 찍히는 상품은 이 키로 센다
const KEY_HINTS: readonly KeyHint[] = [
  { keys: '↑↓', label: '상품 고르기' },
  { keys: '0-9', label: '수량' },
  { keys: '⌫', label: '지우기' },
];

const UNCERTAIN_MESSAGE = '결과를 확인하지 못했어요 — F10 다시 보내기';
const INSPECTION_UNCERTAIN =
  '검수 결과를 확인하지 못했어요 — 다시 열어 확인하세요';
const CARD = 'rounded-xl border border-[#e4e4e7] bg-white';
const TH =
  'border-b border-[#e4e4e7] bg-[#fafafa] px-4 py-2.5 text-left text-[13px] font-semibold text-[#71717a]';

/**
 * 소포 세기(N5·N6) — 소포 하나를 세어 F10 으로 도착을 확정한다. 반품을 열 때마다 새로 마운트되고(부모의 key),
 * 소포 키는 그때 한 번 만든다. 결과를 모르는 도착(응답 없음·5xx)은 수량을 잠그고 F10 이 같은 키·같은 본문을 다시 보낸다 —
 * 수량을 바꾸면 같은 키·다른 수량이라 서버가 409 로 거절한다. 거절(4xx)은 상세를 다시 읽어 그 단계로 간다(N10).
 * 이번 소포로 기대 수량이 다 차면 F10 두 번이 도착과 검수(모두 양품)를 이어 보내고, 불량·보류가 있으면 F11 로 도착만 보내 검수 화면으로 간다.
 * 검수가 실패하면 상세를 다시 읽어 그 단계(검수 화면)로 간다 — 도착은 이미 반영됐다.
 */
export function ParcelWork({
  view,
  firstScan,
  warehouseId,
  open,
  onArrived,
  toList,
  onActivity,
}: {
  view: ReturnView;
  /** 목록에서 스캐너로 연 그 상품 바코드 — 이 소포의 첫 한 개로 센다 */
  firstScan?: string;
  warehouseId: string;
  /** 상세를 다시 읽어 단계대로 연다 — notice 는 다음 화면 위 한 줄 */
  open(id: string, notice?: ReturnsNotice): Promise<void>;
  /** 도착이 반영됐다 — 부모가 응답 뷰로 단계를 다시 판정한다(N8) */
  onArrived(view: ReturnView): void;
  toList(notice?: ReturnsNotice | null): void;
  /** 작업자가 새로 무언가 했다 — 위 안내를 지운다 */
  onActivity(): void;
}) {
  const api = useApiClient();
  const { signal } = useFeedback();
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const rows = view.lines.flatMap((line) =>
    line.items.map((item) => ({ line, item }))
  );
  const [opening] = useState(() => {
    const result =
      firstScan === undefined
        ? null
        : scanIntoParcel(view, new Map(), firstScan);
    return result?.kind === 'counted' ? result : null;
  });
  const [counts, setCounts] = useState<ParcelCounts>(
    () => opening?.counts ?? new Map()
  );
  // 한 렌더 안에 스캔이 둘 와도 앞 스캔이 센 것을 보게 — 판정은 늘 이 값으로
  const countsRef = useRef(counts);
  const [selected, setSelected] = useState(() =>
    opening
      ? Math.max(
          0,
          rows.findIndex((row) => row.item.id === opening.itemId)
        )
      : 0
  );
  const openingSignaled = useRef(false);
  useEffect(() => {
    if (!opening || openingSignaled.current) return;
    openingSignaled.current = true;
    signal('success');
  }, [opening, signal]);
  // 줄을 고른(찍은) 뒤 첫 숫자는 덮어쓴다, 그다음부터 이어 친다
  const [fresh, setFresh] = useState(true);
  const [armed, setArmed] = useState<Armed>(null);
  // 결과를 모르는 도착 — 다음 F10 이 이것을 그대로 다시 보내고, 하려던 다음 일(검수까지 또는 도착만)도 그대로 잇는다
  const [pending, setPending] = useState<{
    body: ArrivalBody;
    then: Then;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  // 보내는 중 — 렌더 전에 F10 이 두 번 와도(같은 낡은 run) 한 번만 보내게. busy 는 다음 렌더에야 보인다
  const inFlight = useRef(false);
  const [alert, setAlert] = useState<{
    message: string;
    detail?: string;
  } | null>(null);

  const cursor = Math.min(selected, Math.max(rows.length - 1, 0));
  const total = [...counts.values()].reduce((sum, q) => sum + q, 0);
  const prior = hasPriorArrival(view);
  const locked = busy || pending !== null;
  // 이번 소포로 기대 수량이 다 찬다 — 미도착으로 닫힌 반품은 도착을 더 받지 않는다
  const completes =
    pending === null &&
    total > 0 &&
    view.csResolution?.missing == null &&
    rows.every(
      ({ item }) =>
        item.arrivedQty + (counts.get(item.id) ?? 0) === item.expectedQty
    );
  const outcome = confirmOutcome(view);

  const commit = (next: ParcelCounts) => {
    countsRef.current = next;
    setCounts(next);
  };

  /** 작업자의 입력 — 앞 안내·무장을 풀고, 잠겼으면 오류음만 */
  const touch = (): boolean => {
    onActivity();
    setArmed(null);
    if (!locked && !inFlight.current) return true;
    signal('error');
    return false;
  };

  const onScan = (code: string) => {
    if (!touch()) return;
    const result = scanIntoParcel(view, countsRef.current, code);
    if (result.kind === 'counted') {
      commit(result.counts);
      setSelected(rows.findIndex((row) => row.item.id === result.itemId));
      setFresh(true);
      setAlert(null);
      signal('success');
      return;
    }
    setAlert({
      message:
        result.kind === 'full'
          ? '더 받을 수 없어요'
          : '이 반품에 없는 상품이에요',
      detail: code,
    });
    signal('error');
  };
  const scanRef = useRef(onScan);
  scanRef.current = onScan;
  useScanner(
    useCallback((event: { code: string }) => scanRef.current(event.code), [])
  );

  /** 선택 줄의 «이번 소포» 를 바꾼다 — 상한(기대 − 이미 도착)을 넘으면 오류음·그대로 */
  const edit = (next: (current: number) => number) => {
    if (!touch()) return;
    const row = rows[cursor];
    if (!row) return;
    const result = setParcelCount(
      view,
      countsRef.current,
      row.item.id,
      next(countsRef.current.get(row.item.id) ?? 0)
    );
    if (result.kind === 'over') {
      signal('error');
      return;
    }
    commit(result.counts);
    setFresh(false);
    setAlert(null);
  };
  const typeDigit = (digit: number) =>
    edit((current) => (fresh ? digit : current * 10 + digit));
  const typeRef = useRef(typeDigit);
  typeRef.current = typeDigit;
  useDigitCommands(useCallback((digit: number) => typeRef.current(digit), []));
  useHumanKeys((key: string) => {
    if (/^\d$/.test(key)) typeDigit(Number(key));
    else if (key === 'Backspace') edit((current) => Math.floor(current / 10));
    else if (key === 'ArrowUp' || key === 'ArrowDown') {
      onActivity();
      setArmed(null);
      setSelected(
        Math.max(
          0,
          Math.min(rows.length - 1, cursor + (key === 'ArrowUp' ? -1 : 1))
        )
      );
      setFresh(true);
    }
  });

  /** 다 온 반품을 모두 양품으로 검수한다 — 실패하면 상세를 다시 읽어 그 단계로(검수 화면 또는 끝난 반품) */
  const inspectAllGood = async (arrivedView: ReturnView) => {
    const items = inspectionItems(arrivedView, new Map());
    try {
      await recordInspection(api, arrivedView.id, { items });
    } catch (error) {
      const text = isUncertainWrite(error)
        ? INSPECTION_UNCERTAIN
        : errorMessage(error);
      await open(arrivedView.id, { text, tone: 'error' });
      return;
    }
    signal('complete');
    const hint = putawayHint(items);
    toList({
      text: `${arrivedView.order.orderNo} 검수까지 끝냈어요 — ${outcome.done}${hint ? `. ${hint}` : ''}`,
      tone: 'info',
    });
  };

  const send = async (body: ArrivalBody, then: Then = 'arrive') => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const arrivedView = await recordArrival(api, view.id, body);
      if (
        then === 'inspect' &&
        receivingStageOf(arrivedView).kind === 'inspect'
      )
        await inspectAllGood(arrivedView);
      else {
        signal('complete');
        onArrived(arrivedView);
      }
    } catch (error) {
      if (isUncertainWrite(error)) {
        setPending({ body, then });
        signal('error');
      } else {
        setPending(null);
        await open(view.id, { text: errorMessage(error), tone: 'error' });
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const confirm = () => {
    onActivity();
    if (inFlight.current) return;
    if (pending) {
      // Esc 의 «버리기» 대기가 다시 보내기를 넘어 살아남지 않게
      setArmed(null);
      void send(pending.body, pending.then);
      return;
    }
    const body = {
      warehouseId,
      items: arrivalItems(countsRef.current),
      idempotencyKey,
    };
    // 다 오는 소포 — 두 번째 F10 이 도착·검수(모두 양품)를 잇는다. 이미 받은 소포가 있는 반품도 이 두 번 누름이 N6 을 대신한다
    if (completes) {
      if (armed?.kind !== 'allGood') {
        setArmed({ kind: 'allGood' });
        return;
      }
      setArmed(null);
      void send(body, 'inspect');
      return;
    }
    // N6 — 결과를 모른 채 다시 켠 작업자가 같은 소포를 두 번 세지 않게
    if (prior && !(armed?.kind === 'send' && armed.key === 'F10')) {
      setArmed({ kind: 'send', key: 'F10' });
      return;
    }
    setArmed(null);
    void send(body);
  };

  /** F11 — 다 오는 소포를 도착만 보내고 검수 화면으로(불량·보류를 나눌 때) */
  const arriveOnly = () => {
    onActivity();
    if (inFlight.current || !completes) return;
    if (prior && !(armed?.kind === 'send' && armed.key === 'F11')) {
      setArmed({ kind: 'send', key: 'F11' });
      return;
    }
    setArmed(null);
    void send({
      warehouseId,
      items: arrivalItems(countsRef.current),
      idempotencyKey,
    });
  };

  const back = () => {
    if (armed?.kind === 'send' || armed?.kind === 'allGood') setArmed(null);
    else if (armed?.kind === 'discard' || (total === 0 && pending === null))
      toList();
    else setArmed({ kind: 'discard' });
  };

  const actions: StationAction[] = [
    {
      ...RETURNS_ACTIONS.confirmArrival,
      label: pending
        ? '다시 보내기'
        : completes
          ? '모두 양품 확정'
          : RETURNS_ACTIONS.confirmArrival.label,
      enabled: !busy && (pending !== null || total > 0),
      run: confirm,
    },
    {
      ...RETURNS_ACTIONS.inspectAfterArrival,
      enabled: !busy && completes,
      run: arriveOnly,
    },
    {
      ...RETURNS_ACTIONS.back,
      label:
        armed?.kind === 'send' || armed?.kind === 'allGood'
          ? '취소'
          : RETURNS_ACTIONS.back.label,
      enabled: !busy,
      run: back,
    },
  ];
  useStationActions(actions);
  useStationKeyHints(KEY_HINTS);

  const big: BigPanelContent | null =
    armed?.kind === 'send'
      ? { kind: 'notice', title: `새 소포면 ${armed.key} 한 번 더` }
      : armed?.kind === 'allGood'
        ? {
            kind: 'notice',
            title: prior
              ? '새 소포이고 모두 양품이면 F10 한 번 더'
              : '모두 양품이면 F10 한 번 더',
            message: `${outcome.next} · 불량·보류가 있으면 F11 검수`,
          }
        : armed?.kind === 'discard'
          ? {
              kind: 'notice',
              title: pending
                ? '한 번 더 누르면 목록으로 — 보낸 소포는 다시 열어 확인하세요'
                : '한 번 더 누르면 센 수량을 버려요',
            }
          : pending
            ? { kind: 'alert', message: UNCERTAIN_MESSAGE }
            : alert
              ? { kind: 'alert', ...alert }
              : null;

  return (
    <section aria-label="소포 세기" className="h-full min-h-0">
      <WorkGrid
        left={
          <>
            <div
              className={cn(CARD, 'flex shrink-0 flex-col gap-2.5 p-[18px]')}
            >
              <h2 className="font-mono text-[30px] font-semibold">
                {view.order.orderNo}
              </h2>
              <ReturnReasonBand view={view} />
              {prior ? (
                <p className="text-base font-semibold text-[#9a681c]">
                  이미 받은 소포가 있어요
                </p>
              ) : null}
            </div>
            {big ? <BigPanel content={big} /> : <CountPanel total={total} />}
          </>
        }
        right={
          <div className={cn(CARD, 'min-h-0 flex-1 overflow-auto')}>
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <th className={TH}>상품</th>
                  <th className={cn(TH, 'w-[120px] text-right')}>남은 수량</th>
                  <th className={cn(TH, 'w-[120px] text-right')}>이번 소포</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ line, item }, index) => (
                  <ParcelRow
                    key={item.id}
                    itemId={item.id}
                    name={item.skuName}
                    // 세트 구성품이면 어느 상품의 것인지
                    product={
                      line.productName !== item.skuName
                        ? line.productName
                        : null
                    }
                    shelfCode={item.shelfCode}
                    remaining={item.expectedQty - item.arrivedQty}
                    parcel={counts.get(item.id) ?? 0}
                    selected={index === cursor}
                  />
                ))}
              </tbody>
            </table>
          </div>
        }
      />
    </section>
  );
}

function CountPanel({ total }: { total: number }) {
  return (
    <div
      role="status"
      aria-label="이번 소포"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 rounded-xl border border-[#e4e4e7] bg-white p-6 text-center"
    >
      <div className="text-[30px] font-bold text-[#2563eb]">이번 소포</div>
      <div className="font-mono text-[120px] font-semibold leading-none">
        {total}
      </div>
    </div>
  );
}

function ParcelRow({
  itemId,
  name,
  product,
  shelfCode,
  remaining,
  parcel,
  selected,
}: {
  itemId: string;
  name: string;
  product: string | null;
  shelfCode: string | null;
  remaining: number;
  parcel: number;
  selected: boolean;
}) {
  const ref = useRef<HTMLTableRowElement>(null);
  // ↑↓·스캔으로 고른 줄이 화면 밖이면 따라간다(jsdom 엔 scrollIntoView 가 없다)
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [selected]);
  return (
    <tr
      ref={ref}
      data-item-id={itemId}
      aria-selected={selected}
      className={cn(
        'h-[72px] border-b border-[#f0f0f2] text-[17px]',
        remaining === 0 && 'text-[#71717a]',
        selected && 'bg-[#eff6ff]'
      )}
    >
      <td className="px-4">
        <div className="font-semibold">{name}</div>
        {product ? (
          <div className="text-sm text-[#71717a]">{product}</div>
        ) : null}
        <ShelfCode code={shelfCode} />
      </td>
      <td data-col="remaining" className="px-4 text-right font-mono">
        {remaining}
      </td>
      <td
        data-col="parcel"
        className={cn(
          'px-4 text-right font-mono text-2xl font-semibold',
          parcel === 0 && 'text-[#a1a1aa]'
        )}
      >
        {parcel}
      </td>
    </tr>
  );
}
