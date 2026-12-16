import { useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useWarehouse } from '../../app/warehouse-context';
import { useApiClient } from '../../core/data/ApiClientProvider';
import { errorMessage } from '../../core/data/errorMessage';
import { cn } from '../../core/design/cn';
import { useHumanKeys, useScanner } from '../../core/hardware/scan/useScanner';
import { workSummary } from '../../core/operations/pendingWork';
import {
  useWorkAreaBlocked,
  WorkArea,
} from '../../core/operations/WorkBoundary';
import { useCancelPutaway, usePutaway } from '../../domains/inbound/mutations';
import { usePutawayPending } from '../../domains/inbound/queries';
import { seoulDate } from '../../domains/inbound/receiptHistory';
import { usualShelfNotice } from '../../domains/inbound/RememberUsualToggle';
import type { PutawayPendingItem } from '../../domains/inbound/types';
import { useSkuByBarcode } from '../../domains/inventory/useSkuByBarcode';
import { useSystemLocations } from '../../domains/inventory/useSkuDetail';
import { findShelfByCode } from '../../domains/warehouse/findShelf';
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
import { PUTAWAY_ACTIONS } from './putawayActions';

const KEY_HINTS: readonly KeyHint[] = [{ keys: '↑↓', label: '상품 고르기' }];

interface Placement {
  lineId: string;
  qty: number;
  shelfCode: string;
  workLogId?: string;
  item: PutawayPendingItem;
  sentAt: number;
  at: number;
}

interface Trusted {
  item: PutawayPendingItem | null;
  at: number;
}

interface Row {
  item: PutawayPendingItem;
  placed: number;
  total: number;
  remaining: number;
}

