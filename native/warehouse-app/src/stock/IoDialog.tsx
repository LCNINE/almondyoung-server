import { Select } from '../core/design/Select';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useWarehouse } from '../app/warehouse-context';
import { useApiClient } from '../core/data/ApiClientProvider';
import { ApiError } from '../core/data/httpClient';
import { localStoragePrefs, type DevicePrefs } from '../core/data/devicePrefs';
import { errorMessage } from '../core/data/errorMessage';
import {
  SCAN_STORAGE_MESSAGE,
  useWorkScanQueue,
} from '../core/hardware/scan/useWorkScanQueue';
import { useWorkRuntime } from '../core/operations/OperationContext';
import { WorkBlockedError } from '../core/operations/operationStore';
import { useWorkPermissions } from '../core/operations/useWorkCapabilities';
import { useSimpleInbound } from '../domains/inbound/mutations';
import {
  inboundToastDetail,
  SaveToast,
  useSaveToast,
} from '../domains/inbound/SaveToast';
import { ReceiveScanRecovery } from '../domains/inbound/ReceiveScanRecovery';
import { scanIncrement } from '../domains/inbound/packingUnit';
import { useAdjustStock } from '../domains/inventory/useAdjustStock';
import { useSkuByBarcode } from '../domains/inventory/useSkuByBarcode';
import { useSystemLocations } from '../domains/inventory/useSkuDetail';
import type { SkuWarehouseStock } from '../domains/inventory/types';
import {
  SCANNED_INTO_QTY,
  StockError,
  pickAdjustLocation,
  refusalText,
  scannedIntoQty,
  stockErrorText,
  useRetryKeys,
  useStockGroups,
} from './api';
import {
  blockedBySent,
  copiesInParts,
  isReceiptOf,
  useAddToLabelQueue,
  type QueueReceipt,
} from './labelQueue';
import { PUT_NOW } from './putaway';
import { PutawayButton } from './PutawayView';
import { ShelfField } from './ShelfField';
import { ShelfHelp } from './ShelfHelp';
import {
  CHANGED_WHILE_CHECKING,
  CREATE_SHELF,
  isPlacedRight,
  isReplaced,
  isUsualUnread,
  noShelfText,
  placedOn,
  unknownShelfText,
  useFindShelf,
  USUAL_UNREAD,
  usualShelf,
  type Placed,
  type Shelf,
  type ShelfSku,
} from './shelves';
import { UNSUPPORTED } from './StockMenus';
import { groupKey } from './StockRows';
import { useEscape } from './StockWindow';
import type { StockGroup, StockSku } from './types';

const count = (n: number) => n.toLocaleString('ko-KR');
const digits = (v: string) => v.replace(/[^0-9]/g, '');
export const IO_LABEL_QUEUE_KEY = 'almondwms.ioAddToLabelQueue';

const today = () =>
  new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });

interface Line {
  skuId: string;
  name: string;
  quantity: number;
  memo: string;
  shelf?: Shelf;
  remember?: boolean;
}

type Usual = Omit<ShelfSku, 'skuId'>;

interface Scan {
  warehouseId: string;
  code: string;
  quantity: string;
  memo: string;
  toQueue: boolean;
  /** 처음 보낼 때 정해진 상품과 선반. 다시 보내도 그대로 쓴다 */
  line?: Line;
  /** 인쇄대기에 넣기 시작했다. 다시 재생돼도 또 넣지 않는다 */
  labelled?: true;
}

type Mistake =
  | { kind: 'no-qty' }
  | { kind: 'scanned-qty' }
  | { kind: 'shelf'; skuId: string; unread?: true };

const NO_RECEIPTS: QueueReceipt[] = [];

class ClosedError extends Error {}

/** 찍은 바코드나 수량이 틀렸다. 이것만 버리고, 다른 까닭으로 멈춘 스캔은 남긴다. */
class WrongScanError extends StockError {}

/** 입고를 보내기 전에 멈췄다. */
class NotSentError extends StockError {}

const itemsOf = (lines: Line[]) =>
  lines.map((l) => ({
    skuId: l.skuId,
    quantity: l.quantity,
    ...(l.shelf && { locationId: l.shelf.id }),
    ...(l.shelf && l.remember && { rememberAsUsual: true }),
    ...(l.memo && { memo: l.memo }),
  }));

const onHandOf = ({ details }: SkuWarehouseStock) =>
  details
    .filter((d) => d.stockState === 'ON_HAND')
    .reduce((t, d) => t + d.quantity, 0);

const without = <T,>(all: Record<string, T>, skuId: string) => {
  const { [skuId]: _, ...rest } = all;

  return rest;
};

const COLUMN_WIDTHS = {
  in: ['13%', '19%', '19%', '7%', '12%', '9%', '12%', '9%'],
  out: ['14%', '11%', '21%', '10%', '12%', '10%', '12%', '10%'],
};

/** 바코드 조회에서 이 바코드가 틀렸다는 답. */
const WRONG = [400, 404, 409];

const isRefused = (err: unknown) =>
  err instanceof ApiError && err.outcome === 'rejected';

function inboundDetail(lines: Line[], oneLeft: string) {
  const what = inboundToastDetail(lines);
  const left = lines.filter((l) => !l.shelf).length;

  if (lines.length === 1)
    return lines[0].shelf
      ? `${what} → ${lines[0].shelf.code}`
      : `${what} 입고 · ${oneLeft}`;

  return left
    ? `${what} 입고 · ${left}건은 아직 선반에 안 넣었어요`
    : `${what} 입고`;
}