function receivedText(iso: string) {
  const at = new Date(iso);
  const time = at.toLocaleTimeString('ko-KR', {
    timeZone: 'Asia/Seoul',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  if (seoulDate(at) === seoulDate()) return `오늘 ${time} 입고`;

  const day = at.toLocaleDateString('ko-KR', {
    timeZone: 'Asia/Seoul',
    month: 'long',
    day: 'numeric',
  });

  return `${day} ${time} 입고`;
}

function buildRows(
  seen: Map<string, PutawayPendingItem>,
  trusted: Map<string, Trusted>,
  log: readonly Placement[]
): Row[] {
  const rows: Row[] = [];
  for (const [lineId, known] of seen) {
    const mine = log.filter((entry) => entry.lineId === lineId);
    const view = trusted.get(lineId);
    const now = view?.item ?? null;
    if (!now && mine.length === 0) continue;

    const placed = mine.reduce((sum, entry) => sum + entry.qty, 0);
    const unreflected = mine
      .filter((entry) => entry.at > (view?.at ?? Number.NEGATIVE_INFINITY))
      .reduce((sum, entry) => sum + entry.qty, 0);
    const remaining = Math.max(0, (now?.pendingQty ?? 0) - unreflected);
    const total = placed + remaining;
    if (total <= 0) continue;

    rows.push({ item: now ?? known, placed, total, remaining });
  }

  return rows;
}

function PutawayContent() {
  const { warehouseId, isSet } = useWarehouse();
  const api = useApiClient();
  const navigate = useNavigate();
  const { signal } = useFeedback();
  const pending = usePutawayPending(warehouseId, 'all');
  const zones = useSystemLocations(warehouseId);
  const trusted = useRef(new Map<string, Trusted>());
  const writing = useRef<{ lineId: string; sentAt: number } | null>(null);
  const putaway = usePutaway();
  const cancel = useCancelPutaway();
  const lookup = useSkuByBarcode();
  const seen = useRef(new Map<string, PutawayPendingItem>());
  const [log, setLog] = useState<Placement[]>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [part, setPart] = useState<number | null>(null);
  const [pad, setPad] = useState(false);
  const fresh = useRef(true);
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const [working, setWorking] = useState(false);
  const hold = (next: boolean) => {
    busy.current = next;
    if (mounted.current) setWorking(next);
  };
  const [armed, setArmed] = useState(false);
  const [alert, setAlert] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const mounted = useRef(true);
  const blocked = useWorkAreaBlocked('inbound');
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  const { hasNextPage, isFetchingNextPage, isError, fetchNextPage } = pending;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isError) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isError, fetchNextPage]);

  const inboundZones = new Set(
    (zones.data?.items ?? [])
      .filter((location) => location.systemRole === 'inbound_default')
      .map((location) => location.id)
  );
  const latest = new Map(
    (zones.isSuccess ? (pending.data?.items ?? []) : [])
      .filter(
        (item) =>
          item.canPutaway &&
          item.originLocationId !== null &&
          inboundZones.has(item.originLocationId)
      )
      .map((item) => [item.lineId, item])
  );
  for (const [lineId, item] of latest) seen.current.set(lineId, item);
  if (pending.data && zones.isSuccess) {
    const { requestedAt: listedAt, respondedAt: listedUntil } = pending.data;
    for (const lineId of seen.current.keys()) {
      const item = latest.get(lineId) ?? null;
      const at = item?.requestedAt ?? listedAt;
      const until = item?.respondedAt ?? listedUntil;
      const before = trusted.current.get(lineId);
      if (before && at <= before.at) continue;

      const crossed =
        log.some(
          (entry) =>
            entry.lineId === lineId && at < entry.at && until >= entry.sentAt
        ) ||
        (writing.current?.lineId === lineId && until >= writing.current.sentAt);
      if (before && crossed) continue;

      trusted.current.set(lineId, { item, at });
    }
  }
  const rows = buildRows(seen.current, trusted.current, log);
  const open = rows.filter((row) => row.remaining > 0);
  const chosenIndex = rows.findIndex((row) => row.item.lineId === chosen);
  const current =
    (chosenIndex >= 0 && rows[chosenIndex].remaining > 0
      ? rows[chosenIndex]
      : (rows
          .slice(Math.max(0, chosenIndex))
          .find((row) => row.remaining > 0) ?? open[0])) ?? null;
  const qty = current
    ? part !== null
      ? Math.min(part, current.remaining)
      : current.remaining
    : 0;
  const last = log[log.length - 1];
  const canUndo =
    !sending && !!last && last.qty > 0 && last.workLogId !== undefined;

  const reread = () => pending.refetch().catch(() => undefined);

  const fail = (text: string) => {
    setAlert(text);
    signal('error');
  };

  const place = async (shelf: { id: string; code: string }) => {
    if (!current) {
      fail('올릴 상품이 없어요');

      return;
    }

    if (qty <= 0) {
      fail('몇 개 올릴지 먼저 누르세요');

      return;
    }

    if (!mounted.current || blockedRef.current) return;

    const row = current;
    const count = qty;
    const sentAt = Date.now();
    writing.current = { lineId: row.item.lineId, sentAt };
    setSending(true);
    try {
      const result = await putaway.mutateAsync({
        lineId: row.item.lineId,
        toLocationId: shelf.id,
        quantity: count,
        shelfInput: 'scan',
        ...(row.item.canRememberUsual === true
          ? { rememberAsUsual: true }
          : {}),
        idempotencyKey: crypto.randomUUID(),
        summary: workSummary([{ name: row.item.skuName, quantity: count }]),
      });
      if (!mounted.current) return;

      hold(false);
      setLog((prev) => [
        ...prev,
        {
          lineId: row.item.lineId,
          qty: count,
          shelfCode: shelf.code,
          workLogId: result?.workLogId,
          item: row.item,
          sentAt,
          at: result.receivedAt,
        },
      ]);
      setPart(null);
      setPad(false);
      setNotice(
        `${shelf.code}에 ${count}개 올렸어요` +
          (result?.usualShelfSet === true
            ? ` · ${usualShelfNotice(shelf.code)}`
            : '')
      );
      signal('success');
      void reread();
    } catch (error) {
      if (!mounted.current) return;

      fail(errorMessage(error));
      await reread();
    } finally {
      writing.current = null;
      if (mounted.current) setSending(false);
    }
  };

  const onScan = async (raw: string) => {
    const code = raw.trim();
    setArmed(false);
    if (!code || busy.current || blockedRef.current || !warehouseId) {
      signal('error');

      return;
    }

    hold(true);
    setAlert(null);
    setNotice(null);
    try {
      let shelf: { id: string; code: string } | null;
      try {
        shelf = await findShelfByCode(
          api,
          warehouseId,
          code,
          current?.item.originLocationId
        );
      } catch {
        if (mounted.current) fail('선반을 찾지 못했어요 · 다시 찍어 주세요');

        return;
      }

      if (!mounted.current) return;

      if (shelf) {
        await place(shelf);

        return;
      }

      let skuId: string | undefined;
      try {
        skuId = (await lookup.mutateAsync(code))[0]?.id;
      } catch {
        if (mounted.current) fail('상품을 확인하지 못했어요. 다시 찍어 주세요');

        return;
      }

      if (!mounted.current) return;

      const target = open.find((row) => row.item.skuId === skuId);
      if (!target) {
        fail('올릴 목록에 없는 상품이에요');

        return;
      }

      setChosen(target.item.lineId);
      setPart(null);
      setPad(false);
      signal('success');
    } finally {
      hold(false);
    }
  };
  const scanRef = useRef(onScan);
  scanRef.current = onScan;
  useScanner(
    useCallback(
      (event: { code: string }) => void scanRef.current(event.code),
      []
    )
  );

  const typeDigit = (digit: number) => {
    if (part === null || sending || busy.current) return;

    const typedFresh = fresh.current;
    fresh.current = false;
    const cap = current?.remaining;
    setPart((prev) => {
      const next = typedFresh || prev === null ? digit : prev * 10 + digit;

      return Math.min(next, cap ?? next);
    });
  };
  const typeRef = useRef(typeDigit);
  typeRef.current = typeDigit;
  useDigitCommands(useCallback((digit: number) => typeRef.current(digit), []));
  const moveTo = (step: number) => {
    if (busy.current || sending || open.length === 0) return;

    const index = open.findIndex(
      (row) => row.item.lineId === current?.item.lineId
    );
    const target =
      open[Math.max(0, Math.min(open.length - 1, index + step))] ?? open[0];
    setChosen(target.item.lineId);
    setPart(null);
    setPad(false);
  };

  useHumanKeys((key: string) => {
    if (/^\d$/.test(key)) typeDigit(Number(key));
    else if (key === 'Backspace')
      setPart((prev) => (prev === null ? null : Math.floor(prev / 10)));
    else if (key === 'ArrowUp' || key === 'ArrowDown')
      moveTo(key === 'ArrowUp' ? -1 : 1);
  });

  const startPart = () => {
    if (!current || sending || busy.current) {
      signal('error');

      return;
    }

    setArmed(false);
    fresh.current = true;
    setPart(0);
    setPad(true);
  };

  const stopPart = () => {
    setPart(null);
    setPad(false);
  };

  const undo = async () => {
    if (!canUndo || !last.workLogId || busy.current || blocked) {
      signal('error');

      return;
    }

    if (!armed) {
      setArmed(true);

      return;
    }

    setArmed(false);
    hold(true);
    const sentAt = Date.now();
    writing.current = { lineId: last.lineId, sentAt };
    setSending(true);
    setAlert(null);
    try {
      const undone = await cancel.mutateAsync({
        workLogId: last.workLogId,
        idempotencyKey: crypto.randomUUID(),
        summary: workSummary([{ name: last.item.skuName, quantity: last.qty }]),
      });
      if (!mounted.current) return;

      setLog((prev) => [
        ...prev,
        {
          ...last,
          qty: -last.qty,
          workLogId: undefined,
          sentAt,
          at: undone.receivedAt,
        },
      ]);
      setChosen(last.lineId);
      setNotice(`${last.shelfCode}의 ${last.qty}개를 입고존으로 돌렸어요`);
      signal('success');
      void reread();
    } catch (error) {
      if (mounted.current) fail(errorMessage(error));
    } finally {
      writing.current = null;
      hold(false);
      if (mounted.current) setSending(false);
    }
  };

  const actions: StationAction[] = [
    {
      ...PUTAWAY_ACTIONS.part,
      enabled:
        !sending && !working && !blocked && current !== null && part === null,
      run: startPart,
    },
    {
      ...PUTAWAY_ACTIONS.undo,
      enabled: canUndo && !blocked,
      run: () => void undo(),
    },
    {
      ...PUTAWAY_ACTIONS.more,
      enabled: true,
      run: () => void navigate({ to: '/putaway', search: { all: 1 } }),
    },
    { ...PUTAWAY_ACTIONS.cancel, enabled: part !== null, run: stopPart },
  ];
  useStationActions(actions);
  useStationKeyHints(KEY_HINTS);
  useShowActions(
    part === null
      ? [
          PUTAWAY_ACTIONS.part.id,
          PUTAWAY_ACTIONS.undo.id,
          PUTAWAY_ACTIONS.more.id,
        ]
      : [PUTAWAY_ACTIONS.cancel.id]
  );

  if (!isSet) {
    return (
      <p className="rounded-xl border border-[#e4e4e7] bg-white px-6 py-5 text-sm text-[#71717a]">
        창고를 먼저 선택해 주세요.
      </p>
    );
  }

  const loading =
    pending.isPending || zones.isPending || (hasNextPage && !isError);
  const sentence =
    isError || zones.isError
      ? '목록을 불러오지 못했어요'
      : loading && rows.length === 0
        ? '불러오는 중이에요'
        : open.length === 0
          ? '올릴 상품이 없어요'
          : sending
            ? '보내는 중이에요'
            : part !== null
              ? part > 0
                ? `${qty}개만 올려요 · 선반을 찍으세요`
                : '몇 개 올릴지 누르세요'
              : '선반을 찍으세요';
  const kinds = new Set(open.map((row) => row.item.skuId)).size;
  const left = open.reduce((sum, row) => sum + row.remaining, 0);
  const note =
    armed && last
      ? `한 번 더 누르면 ${last.shelfCode} 의 ${last.qty}개를 입고존으로 돌려요 · 선반에서 꺼내 입고존에 놓아 주세요`
      : notice;
  const listButtons = [
    { ...PUTAWAY_ACTIONS.part, ...actions[0] },
    { ...PUTAWAY_ACTIONS.undo, ...actions[1] },
    { ...PUTAWAY_ACTIONS.more, ...actions[2] },
  ];

  return (
    <section aria-label="적치" aria-busy={blocked} className="h-full min-h-0">
      <WorkFrame
        scan={<ScanField placeholder="선반이나 상품 바코드를 스캔해 주세요" />}
        meta={`적치 · 입고기본존에 ${kinds}종 ${left}개`}
        sentence={
          <div className="flex flex-col gap-2">
            <WorkSentence>{sentence}</WorkSentence>
            {alert ? (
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
          <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[#e4e4e7] bg-white">
            <h3 className="shrink-0 border-b border-[#e4e4e7] px-[22px] py-4 text-[15px] font-semibold text-[#3f3f46]">
              선반에 올릴 상품
              <span className="ml-2 text-xs font-normal text-[#71717a]">
                올린 수 / 올릴 수
              </span>
            </h3>
            <ol
              aria-label="선반에 올릴 상품"
              className="min-h-0 flex-1 list-none overflow-auto"
            >
              {rows.map((row) => (
                <PutawayLine
                  key={row.item.lineId}
                  row={row}
                  now={row.item.lineId === current?.item.lineId}
                  onSelect={() => {
                    if (row.remaining <= 0 || busy.current) return;

                    setChosen(row.item.lineId);
                    setPart(null);
                    setPad(false);
                  }}
                />
              ))}
            </ol>
          </section>
        }
        actions={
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
        }
        side={
          <section
            aria-label="지금 올릴 상품"
            className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto rounded-xl border border-[#e4e4e7] bg-white p-6"
          >
            {current ? (
              <>
                <ItemPhoto
                  key={current.item.lineId}
                  fileIds={current.item.imageFileIds ?? []}
                  emptyTestId="current-photo-empty"
                  className="aspect-square max-h-[240px] w-full min-h-0 rounded-xl"
                />
                {current.item.usualLocationCode ? (
                  <div className="flex flex-col items-center gap-1">
                    <span className="text-sm text-[#52525b]">
                      이 선반에 올리세요
                    </span>
                    <strong className="text-5xl font-black tracking-tight text-[#1d4ed8] tabular-nums">
                      {current.item.usualLocationCode}
                    </strong>
                  </div>
                ) : (
                  <p className="text-center text-sm text-[#52525b]">
                    평소 선반이 없어요 · 올릴 선반을 찍으세요
                  </p>
                )}
                <strong className="text-center text-xl leading-snug font-bold break-keep text-[#18181b]">
                  {`${current.item.skuName} · ${qty}개`}
                </strong>
                {pad ? (
                  <NumberKeypad
                    onDigit={typeDigit}
                    onClear={() => setPart(0)}
                    onDone={() => setPad(false)}
                  />
                ) : (
                  <p className="text-center text-sm leading-relaxed text-[#52525b]">
                    {`선반을 찍으면 ${qty}개가 올라가요`}
                    <br />
                    다른 선반을 찍으면 그 선반에 올려요
                  </p>
                )}
              </>
            ) : null}
          </section>
        }
      />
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

function PutawayLine({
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

  const done = row.remaining === 0;

  return (
    <li
      ref={ref}
      data-sku-name={row.item.skuName}
      aria-current={now ? 'true' : undefined}
      onClick={onSelect}
      className={cn(
        'flex cursor-pointer items-center gap-4 border-b border-[#f0f0f1] px-[22px] py-3 last:border-b-0',
        now && 'rounded-lg border-[3px] border-[#1d4ed8]',
        done && 'opacity-50'
      )}
    >
      <ItemPhoto
        fileIds={row.item.imageFileIds ?? []}
        emptyTestId="line-photo-empty"
        className="h-[72px] w-[72px] flex-none rounded-lg"
      />
      <button type="button" className="min-w-0 flex-1 text-left">
        {row.item.usualLocationCode ? (
          <span className="text-sm font-bold text-[#1d4ed8] tabular-nums">
            {row.item.usualLocationCode}
          </span>
        ) : null}
        <strong className="block text-base leading-snug font-semibold">
          {row.item.skuName}
        </strong>
        <div className="text-xs text-[#71717a] tabular-nums">
          {`${row.item.barcode ?? row.item.skuCode} · ${receivedText(row.item.receivedAt)}`}
        </div>
      </button>
      <div className="flex flex-col items-end gap-0.5">
        <div
          data-col="count"
          className="text-2xl font-bold whitespace-nowrap tabular-nums"
        >
          {row.placed}
          <span className="text-base font-normal text-[#71717a]">
            {` / ${row.total}`}
          </span>
        </div>
        {done ? (
          <span className="text-xs font-semibold text-[#52525b]">다 올림</span>
        ) : null}
      </div>
    </li>
  );
}

export function PutawayWork() {
  const { warehouseId } = useWarehouse();

  return (
    <WorkArea kind="inbound">
      <PutawayContent key={warehouseId ?? 'no-warehouse'} />
    </WorkArea>
  );
}