interface IoDialogProps {
  mode: 'in' | 'out';
  group?: StockGroup;
  onClose(): void;
  onHistory(group: StockGroup, sku: StockSku): void;
  onOpenQueue(): void;
  onPutaway(warehouseId: string, skuId?: string): void;
  /** 인쇄대기 창이 위에 떠 있어 만질 수 없다 */
  covered?: boolean;
  queueReceipts?: QueueReceipt[];
  prefs?: DevicePrefs;
}

export function IoDialog(props: IoDialogProps) {
  const { warehouseId } = useWarehouse();
  const [openedAt] = useState(warehouseId);

  if (props.mode === 'out') return <IoWindow {...props} />;

  // 창고가 바뀌면 처음부터 다시 연다. 받아 온 상품의 재고와 선반은 앞 창고 것이다.
  return (
    <IoWindow
      key={warehouseId}
      {...props}
      group={warehouseId === openedAt ? props.group : undefined}
    />
  );
}

function IoWindow({
  mode,
  group: initial,
  onClose,
  onHistory,
  onOpenQueue,
  onPutaway,
  covered = false,
  queueReceipts = NO_RECEIPTS,
  prefs = localStoragePrefs,
}: IoDialogProps) {
  const io = mode === 'out' ? '출고' : '입고';
  const api = useApiClient();
  const qc = useQueryClient();
  const { warehouseId, warehouseName } = useWarehouse();
  const system = useSystemLocations(warehouseId);
  // 끊겼을 때 조용히 멈춰 있다가 창이 닫힌 뒤 저절로 이어 보내지 않게 한다.
  const inbound = useSimpleInbound('always');
  const adjust = useAdjustStock();
  const byBarcode = useSkuByBarcode(mode === 'in' ? 'always' : undefined);
  const addToQueue = useAddToLabelQueue();
  const [queuePref, setQueuePref] = useState(() =>
    prefs.get(IO_LABEL_QUEUE_KEY)
  );
  const [queueNote, setQueueNote] = useState('');
  const [tab, setTab] = useState<'each' | 'bar'>('each');
  // 고른 적이 없으면 바코드가 없는 새 물건을 받는 개별입고에서만 켠다.
  const toQueue = queuePref
    ? queuePref === '1'
    : mode === 'in' && tab === 'each';
  const [group, setGroup] = useState(initial);
  const [picks, setPicks] = useState(0);
  const [find, setFind] = useState('');
  const [asked, setAsked] = useState<string | null>(null);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [memo, setMemo] = useState('');
  const [barQty, setBarQty] = useState('1');
  const [bar, setBar] = useState('');
  const { toast, show, hide } = useSaveToast();
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const retry = useRetryKeys();
  const inputs = useRef<Array<HTMLInputElement | null>>([]);
  const permissions = useWorkPermissions(mode === 'in');
  const canCreateShelf = permissions.data?.createShelf === true;
  const [placed, setPlaced] = useState<Record<string, Placed>>({});
  const [mistake, setMistake] = useState<Mistake | null>(null);
  const [wrongShelves, setWrongShelves] = useState<
    Record<string, { unread?: true }>
  >({});
  const box = useRef<HTMLElement>(null);
  const barInput = useRef<HTMLInputElement>(null);
  const failures = useRef<string[]>([]);
  const turn = useRef<Promise<unknown>>(Promise.resolve());
  const closed = useRef(false);
  const typedId = useRef<string>(undefined);
  const rereading = useRef(new Set<string>());
  const readCounts = useRef(new Map<string, number>());
  const latest = useRef({ qty, placed, memo, group, queueReceipts });
  latest.current = { qty, placed, memo, group, queueReceipts };
  const rereadKeys = useRef(new Set<string>());
  const entries = useRef(new Map<string, number>());
  const sentScans = useRef(new Set<string>());
  const findShelf = useFindShelf();
  const runtime = useWorkRuntime();

  useEffect(() => {
    closed.current = false;

    return () => {
      closed.current = true;
    };
  }, []);

  const stopIfClosed = () => {
    if (closed.current) throw new ClosedError();
  };

  const inTurn = <T,>(go: () => Promise<T>) => {
    const mine = turn.current.then(go);
    turn.current = mine.catch(() => {});

    return mine;
  };

  /** 맨 앞 스캔이나 그 앞에 보낸 개별입고의 결과를 모르거나, 큐가 멈췄으면 떠나도 된다. 저장돼 있어 다시 열 때 이어진다. */
  const canLeaveScans = (): boolean =>
    runtime !== null &&
    (Boolean(scanQueue.error()) ||
      runtime.runner
        .getSnapshot()
        .some(
          (op) =>
            [scanQueue.head()?.id, typedId.current].includes(op.id) &&
            (op.status === 'uncertain' || op.attempts > 1)
        ));

  const scanQueue = useWorkScanQueue<Scan>(
    (event, id, keep) => receiveScan(event, id, keep),
    mode === 'in' && warehouseId ? `stock-inbound:${warehouseId}` : undefined,
    canLeaveScans
  );

  const close = () => {
    if (scanQueue.size() > 0 && (scanQueue.unsaved() || !canLeaveScans()))
      return setErr('찍은 바코드를 입고하는 중이에요. 끝나면 닫아 주세요');

    onClose();
  };

  useEscape(close);

  useEffect(() => {
    if (mistake)
      box.current
        ?.querySelector<HTMLInputElement>(
          mistake.kind === 'shelf'
            ? `[data-sku="${mistake.skuId}"] .shelfin`
            : '.qty[aria-invalid="true"]'
        )
        ?.focus();
  }, [mistake]);

  const found = useStockGroups(
    asked && warehouseId
      ? { warehouseId, search: asked, queue: [], page: 1, limit: 20 }
      : null
  );
  const shown = group;

  const placedOf = (s: StockSku) => placedOn(s, placed[s.skuId]);

  const entryOf = (skuId: string) => entries.current.get(skuId) ?? 0;

  const markRight = (skuId: string) =>
    setWrongShelves((now) => without(now, skuId));

  /** 선반을 읽었으면 읽지 못한 표시만 지우고, 칸이 맞는지는 적힌 것으로 정한다. */
  const markRead = (skuId: string) =>
    setWrongShelves((now) =>
      now[skuId]?.unread ? { ...now, [skuId]: {} } : now
    );

  const isWrongShelf = (s: StockSku) => {
    const wrong = wrongShelves[s.skuId];

    return (
      wrong !== undefined &&
      (wrong.unread === true || !isPlacedRight(s, placedOf(s)))
    );
  };

  /** `isSameEntry` 는 적어 둔 번호의 선반이 칸을 떠난 뒤 찾아진 것이라 새로 적은 것으로 세지 않는다. */
  const place = (skuId: string, next: Placed, isSameEntry = false) => {
    if (!isSameEntry) entries.current.set(skuId, entryOf(skuId) + 1);

    setPlaced((p) => ({ ...p, [skuId]: next }));
    if (next.shelf) markRight(skuId);
  };

  const isWrongQty = (skuId: string) => {
    const typed = qty[skuId] ?? '';

    if (mistake?.kind === 'scanned-qty') return scannedIntoQty(typed);

    return (
      mistake?.kind === 'no-qty' &&
      !Object.values(qty).some((v) => Number(v) > 0)
    );
  };

  const refuse = (detail: string, wrong: Mistake) => {
    setErr('');
    setMistake(wrong);
    if (wrong.kind === 'shelf')
      setWrongShelves((now) => ({
        ...now,
        [wrong.skuId]: { unread: wrong.unread },
      }));
    show({ kind: 'warn', detail });
  };

  const patchSku = (skuId: string, next: (s: StockSku) => Partial<StockSku>) =>
    setGroup(
      (g) =>
        g && {
          ...g,
          skus: g.skus.map((x) =>
            x.skuId === skuId ? { ...x, ...next(x) } : x
          ),
        }
    );

  const counted = (skuId: string, delta: number) =>
    patchSku(skuId, (s) => ({ onHandQuantity: s.onHandQuantity + delta }));

  const toggleQueue = (on: boolean) => {
    const next = on ? '1' : '0';

    prefs.set(IO_LABEL_QUEUE_KEY, next);
    setQueuePref(next);
    // 체크 칸에 포커스가 남으면 다음에 찍은 바코드를 잃는다.
    if (tab === 'bar') barInput.current?.focus();
  };

  const queue = (done: Line[], on = toQueue) => {
    const items = done
      .filter((l) => l.quantity > 0)
      .flatMap((l) =>
        copiesInParts(l.quantity).map((copies) => ({
          skuId: l.skuId,
          copies,
          received: true,
        }))
      );

    if (!on || !items.length) return;

    addToQueue
      .mutateAsync(items)
      .catch(() => setQueueNote(`${io}는 됐는데 인쇄대기에 못 넣었어요`));
  };

  const sendOnce = async <T extends object>(
    body: T,
    send: (input: T & { idempotencyKey: string }) => Promise<unknown>
  ) => {
    try {
      await send({ ...body, idempotencyKey: retry.keyFor(body) });
    } catch (err) {
      if (isRefused(err)) retry.done(body);

      throw err;
    }

    retry.done(body);
  };

  const openPutaway = (at: string, skuId?: string) => {
    hide();
    onPutaway(at, skuId);
  };

  const received = (at: string, lines: Line[], oneLeft: string, note = '') => {
    const left = lines.find((l) => !l.shelf);

    void qc.invalidateQueries({ queryKey: ['stock-groups'] });
    show({
      kind: 'ok',
      detail: `${inboundDetail(lines, oneLeft)}${note}`,
      ...(left && {
        action: { label: PUT_NOW, run: () => openPutaway(at, left.skuId) },
      }),
    });
  };

  const readStock = (at: string, skuId: string) =>
    api.request<SkuWarehouseStock>({
      path: `/inventory/stocks/sku/${encodeURIComponent(skuId)}/warehouse/${encodeURIComponent(at)}`,
    });

  const readUsual = async (at: string, skuId: string): Promise<Usual> => {
    const stock = await readStock(at, skuId).catch((e: unknown) => {
      throw new NotSentError(`${USUAL_UNREAD} ${errorMessage(e)}`);
    });

    if (isUsualUnread(stock))
      throw new NotSentError(`${USUAL_UNREAD} 관리자에게 문의해 주세요`);

    return {
      usualShelfId: stock.usualShelfId ?? null,
      usualShelfCode: stock.usualShelfCode ?? null,
      canRememberUsual: stock.canRememberUsual === true,
    };
  };

  /** 보낸 뒤에 적거나 고른 선반은 같은 선반이어도 남긴다. */
  const dropPlaced = (skuId: string, sentEntry: number) => {
    if (entryOf(skuId) === sentEntry) setPlaced((p) => without(p, skuId));
  };

  /** 상품과 창고마다 읽기를 센다. 돌려준 함수는 그 뒤에 떠난 읽기가 없으면 true. */
  const startRead = (at: string, skuId: string) => {
    const key = `${at} ${skuId}`;
    const mine = (readCounts.current.get(key) ?? 0) + 1;
    readCounts.current.set(key, mine);

    return () => readCounts.current.get(key) === mine;
  };

  const rereadUsual = async (
    at: string,
    skuId: string,
    sent: Placed,
    sentEntry: number
  ) => {
    const isLatest = startRead(at, skuId);

    try {
      const usual = await readUsual(at, skuId);

      if (isLatest()) {
        rereading.current.delete(skuId);
        patchSku(skuId, () => usual);
        markRead(skuId);
      }

      dropPlaced(skuId, sentEntry);
    } catch {
      if (!isLatest()) return dropPlaced(skuId, sentEntry);
      if (!rereading.current.has(skuId)) return;

      // 기억됐는지 모르는 상태로 둔다. 다음에 입고할 때 다시 읽는다.
      patchSku(skuId, () => ({
        usualShelfId: sent.shelf?.id ?? null,
        usualShelfCode: null,
      }));
    }
  };

  /** 인쇄대기 창이 입고한 상품. 다 읽을 때까지는 정해진 선반을 모르는 것으로 둔다. */
  const rereadReceived = async (at: string, skuId: string) => {
    const isLatest = startRead(at, skuId);

    try {
      const stock = await readStock(at, skuId);

      if (!isLatest()) return;
      if (isUsualUnread(stock)) throw new Error(USUAL_UNREAD);

      patchSku(skuId, () => ({
        onHandQuantity: onHandOf(stock),
        usualShelfId: stock.usualShelfId ?? null,
        usualShelfCode: stock.usualShelfCode ?? null,
        canRememberUsual: stock.canRememberUsual === true,
      }));
      rereading.current.delete(skuId);
      markRead(skuId);
    } catch {
      if (!isLatest()) return;

      patchSku(skuId, () => ({ usualShelfId: '', usualShelfCode: null }));
    }
  };

  const reread = useRef(rereadReceived);
  reread.current = rereadReceived;
  const bumpRead = useRef(startRead);
  bumpRead.current = startRead;

  useEffect(() => {
    if (mode !== 'in' || !warehouseId) return;

    // 상품을 모르는 적치와 선반 변경은 그 전에 찾아 둔 상품을 나중에 골라도 다시 읽게 고를 때마다 센다.
    const idOf = (r: QueueReceipt) =>
      r.skuIds && !r.isShelfChange ? r.key : `${r.key} ${picks}`;
    const inBox = latest.current.group?.skus.map((s) => s.skuId) ?? [];
    const fresh = queueReceipts.filter(
      (r) =>
        r.state === 'received' &&
        (r.warehouseId ?? warehouseId) === warehouseId &&
        !rereadKeys.current.has(idOf(r))
    );
    const skuIds = [...new Set(fresh.flatMap((r) => r.skuIds ?? inBox))];

    if (!skuIds.length) return;

    for (const r of fresh) rereadKeys.current.add(idOf(r));
    for (const skuId of skuIds) {
      rereading.current.add(skuId);
      // 차례를 기다리는 사이 먼저 떠난 읽기가 끝나도 옛 선반을 쓰지 않는다.
      bumpRead.current(warehouseId, skuId);
    }

    // 앞서 찍은 바코드가 재고를 더하는 중일 수 있어 차례를 기다려 읽는다.
    void inTurn(() =>
      Promise.all(
        skuIds
          .filter((id) =>
            latest.current.group?.skus.some((s) => s.skuId === id)
          )
          .map((id) => reread.current(warehouseId, id))
      )
    );
  }, [mode, queueReceipts, warehouseId, picks]);

  /** 다른 창이 보낸 것의 결과를 아직 몰라 입고할 수 없으면 알릴 글. */
  const blockedOf = (at: string, skuIds: string[]) =>
    blockedBySent(latest.current.queueReceipts, at, skuIds);

  /** 그 상품을 인쇄대기로 입고한 것이 그사이 늘었는지 본다. */
  const queueReceivedOf = (at: string, skuId: string, all: QueueReceipt[]) =>
    all.filter((r) => r.state === 'received' && isReceiptOf(r, at, skuId))
      .length;

  const write = async (lines: Line[]) => {
    if (!warehouseId) return;

    const baseId = system.data?.items.find(
      (l) => l.systemRole === 'inbound_default'
    )?.id;
    const planned = [];

    for (const l of lines) {
      const stock = await api.request<SkuWarehouseStock>({
        path: `/inventory/stocks/sku/${encodeURIComponent(l.skuId)}/warehouse/${encodeURIComponent(warehouseId)}`,
      });
      const onHand = onHandOf(stock);
      const at = pickAdjustLocation(stock.details, baseId);

      if (l.quantity > onHand)
        throw new StockError(`${l.name} 재고가 ${count(onHand)}개뿐이에요`);
      if ('error' in at) throw new StockError(`${l.name}: ${at.error}`);
      planned.push({ l, locationId: at.locationId });
    }

    try {
      for (const { l, locationId } of planned) {
        const body = {
          skuId: l.skuId,
          warehouseId,
          locationId,
          delta: -l.quantity,
          reason: l.memo ? `출고 · ${l.memo}` : '출고',
        };
        await sendOnce(body, adjust.mutateAsync);
        counted(l.skuId, -l.quantity);
        setQty((q) => without(q, l.skuId));
        queue([l]);
      }
    } finally {
      void qc.invalidateQueries({ queryKey: ['stock-groups'] });
    }
    void qc.invalidateQueries({ queryKey: ['stock-groups'] });
    setErr('');
    show({
      kind: 'shipped',
      detail: inboundToastDetail(lines),
    });
  };

  const run = async (go: () => Promise<void>) => {
    if (running.current) return;

    running.current = true;
    setBusy(true);
    setQueueNote('');
    try {
      await go();
    } catch (e) {
      setErr(mode === 'in' ? refusalText(e, [400]) : stockErrorText(e));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  /** 확인을 시작한 뒤 작업자가 고쳤는지. 적은 번호가 찾은 선반으로 바뀐 것은 고친 것이 아니다. */
  const isEdited = (lines: Array<{ skuId: string; sent: Placed }>) => {
    const now = latest.current;

    return (
      now.qty !== qty ||
      now.memo !== memo ||
      (now.group && groupKey(now.group)) !== (shown && groupKey(shown)) ||
      lines.some(({ skuId, sent }) => isReplaced(now.placed[skuId], sent))
    );
  };

  const receiveTyped = async (
    typed: StockSku[],
    at: string,
    unread: Set<string>
  ) => {
    if (!typed.length)
      return refuse('입고수량을 넣어 주세요', { kind: 'no-qty' });
    if (typed.some((s) => scannedIntoQty(qty[s.skuId] ?? '')))
      return refuse(SCANNED_INTO_QTY, { kind: 'scanned-qty' });

    const skuIds = typed.map((s) => s.skuId);
    const blocked = blockedOf(at, skuIds);

    if (blocked) return show({ kind: 'warn', detail: blocked });

    const note = memo.trim();
    const lines: Array<Line & { sent: Placed }> = [];

    for (const s of typed) {
      const { skuId, skuName } = s;
      const wrong: Mistake = { kind: 'shelf', skuId };
      let known = s;

      if (unread.has(skuId) || isUsualUnread(s)) {
        const isLatest = startRead(at, skuId);

        try {
          const usual = await readUsual(at, skuId);

          if (!isLatest())
            return show({ kind: 'warn', detail: CHANGED_WHILE_CHECKING });

          rereading.current.delete(skuId);
          known = { ...s, ...usual };
          patchSku(skuId, () => usual);
          markRead(skuId);
        } catch (e) {
          if (!isLatest())
            return show({ kind: 'warn', detail: CHANGED_WHILE_CHECKING });

          return refuse(stockErrorText(e), { ...wrong, unread: true });
        }
      }

      const { text, shelf } = placedOf(known);
      const found = shelf ?? (text.trim() ? await findShelf(at, text) : null);
      const sent = { text, shelf: found };

      stopIfClosed();

      if (isEdited([...lines, { skuId, sent }]))
        return show({ kind: 'warn', detail: CHANGED_WHILE_CHECKING });

      if (!found && text.trim())
        return refuse(unknownShelfText(text, canCreateShelf), wrong);
      if (!found && usualShelf(known))
        return refuse(noShelfText(skuName), wrong);

      markRight(skuId);
      lines.push({
        skuId,
        name: skuName,
        quantity: Number(qty[skuId]),
        memo: note,
        shelf: found ?? undefined,
        remember: found !== null && known.canRememberUsual === true,
        sent,
      });
    }

    const blockedNow = blockedOf(at, skuIds);

    if (blockedNow) return show({ kind: 'warn', detail: blockedNow });
    if (
      lines.some((l) => rereading.current.has(l.skuId)) ||
      qc.isMutating({ mutationKey: [CREATE_SHELF] }) > 0
    )
      return show({ kind: 'warn', detail: CHANGED_WHILE_CHECKING });

    const sentEntries = new Map(skuIds.map((id) => [id, entryOf(id)]));

    await sendOnce({ warehouseId: at, items: itemsOf(lines) }, (body) => {
      typedId.current = body.idempotencyKey;

      return inbound.mutateAsync(body);
    });
    setErr('');
    setMistake(null);
    for (const l of lines) counted(l.skuId, l.quantity);
    queue(lines);
    received(at, lines, '아직 선반에 안 넣었어요');

    for (const { skuId, remember, sent } of lines) {
      const sentEntry = sentEntries.get(skuId) ?? 0;
      setQty((q) => (q[skuId] === qty[skuId] ? without(q, skuId) : q));

      if (remember) {
        rereading.current.add(skuId);
        void rereadUsual(at, skuId, sent, sentEntry);
      } else dropPlaced(skuId, sentEntry);
    }
  };

  const save = () =>
    run(async () => {
      if (!shown) return;

      const typed = shown.skus.filter((s) => Number(qty[s.skuId] || 0) > 0);

      if (mode === 'in') {
        if (!warehouseId) return;

        // 누른 때의 상품 정보로 입고하므로, 그때 다시 읽던 상품도 누른 때를 기준으로 잡는다.
        const unread = new Set(rereading.current);

        return inTurn(() => receiveTyped(typed, warehouseId, unread));
      }
      if (!typed.length) return setErr(`${io}수량을 넣어 주세요`);
      if (typed.some((s) => (qty[s.skuId] ?? '').length >= 8))
        return setErr(SCANNED_INTO_QTY);

      await write(
        typed.map((s) => ({
          skuId: s.skuId,
          name: s.skuName,
          quantity: Number(qty[s.skuId]),
          memo: memo.trim(),
        }))
      );
    });

  const failScan = (text: string) => {
    failures.current.push(text);
    setErr(failures.current.join(' · '));
  };

  const resolveScan = async (scanned: Scan): Promise<Line> => {
    const { code, quantity, memo: note } = scanned;
    const n = Number(quantity);

    if (scannedIntoQty(quantity)) throw new WrongScanError(SCANNED_INTO_QTY);
    if (!(n > 0)) throw new WrongScanError('수량을 넣어 주세요');

    const [hit] = await byBarcode.mutateAsync(code).catch((e: unknown) => {
      const text = `상품을 찾지 못해 입고하지 않았어요 ${code}.`;

      if (isRefused(e) && e instanceof ApiError && WRONG.includes(e.status))
        throw new WrongScanError(`${text} ${refusalText(e)}`);

      throw new NotSentError(`${text} ${errorMessage(e)}`);
    });

    if (!hit) throw new WrongScanError(`등록되지 않은 바코드예요 ${code}`);

    const blocked = blockedOf(scanned.warehouseId, [hit.id]);

    if (blocked) throw new NotSentError(blocked);

    return {
      skuId: hit.id,
      name: hit.name,
      quantity: n * scanIncrement(hit, code),
      memo: note,
      shelf:
        usualShelf(await readUsual(scanned.warehouseId, hit.id)) ?? undefined,
    };
  };

  /** 앞서 보낸 입고가 선반을 새로 정할 수 있다. 그 결과를 알기 전에는 선반을 읽지 않는다. */
  const stopIfEarlierPending = async (at: string, id: string) => {
    if (!runtime) return;

    const pending = await runtime.store.pending(await runtime.getScope());

    if (
      pending.some(
        (op) => op.id !== id && op.resource === `/inbound/simple:${at}`
      )
    )
      throw new WorkBlockedError();
  };

  const isScanSent = async (id: string) =>
    runtime
      ? (await runtime.store.get(id)) !== null
      : sentScans.current.has(id);

  /** 다시 재생된 스캔은 목록 재고에 이미 들었을 수 있어 더하지 않고 다시 읽는다. */
  const recount = async (at: string, skuId: string) => {
    const stock = await readStock(at, skuId).catch(() => null);

    if (!stock) return false;

    patchSku(skuId, () => ({
      onHandQuantity: onHandOf(stock),
    }));

    return true;
  };

  // 앞선 개별입고가 선반을 새로 정할 수 있어, 차례가 온 뒤에 선반을 읽는다.
  const receiveScan = (
    scanned: Scan,
    id: string,
    keep: (change: (stored: Scan) => Scan) => Promise<Scan | undefined>
  ) =>
    inTurn(async () => {
      stopIfClosed();

      const at = scanned.warehouseId;
      let { line } = scanned;
      const wasSent = line !== undefined && (await isScanSent(id));
      let replayed = wasSent;
      stopIfClosed();

      // 보낸 적 없는 스캔은 저장된 선반이 옛것일 수 있어 다시 정한다.
      while (!wasSent) {
        await stopIfEarlierPending(at, id);
        const before = latest.current.queueReceipts;
        const old = JSON.stringify(line);

        try {
          line = await resolveScan(scanned);
        } catch (e) {
          stopIfClosed();

          if (e instanceof WrongScanError) return failScan(e.message);

          throw e;
        }
        stopIfClosed();

        const resolved = line;
        // 그사이 다른 앱이 같은 스캔을 보냈으면 저장된 내용 그대로 다시 보낸다.
        const isSentElsewhere = await isScanSent(id);
        line = (
          await keep((s) =>
            !isSentElsewhere && JSON.stringify(s.line) === old
              ? { ...s, line: resolved }
              : s
          )
        )?.line;
        stopIfClosed();

        if (!line) return;
        if (isSentElsewhere) {
          replayed = true;
          break;
        }

        const blocked = blockedOf(at, [line.skuId]);

        if (blocked) throw new NotSentError(blocked);

        replayed = line !== resolved;

        if (
          queueReceivedOf(at, line.skuId, before) ===
          queueReceivedOf(at, line.skuId, latest.current.queueReceipts)
        )
          break;
      }

      if (!line) return;

      const lines = [line];
      sentScans.current.add(id);

      try {
        await inbound.mutateAsync({
          warehouseId: scanned.warehouseId,
          items: itemsOf(lines),
          idempotencyKey: id,
        });
      } catch (e) {
        if (!isRefused(e)) throw e;

        stopIfClosed();

        return failScan(refusalText(e, [400]));
      }

      // 닫힌 창에서 끝난 스캔은 남겨 두고, 다시 열린 창이 같은 결과를 받아 마무리한다.
      stopIfClosed();

      if (scanned.toQueue) {
        let first = false;
        await keep((s) => {
          first = !s.labelled;

          return { ...s, labelled: true };
        });
        stopIfClosed();

        if (first) queue(lines, true);
      }

      setErr(failures.current.join(' · '));
      const oneLeft = '정해진 선반이 없어 적치에 남겼어요';
      received(at, lines, oneLeft);

      if (!replayed) counted(line.skuId, line.quantity);
      else if (!(await recount(at, line.skuId)))
        received(at, lines, oneLeft, ' · 현재재고를 확인하지 못했어요');
    });

  const scan = () => {
    const code = bar.trim();
    setBar('');

    if (!code) return;
    if (mode === 'in') {
      if (!warehouseId) return;
      if (scanQueue.size() === 0) failures.current = [];

      setQueueNote('');

      return scanQueue.enqueue({
        warehouseId,
        code,
        quantity: barQty,
        memo: memo.trim(),
        toQueue,
      });
    }
    if (running.current)
      return setErr(
        `앞 바코드를 처리하는 중이에요. ${code} 를 다시 찍어 주세요`
      );

    return run(async () => {
      const n = Number(barQty);

      if (scannedIntoQty(barQty)) return setErr(SCANNED_INTO_QTY);
      if (!(n > 0)) return setErr('수량을 넣어 주세요');

      const [hit] = await byBarcode.mutateAsync(code);

      if (!hit) return setErr(`등록되지 않은 바코드예요 ${code}`);

      await write([
        {
          skuId: hit.id,
          name: hit.name,
          quantity: n * scanIncrement(hit, code),
          memo: memo.trim(),
        },
      ]);
    });
  };

  const enter = (go: () => void) => (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;

    e.preventDefault();
    go();
  };

  const move = (i: number) => (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      inputs.current[i + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
    } else enter(() => void save())(e);
  };

  const scanError = scanQueue.error();
  const settleScan = (go: () => Promise<void>) => {
    void go().catch(() => {});
    barInput.current?.focus();
  };

  const tabCls = (on: boolean) => (on ? 'tab on' : 'tab');

  const widths = COLUMN_WIDTHS[mode];
  const table = shown && (
    <table>
      <thead>
        <tr>
          <th scope="col" style={{ width: widths[0] }}>
            바코드번호
          </th>
          <th scope="col" style={{ width: widths[1] }}>
            위치
            {mode === 'in' && <ShelfHelp />}
          </th>
          <th scope="col" style={{ width: widths[2] }}>
            옵션이름
          </th>
          <th scope="col" className="n" style={{ width: widths[3] }}>
            원가
          </th>
          <th scope="col" className="n" style={{ width: widths[4] }}>
            창고별현재재고
          </th>
          <th scope="col" className="n" style={{ width: widths[5] }}>
            현재재고
          </th>
          <th scope="col" className="n" style={{ width: widths[6] }}>
            {io}수량
          </th>
          <th scope="col" className="n" style={{ width: widths[7] }}>
            {io} 후
          </th>
        </tr>
      </thead>
      <tbody>
        {shown.skus.map((s, i) => {
          const n = Number(qty[s.skuId] || 0);

          return (
            <tr key={s.skuId} data-sku={s.skuId}>
              <td className="code">{s.barcodes[0] ?? '-'}</td>
              {mode === 'in' ? (
                <td>
                  <ShelfField
                    sku={s}
                    warehouseId={warehouseId}
                    label={`${s.skuName} 위치`}
                    value={placedOf(s).shelf}
                    text={placedOf(s).text}
                    invalid={isWrongShelf(s)}
                    canCreate={canCreateShelf}
                    onText={(text) => place(s.skuId, { text, shelf: null })}
                    onPick={(shelf, _created, enteredAt) =>
                      place(
                        s.skuId,
                        { text: shelf.code, shelf },
                        enteredAt === null
                      )
                    }
                    onDone={() => inputs.current[i]?.focus()}
                  />
                </td>
              ) : (
                <td className="loc">{s.shelfPosition ?? '-'}</td>
              )}
              <td>
                <span className="pname">{s.skuName}</span>{' '}
                <button
                  type="button"
                  className="tl"
                  onClick={() => onHistory(shown, s)}
                >
                  내역
                </button>
              </td>
              <td className="n">-</td>
              <td className="n">{count(s.onHandQuantity)} 개</td>
              <td className="n">{count(s.onHandQuantity)} 개</td>
              <td className="n">
                <input
                  ref={(el) => {
                    inputs.current[i] = el;
                  }}
                  className="qty"
                  inputMode="numeric"
                  placeholder="0"
                  aria-label={`${s.skuName} ${io}수량`}
                  aria-invalid={isWrongQty(s.skuId) || undefined}
                  value={qty[s.skuId] ?? ''}
                  onChange={(e) =>
                    setQty({
                      ...qty,
                      [s.skuId]: digits(e.target.value),
                    })
                  }
                  onKeyDown={move(i)}
                />
              </td>
              <td className="n" style={{ fontWeight: 600 }}>
                {n ? count(s.onHandQuantity + (mode === 'out' ? -n : n)) : '-'}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
  const submit = (
    <button
      type="button"
      className="btn lg dark"
      style={{ minWidth: 180, justifyContent: 'center' }}
      disabled={busy}
      onClick={() => void save()}
    >
      {io}하기
    </button>
  );

  return (
    <div className="dim" inert={covered || undefined}>
      <section
        ref={box}
        className="popbox"
        role="dialog"
        aria-modal="true"
        aria-label={`상품 ${io}`}
      >
        <div className="pophead">
          <h2>상품 {io}</h2>
          <div className="headbtns">
            {mode === 'in' && (
              <PutawayButton
                warehouseId={warehouseId}
                onOpen={() => warehouseId && openPutaway(warehouseId)}
              />
            )}
            <button type="button" className="btn" onClick={close}>
              닫기 <span className="kbd">Esc</span>
            </button>
          </div>
        </div>
        <div className="tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'each'}
            className={tabCls(tab === 'each')}
            onClick={() => setTab('each')}
          >
            개별{io}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'bar'}
            className={tabCls(tab === 'bar')}
            onClick={() => setTab('bar')}
          >
            바코드{io}
          </button>
        </div>
        <section className="card">
          {tab === 'each' && (
            <>
              <div className="frow">
                <div className="fl">상품명</div>
                <div className="fc">
                  <input
                    className="field"
                    style={{ width: 380 }}
                    aria-label="상품명"
                    placeholder="상품명을 넣고 Enter"
                    value={find}
                    onChange={(e) => setFind(e.target.value)}
                    onKeyDown={enter(() => setAsked(find.trim()))}
                  />
                  <button
                    type="button"
                    className="btn dark"
                    onClick={() => setAsked(find.trim())}
                  >
                    상품검색
                  </button>
                  <button type="button" className="btn" onClick={onOpenQueue}>
                    바코드 인쇄대기 목록
                  </button>
                </div>
              </div>
              {asked && found.data && (
                <div className="frow">
                  <div className="fl">검색 결과</div>
                  <div className="fc">
                    {found.data.data.length === 0 && (
                      <span className="lbl">찾는 상품이 없어요</span>
                    )}
                    {found.data.data.map((g) => (
                      <button
                        key={groupKey(g)}
                        type="button"
                        className="btn sm"
                        onClick={() => {
                          setGroup(g);
                          setPicks((n) => n + 1);
                          setAsked(null);
                          setQty({});
                          setPlaced({});
                          setMistake(null);
                          setWrongShelves({});
                        }}
                      >
                        {g.groupName}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
          <div className="frow">
            <div className="fl">{io}일자</div>
            <div className="fc">
              <input
                className="field"
                style={{ width: 112 }}
                aria-label="작업일자"
                value={today()}
                readOnly
              />
              <span className="lbl">창고</span>
              <b>{warehouseName ?? '-'}</b>
              <Select
                label="차수"
                value="1차"
                options={['1차']}
                onChange={() => {}}
                disabled
                title={UNSUPPORTED}
              />
              <label className="chk" style={{ marginLeft: 10 }}>
                <input
                  type="checkbox"
                  aria-label="바코드 인쇄대기 추가"
                  checked={toQueue}
                  onChange={(e) => toggleQueue(e.target.checked)}
                />
                바코드 인쇄대기 추가
              </label>
            </div>
          </div>
          <div className="frow">
            <div className="fl">작업메모</div>
            <div className="fc">
              <input
                className="field"
                style={{ width: 380 }}
                aria-label="작업메모"
                value={memo}
                onChange={(e) => setMemo(e.target.value)}
              />
              <span className="lbl" style={{ marginLeft: 10 }}>
                작업처리여부
              </span>
              <Select
                label="작업처리여부"
                value="미지정"
                options={['미지정']}
                onChange={() => {}}
                disabled
                title={UNSUPPORTED}
              />
            </div>
          </div>
          {tab === 'bar' && (
            <>
              <div className="frow">
                <div className="fl">{io}수량</div>
                <div className="fc">
                  <input
                    className="qty"
                    aria-label="수량"
                    inputMode="numeric"
                    value={barQty}
                    onChange={(e) => setBarQty(digits(e.target.value))}
                  />
                  <span className="lbl">찍을 때마다 이 수량만큼 {io}돼요</span>
                </div>
              </div>
              <div className="frow">
                <div className="fl">바코드 번호</div>
                <div className="fc">
                  <input
                    className="field"
                    style={{ width: 380 }}
                    aria-label="바코드 번호"
                    placeholder="상품 바코드를 찍어 주세요"
                    autoFocus
                    ref={barInput}
                    value={bar}
                    onChange={(e) => setBar(e.target.value)}
                    onKeyDown={enter(() => void scan())}
                  />
                  {mode === 'in' && (
                    <span className="lbl">
                      바코드가 붙은 상품만 찍어 주세요. 없으면 개별입고로 해
                      주세요
                    </span>
                  )}
                </div>
              </div>
            </>
          )}
        </section>
        {err && (
          <div className="errline" role="alert">
            {err}
          </div>
        )}
        {scanError !== undefined && (
          <ReceiveScanRecovery
            message={
              scanQueue.storageError()
                ? SCAN_STORAGE_MESSAGE
                : scanError instanceof WorkBlockedError
                  ? scanError.message
                  : stockErrorText(scanError)
            }
            busy={false}
            canRetry
            canExclude={
              (scanError instanceof WorkBlockedError ||
                scanError instanceof NotSentError) &&
              !scanQueue.storageError()
            }
            onRetry={() => settleScan(scanQueue.retryHead)}
            onExclude={() => settleScan(scanQueue.rejectHead)}
          />
        )}
        {queueNote && (
          <div className="errline" role="alert">
            {queueNote}
          </div>
        )}
        <SaveToast toast={toast} />
        {tab === 'each' && (
          <>
            <div className="pline">
              <span className="lbl">상품명</span>
              <b>{shown?.groupName ?? '-'}</b>
              <span className="lbl" style={{ marginLeft: 14 }}>
                공급처명
              </span>
              <span>-</span>
              <span className="lbl" style={{ marginLeft: 14 }}>
                상품설명
              </span>
              <span>-</span>
            </div>
            <section
              className={mode === 'in' ? 'card grow1 ioin' : 'card grow1'}
            >
              {shown && mode === 'in' ? (
                <>
                  <div className="scroll">{table}</div>
                  <div className="iofoot">{submit}</div>
                </>
              ) : shown ? (
                <>
                  {table}
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 8,
                      padding: 20,
                    }}
                  >
                    {submit}
                    <span className="lbl">↑↓ 옵션 이동 · Enter {io}</span>
                  </div>
                </>
              ) : (
                <div className="empty">상품명을 검색해 주세요</div>
              )}
            </section>
          </>
        )}
      </section>
    </div>
  );
}
