import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  LABEL_MAX_COPIES,
  LABEL_MAX_TOTAL,
} from '@packages/domain-types/inventory-label';
import { Select } from '../core/design/Select';
import { useApiClient } from '../core/data/ApiClientProvider';
import { localStoragePrefs, type DevicePrefs } from '../core/data/devicePrefs';
import {
  NO_LABEL_PRINTER_MESSAGE,
  PRINTER_FAILURE_MESSAGE,
  type PrintRaw,
} from '../core/hardware/print/labelPrinter';
import { fetchSkuLabels, type SkuLabelSize } from '../domains/labels/labelApi';
import {
  SKU_LABEL_SIZES,
  SKU_LABEL_SIZE_KEY,
  readSkuLabelSize,
  usePrintLabels,
} from '../domains/labels/usePrintLabels';
import { useWarehouse } from '../app/warehouse-context';
import { useWarehouses } from '../domains/warehouse/useWarehouses';
import { useWorkRuntime } from '../core/operations/OperationContext';
import { WorkBlockedError } from '../core/operations/operationStore';
import { workSummary } from '../core/operations/pendingWork';
import { useWorkPermissions } from '../core/operations/useWorkCapabilities';
import { SaveToast, useSaveToast } from '../domains/inbound/SaveToast';
import { NETWORK_FAILURE_MESSAGE } from '../core/data/errorMessage';
import { ApiError } from '../core/data/httpClient';
import { StockError, refusalText, stockErrorText } from './api';
import {
  blockedBySent,
  copiesInParts,
  LABEL_QUEUE_RECEIVE_PATH,
  labelQueueKey,
  patchQueueCopies,
  readLabelQueue,
  useConsumeQueue,
  useDeleteQueueLines,
  useLabelQueue,
  useReceiveQueue,
  type LabelQueueLine,
  type LabelQueueReceiveBody,
  type LabelQueueSort,
  type QueueReceipt,
} from './labelQueue';
import { isInboundOf, PUT_NOW } from './putaway';
import { PutawayButton } from './PutawayView';
import { ShelfField } from './ShelfField';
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
} from './shelves';
import { SkeletonTableRows } from './Skeleton';
import { StockWindow, useFocusBack } from './StockWindow';

const SORTS: { value: LabelQueueSort; name: string }[] = [
  { value: 'created', name: '넣은 순' },
  { value: 'name', name: '상품명순' },
  { value: 'supplier', name: '공급처순' },
];

const digits = (v: string) => v.replace(/[^0-9]/g, '');
const count = (n: number) => n.toLocaleString('ko-KR');
const validCopies = (n: number) =>
  Number.isInteger(n) && n >= 1 && n <= LABEL_MAX_COPIES;
const COPIES_TEXT = `매수는 1~${LABEL_MAX_COPIES}장으로 넣어 주세요`;
export const QUEUE_LOAD_FAILED = '인쇄대기 목록을 불러오지 못했어요';
export const QUEUE_CHANGED =
  '인쇄대기 매수가 바뀌었어요. 목록을 다시 확인해 주세요';
export const RECEIVED_PRINT_AGAIN =
  '입고는 끝났어요. 목록을 다시 확인하고 인쇄를 다시 눌러 주세요';
export const RECEIVED_COPIES_CHANGED =
  '입고는 끝났어요. 그 사이 인쇄대기 매수가 바뀌어 인쇄하지 않았어요. 매수를 확인하고 다시 골라 주세요';

const printedList = (items: PrintItem[]) =>
  items
    .map(
      ({ line, copies }) =>
        `${line.productName} · ${line.optionName} (${line.received ? '입고됨' : '미입고'}) ${count(copies)}장`
    )
    .join(', ');

const printedNotRemoved = (items: PrintItem[]) =>
  `바코드는 인쇄했는데 목록에서 빼지 못했어요. 아래 줄의 매수를 인쇄한 장수만큼 줄여 주세요. ${printedList(items)}`;

const printedRemoveUnknown = (items: PrintItem[]) =>
  `바코드는 인쇄했는데 목록에서 뺐는지 확인하지 못했어요. 목록을 다시 불러와 먼저 확인하고, 아직 줄지 않은 줄만 인쇄한 장수만큼 줄여 주세요. ${printedList(items)}`;

const overTotal = (sheets: number) =>
  `한 번에 ${count(LABEL_MAX_TOTAL)}장까지 인쇄할 수 있어요. 지금 ${count(sheets)}장이에요`;

interface PrintItem {
  line: LabelQueueLine;
  copies: number;
}

const inParts = <T extends object>(
  items: PrintItem[],
  idOf: (line: LabelQueueLine) => T
) =>
  items.flatMap(({ line, copies }) =>
    copiesInParts(copies).map((part) => ({ ...idOf(line), copies: part }))
  );

/** 보낼 입고 한 번. 결과를 모르면 이 본문과 키 그대로 다시 보낸다 */
interface Receipt {
  key: string;
  body: LabelQueueReceiveBody;
  lines: LabelQueueLine[];
  /** 선반 없이 입고존에 남는 상품 */
  leftSkuIds: string[];
}

/** 끝난 적치와 선반 변경. 이 창이 보낸 입고는 스스로 목록을 다시 읽어 넣지 않는다 */
const shelfSetKeys = (receipts: QueueReceipt[]) =>
  receipts
    .filter(
      (r) =>
        r.state === 'received' &&
        (r.skuIds === null || r.isShelfChange || r.isPutaway)
    )
    .map((r) => r.key);

const isSameLine = (now: LabelQueueLine | undefined, seen: LabelQueueLine) =>
  now !== undefined &&
  now.copies === seen.copies &&
  now.received === seen.received &&
  now.deleted === seen.deleted;

const isSameUsual = (now: LabelQueueLine, seen: LabelQueueLine) =>
  now.usualShelfId === seen.usualShelfId &&
  now.usualShelfCode === seen.usualShelfCode &&
  now.canRememberUsual === seen.canRememberUsual;

const sentText = ([first, ...rest]: LabelQueueLine[]) =>
  `${first.productName} ${first.optionName} ${count(first.copies)}장${rest.length ? ` 외 ${count(rest.length)}건` : ''}`;

function landedText({ landed }: LabelQueueLine) {
  if (!landed) return '-';

  return landed.pending ? '입고존 · 적치 대기' : (landed.code ?? '-');
}

const NO_RECEIPTS: QueueReceipt[] = [];

export function LabelQueueWindow({
  warehouseId,
  prefs = localStoragePrefs,
  print,
  onReceipt,
  queueReceipts = NO_RECEIPTS,
  onPutaway,
  onClose,
}: {
  warehouseId: string | null;
  prefs?: DevicePrefs;
  print?: PrintRaw;
  onReceipt?(receipt: QueueReceipt): void;
  /** 이 창과 적치 창이 보낸 것의 결과. 결과를 모르는 적치가 있으면 입고하지 않는다 */
  queueReceipts?: QueueReceipt[];
  onPutaway(warehouseId: string, skuId?: string): void;
  onClose(): void;
}) {
  const api = useApiClient();
  const qc = useQueryClient();
  const { warehouseName: here } = useWarehouse();
  const [sort, setSort] = useState<LabelQueueSort>('created');
  const [size, setSize] = useState<SkuLabelSize>(() => readSkuLabelSize(prefs));
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [allCopies, setAllCopies] = useState('1');
  const [target, setTarget] = useState(warehouseId ?? '');
  const [asking, setAsking] = useState<LabelQueueLine[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [patchedAt, setPatchedAt] = useState(0);
  const running = useRef(false);
  const unsaved = useRef(drafts);
  const [placed, setPlaced] = useState<Record<string, Placed>>({});
  const [mistake, setMistake] = useState<{ id: string } | null>(null);
  const [wrongIds, setWrongIds] = useState<ReadonlySet<string>>(new Set());
  const [unsettled, setUnsettled] = useState<Receipt | null>(null);
  const table = useRef<HTMLTableElement>(null);
  const closed = useRef(false);
  const isSent = unsettled !== null;
  const latest = useRef({ picked, placed, target, isSent, queueReceipts });
  latest.current = { picked, placed, target, isSent, queueReceipts };
  const rereadKeys = useRef(new Set<string>());
  const { toast, show, hide } = useSaveToast();
  const canCreateShelf = useWorkPermissions().data?.createShelf === true;
  const findShelf = useFindShelf();
  const runtime = useWorkRuntime();
  const runner = runtime?.runner;
  const queue = useLabelQueue(sort, target);
  const warehouses = useWarehouses();
  const remove = useDeleteQueueLines();
  const consume = useConsumeQueue();
  const receive = useReceiveQueue();
  const { run, busy } = usePrintLabels(prefs, print);
  useFocusBack();

  const lines = queue.data ?? [];
  const isPicked = (id: string) => picked === null || picked.has(id);
  const chosen = lines.filter((l) => isPicked(l.id));
  const printable = chosen.filter((l) => !l.deleted);
  const unreceived = printable.filter((l) => !l.received);
  const sheets = printable.reduce((t, l) => t + l.copies, 0);
  // 한 줄이 혼자 상한을 넘으면 나눠 인쇄할 수밖에 없다.
  const inTurns = printable.length === 1 && sheets > LABEL_MAX_TOTAL;
  const allPicked = lines.length > 0 && chosen.length === lines.length;
  const nameOf = (id: string) =>
    warehouses.data?.find((w) => w.id === id)?.name ??
    (id === warehouseId ? here : null) ??
    '고른 창고';
  const pending = working || busy;
  const locked = pending || saving || refreshing;
  const frozen = locked || isSent;
  const offline = queue.fetchStatus === 'paused';
  const { refetch } = queue;
  const subscribe = useCallback(
    (onChange: () => void) => runner?.subscribe(onChange) ?? (() => {}),
    [runner]
  );
  /** 결과를 모르는 입고는 기기에 저장돼 있어 창을 닫아도 이어진다 */
  const canLeave = useSyncExternalStore(
    subscribe,
    () =>
      runner
        ?.getSnapshot()
        .some(
          (op) =>
            op.id === unsettled?.key &&
            (op.status === 'uncertain' || op.attempts > 1)
        ) ?? false
  );
  const unknown = canLeave || !working ? unsettled : null;
  // 연결을 기다리는 목록 읽기는 두고 떠나도 된다.
  const canClose =
    !locked || canLeave || (offline && !busy && !saving && !isSent);

  unsaved.current = drafts;

  useEffect(() => {
    closed.current = false;

    return () => {
      closed.current = true;
    };
  }, []);

  const refreshCount = useCallback(
    () =>
      void qc.invalidateQueries({
        queryKey: labelQueueKey('created'),
        exact: true,
      }),
    [qc]
  );

  useEffect(() => {
    if (target && queue.dataUpdatedAt) refreshCount();
  }, [target, queue.dataUpdatedAt, refreshCount]);

  useEffect(() => refreshCount, [refreshCount]);

  useEffect(() => {
    if (mistake)
      table.current
        ?.querySelector<HTMLInputElement>(
          `[data-line="${mistake.id}"] .shelfin`
        )
        ?.focus();
  }, [mistake]);

  useEffect(() => {
    const back = async () => {
      if (document.visibilityState === 'hidden') return;

      if (running.current || Object.keys(unsaved.current).length > 0) return;

      running.current = true;
      setRefreshing(true);

      try {
        await refetch();
      } finally {
        running.current = false;
        setRefreshing(false);
      }
    };
    const onBack = () => void back();

    window.addEventListener('focus', onBack);
    document.addEventListener('visibilitychange', onBack);

    return () => {
      window.removeEventListener('focus', onBack);
      document.removeEventListener('visibilitychange', onBack);
    };
  }, [refetch]);

  // 적치나 선반 변경이 끝나면 정해진 선반이 바뀌었을 수 있어, 다시 읽기 전의 목록으로 입고하지 않는다.
  useEffect(() => {
    const fresh = shelfSetKeys(queueReceipts).filter(
      (key) => !rereadKeys.current.has(key)
    );

    if (!fresh.length) return;

    for (const key of fresh) rereadKeys.current.add(key);

    setPatchedAt(Date.now());
    // 보이는 목록은 refetch 가 갈아 준다. 여기서 취소하면 인쇄 직전 확인이 옛 목록을 받는다.
    void qc.cancelQueries({
      queryKey: ['label-queue'],
      predicate: (q) => q.state.data === undefined || !q.isActive(),
    });
    void refetch();
  }, [qc, queueReceipts, refetch]);

  useEffect(() => {
    if (!queue.data) return;

    const ids = new Set(queue.data.map((l) => l.id));

    setDrafts((now) =>
      Object.keys(now).every((id) => ids.has(id))
        ? now
        : Object.fromEntries(Object.entries(now).filter(([id]) => ids.has(id)))
    );
  }, [queue.data]);
  const outdated = queue.isError || queue.dataUpdatedAt < patchedAt;
  const stale = outdated || queue.fetchStatus !== 'idle';

  const say = (text: string) => {
    setMsg(text);
    setError('');
  };

  const fail = (err: unknown) => {
    setError(
      typeof err === 'string'
        ? err
        : err instanceof WorkBlockedError
          ? err.message
          : stockErrorText(err)
    );
    setMsg('');
  };

  const guard = async (go: () => Promise<void>) => {
    if (running.current) return;

    running.current = true;
    setWorking(true);
    try {
      await go();
    } catch (err) {
      fail(err);
    } finally {
      running.current = false;
      setWorking(false);
    }
  };

  const editing = async (go: () => Promise<void>) => {
    if (running.current) return;

    running.current = true;
    setSaving(true);
    setPatchedAt(Date.now());
    try {
      await go();
    } finally {
      await qc.invalidateQueries({
        queryKey: ['label-queue'],
        refetchType: 'none',
      });
      await qc.cancelQueries({ queryKey: ['label-queue'] });
      await queue.refetch();
      running.current = false;
      setSaving(false);
    }
  };

  const toggle = (id: string) =>
    setPicked((now) => {
      const next = new Set(now ?? lines.map((l) => l.id));
      if (next.has(id)) next.delete(id);
      else next.add(id);

      return next;
    });

  const changeSize = (value: SkuLabelSize) => {
    prefs.set(SKU_LABEL_SIZE_KEY, value);
    setSize(value);
  };

  const dropDraft = (id: string) => setDrafts(({ [id]: _, ...rest }) => rest);

  const saveCopies = (line: LabelQueueLine) => {
    const draft = drafts[line.id];

    if (draft === undefined) return;

    const n = Number(draft);

    if (n === line.copies) return dropDraft(line.id);
    if (!validCopies(n)) {
      dropDraft(line.id);

      return fail(COPIES_TEXT);
    }

    void editing(async () => {
      try {
        await patchQueueCopies(api, { id: line.id, copies: n });
      } catch (err) {
        fail(err);
      }
    }).finally(() => dropDraft(line.id));
  };

  const applyAll = () => {
    const n = Number(allCopies);

    if (!validCopies(n)) return fail(COPIES_TEXT);

    const todo = lines.filter((l) => l.copies !== n);

    void editing(async () => {
      let done = 0;

      try {
        for (const line of todo) {
          await patchQueueCopies(api, { id: line.id, copies: n });
          done += 1;
        }
        say(`모든 줄을 ${count(n)}장으로 맞췄어요`);
      } catch (err) {
        fail(
          `${count(done)}줄은 ${count(n)}장으로 맞췄고, 나머지 ${count(todo.length - done)}줄은 못 바꿨어요. ${stockErrorText(err)}`
        );
      }
    });
  };

  const deleteLines = (body: { ids: string[] } | { all: true }) =>
    guard(async () => {
      const res = await remove.mutateAsync(body);
      setPicked(new Set());
      say(`${count(res.deleted)}줄을 지웠어요`);
    });

  const markRight = (id: string) =>
    setWrongIds((now) => new Set([...now].filter((wrong) => wrong !== id)));

  const place = (id: string, next: Placed) => {
    if (latest.current.isSent) return;

    setPlaced((now) => ({ ...now, [id]: next }));
    if (next.shelf) markRight(id);
  };

  const focusNextShelf = () => {
    const fields = [
      ...(table.current?.querySelectorAll<HTMLInputElement>('.shelfin') ?? []),
    ];
    const at = fields.findIndex((el) => el === document.activeElement);

    fields[at + 1]?.focus();
  };

  const changeTarget = (next: string) => {
    if (next === target) return;

    setTarget(next);
    setPlaced({});
    setMistake(null);
    setWrongIds(new Set());
  };

  const warn = (detail: string, wrong?: { id: string }) => {
    setError('');
    setMsg('');
    if (wrong) {
      setMistake(wrong);
      setWrongIds((now) => new Set(now).add(wrong.id));
    }
    show({ kind: 'warn', detail });

    return null;
  };

  /** 줄마다 넣을 선반을 정한다. 한 줄이라도 막히면 아무것도 보내지 않는다. */
  const prepare = async (
    toReceive: LabelQueueLine[]
  ): Promise<Receipt | null> => {
    if (!target) throw new StockError('입고할 창고를 골라 주세요');

    const blocked = blockedBySent(
      queueReceipts,
      target,
      toReceive.map((l) => l.skuId)
    );

    if (blocked) return warn(blocked);

    const checked: Array<{ id: string; sent: Placed; known: LabelQueueLine }> =
      [];
    const shelves: NonNullable<LabelQueueReceiveBody['shelves']> = [];
    const leftSkuIds: string[] = [];
    const isEdited = () => {
      const now = latest.current;

      return (
        now.picked !== picked ||
        now.target !== target ||
        now.queueReceipts !== queueReceipts ||
        checked.some((c) => isReplaced(now.placed[c.id], c.sent))
      );
    };

    for (const line of toReceive) {
      const { id } = line;
      const known = lines.find((l) => l.id === id) ?? line;

      if (isUsualUnread(known))
        return warn(`${USUAL_UNREAD} 관리자에게 문의해 주세요`, { id });

      const { text, shelf } = placedOn(known, placed[id]);
      const found =
        shelf ?? (text.trim() ? await findShelf(target, text) : null);
      checked.push({ id, sent: { text, shelf: found }, known });

      if (isEdited()) return warn(CHANGED_WHILE_CHECKING);
      if (found) markRight(id);

      if (!found && text.trim())
        return warn(unknownShelfText(text, canCreateShelf), { id });
      if (!found && usualShelf(known))
        return warn(noShelfText(line.optionName), { id });

      if (found)
        shelves.push({
          id,
          locationId: found.id,
          ...(known.canRememberUsual && { rememberAsUsual: true }),
        });
      else leftSkuIds.push(line.skuId);
    }

    // 목록은 모든 창고가 함께 써서, 다른 창고로 보낸 입고라도 결과를 모르면 기다린다.
    if (runtime) {
      const waiting = await runtime.store.pending(await runtime.getScope());

      if (
        waiting.some(
          (op) =>
            op.path === LABEL_QUEUE_RECEIVE_PATH ||
            isInboundOf(
              op,
              target,
              toReceive.map((l) => l.skuId)
            )
        )
      )
        throw new WorkBlockedError();
    }

    const list = readLabelQueue(qc, sort, target);

    if (list?.status !== 'success') throw new StockError(QUEUE_LOAD_FAILED);
    if (
      list.fetchStatus !== 'idle' ||
      isEdited() ||
      qc.isMutating({ mutationKey: [CREATE_SHELF] }) > 0
    )
      return warn(CHANGED_WHILE_CHECKING);

    const now = toReceive.map((line) =>
      list.data?.lines?.find((l) => l.id === line.id)
    );

    if (now.some((l, i) => !isSameLine(l, toReceive[i])))
      throw new StockError(QUEUE_CHANGED);
    if (now.some((l, i) => l && !isSameUsual(l, checked[i].known)))
      return warn(CHANGED_WHILE_CHECKING);

    return {
      key: crypto.randomUUID(),
      body: {
        ids: toReceive.map((l) => l.id),
        warehouseId: target,
        expected: toReceive.map((l) => ({ id: l.id, copies: l.copies })),
        ...(shelves.length > 0 && { shelves }),
      },
      lines: toReceive,
      leftSkuIds,
    };
  };

  const openPutaway = (at: string, skuId?: string) => {
    hide();
    onPutaway(at, skuId);
  };

  const send = async (receipt: Receipt) => {
    const all = receipt.lines.length;
    const left = receipt.leftSkuIds.length;
    const tell = (state: QueueReceipt['state']) =>
      onReceipt?.({
        key: receipt.key,
        state,
        warehouseId: receipt.body.warehouseId,
        skuIds: receipt.lines.map((l) => l.skuId),
      });

    setUnsettled(receipt);
    tell('sent');

    try {
      const res = await receive.mutateAsync({
        ...receipt.body,
        idempotencyKey: receipt.key,
        summary: workSummary(
          receipt.lines.map((l) => ({
            name: `${l.productName} ${l.optionName}`,
            quantity: l.copies,
          }))
        ),
      });
      setUnsettled(null);
      tell('received');

      if (closed.current) return null;

      show({
        kind: 'ok',
        detail: `미입고 ${count(all)}줄 입고 · 선반 ${count(all - left)}줄, 적치에 남김 ${count(left)}줄`,
        ...(left > 0 && {
          action: {
            label: PUT_NOW,
            run: () =>
              openPutaway(receipt.body.warehouseId, receipt.leftSkuIds[0]),
          },
        }),
      });

      return { ...res, receipt };
    } catch (err) {
      // 작업을 기록하는 앱은 결과를 모르면 끝내지 않고 기다린다. 실패로 끝났으면 보내지 못했거나 거절된 것이다.
      if (runner || (err instanceof ApiError && err.outcome === 'rejected')) {
        setUnsettled(null);
        tell('rejected');
      }

      if (err instanceof WorkBlockedError) throw err;

      if (err instanceof ApiError && err.code === 'LABEL_QUEUE_CHANGED') {
        await refetch();
        throw new StockError(QUEUE_CHANGED);
      }

      throw new StockError(refusalText(err, [400]));
    }
  };

  const receiveLines = async (toReceive: LabelQueueLine[]) => {
    const receipt = await prepare(toReceive);

    return receipt && !closed.current ? send(receipt) : null;
  };

  const printItems = async (
    all: PrintItem[]
  ): Promise<'printed' | 'failed' | 'not-removed'> => {
    const items = all.filter((i) => !i.line.deleted);
    const total = items.reduce((t, i) => t + i.copies, 0);

    if (!items.length) {
      fail('인쇄할 줄이 없어요');

      return 'failed';
    }
    if (total > LABEL_MAX_TOTAL) {
      fail(overTotal(total));

      return 'failed';
    }

    const result = await run(async () => {
      const batch = await fetchSkuLabels(api, {
        size,
        items: inParts(items, (l) => ({ skuId: l.skuId })),
      });

      return closed.current ? { ...batch, data: '' } : batch;
    });

    if (result.kind !== 'sent') {
      if (result.kind === 'no-printer') fail(NO_LABEL_PRINTER_MESSAGE);
      if (result.kind === 'printer-error') fail(PRINTER_FAILURE_MESSAGE);
      if (result.kind === 'nothing') fail('찍을 라벨이 없어요');

      return 'failed';
    }

    const skipped = new Set(result.skipped.map((s) => s.ref));
    const done = items.filter((i) => !skipped.has(i.line.skuId));

    setPicked(new Set());

    try {
      if (done.length)
        await consume.mutateAsync(inParts(done, (l) => ({ id: l.id })));
    } catch (err) {
      const isRefused = err instanceof ApiError && err.outcome === 'rejected';
      fail(isRefused ? printedNotRemoved(done) : printedRemoveUnknown(done));
      void refetch();

      return 'not-removed';
    }

    const isPart =
      items.length === 1 &&
      total === LABEL_MAX_TOTAL &&
      items[0].line.copies > total;
    const list = readLabelQueue(qc, sort, target);
    const isFresh =
      list?.status === 'success' &&
      list.fetchStatus === 'idle' &&
      !list.isInvalidated;
    const left = isFresh
      ? list.data?.lines?.find((l) => l.id === items[0].line.id)?.copies
      : undefined;
    const leftText = isFresh
      ? left
        ? `. ${count(left)}장은 목록에 남겨 뒀어요`
        : ''
      : '. 나머지는 목록에 남겨 뒀어요';

    const rest = skipped.size
      ? `. 바코드를 못 그린 ${count(items.length - done.length)}줄은 남겨 뒀어요`
      : isPart
        ? leftText
        : '';

    say(`바코드 ${count(result.labels)}장을 인쇄했어요${rest}`);

    return 'printed';
  };

  const asItems = (list: LabelQueueLine[]) =>
    list.map((line) => ({
      line,
      copies: Math.min(line.copies, LABEL_MAX_TOTAL),
    }));

  const sameAsShown = async (shown: LabelQueueLine[]) => {
    const fresh = await refetch();

    if (fresh.isError || !fresh.data) throw new StockError(QUEUE_LOAD_FAILED);

    const now = fresh.data;
    const same =
      shown.length > 0 &&
      shown.every((line) => {
        const found = now.find((l) => l.id === line.id);

        return isSameLine(found, line);
      });

    if (!same) fail(QUEUE_CHANGED);

    return same;
  };

  const printShown = (shown: LabelQueueLine[]) =>
    guard(async () => {
      if (!(await sameAsShown(shown)) || closed.current) return;

      await printItems(asItems(shown));
    });

  const startPrint = () => {
    if (!printable.length || frozen || stale) return;
    if (sheets > LABEL_MAX_TOTAL && !inTurns) return fail(overTotal(sheets));
    if (unreceived.length) return setAsking(printable);

    void printShown(printable);
  };

  const printWithoutReceive = () => {
    const held = asking ?? [];

    setAsking(null);
    void printShown(held);
  };

  const receiveThenPrint = () => {
    const held = asking ?? [];

    setAsking(null);

    const toReceive = held.filter((l) => !l.received);
    const already = held.filter((l) => l.received);
    const want = new Map<string, number>();

    for (const line of held)
      want.set(line.skuId, (want.get(line.skuId) ?? 0) + line.copies);

    void guard(async () => {
      if (!toReceive.length) return;

      const res = await receiveLines(toReceive);

      if (!res) return;

      const fresh = await queue.refetch();

      if (closed.current) return;

      if (fresh.isError || !fresh.data) {
        setPicked(new Set());

        return fail(RECEIVED_PRINT_AGAIN);
      }

      const now = fresh.data;
      const returned = now.filter((l) => res.lineIds.includes(l.id));
      const receiving = new Set(toReceive.map((l) => l.skuId));
      const handled = new Set<string>();
      const items: PrintItem[] = [];
      let uncovered = false;

      const keep = (chosenLine: LabelQueueLine) => {
        const line = now.find((l) => l.id === chosenLine.id);

        if (line) items.push({ line, copies: chosenLine.copies });
        else uncovered = true;
      };

      for (const chosenLine of held) {
        const { skuId } = chosenLine;

        if (!receiving.has(skuId)) {
          keep(chosenLine);
          continue;
        }
        if (handled.has(skuId)) continue;

        handled.add(skuId);
        const line = returned.find((l) => l.skuId === skuId);

        if (line) {
          items.push({ line, copies: want.get(skuId) ?? 0 });
          continue;
        }

        uncovered = true;
        already.filter((l) => l.skuId === skuId).forEach(keep);
      }

      setPicked(new Set());

      if (!items.length) return fail(RECEIVED_PRINT_AGAIN);
      if (items.some((i) => !i.line.deleted && i.line.copies < i.copies))
        return fail(RECEIVED_COPIES_CHANGED);

      let printed: 'printed' | 'failed' | 'not-removed' = 'failed';

      try {
        printed = await printItems(items);
      } catch (err) {
        fail(err);
      }

      if (uncovered || printed === 'failed')
        setError((e) =>
          e && e !== RECEIVED_PRINT_AGAIN
            ? `${RECEIVED_PRINT_AGAIN}. ${e}`
            : RECEIVED_PRINT_AGAIN
        );
    });
  };

  const keepPicked = (res: Awaited<ReturnType<typeof send>>) => {
    if (!res) return;

    const { ids } = res.receipt.body;
    setPicked(
      (now) =>
        new Set(
          [...(now ?? lines.map((l) => l.id))]
            .filter((id) => !ids.includes(id))
            .concat(res.lineIds)
        )
    );
    setError('');
    setMsg('');
  };

  const receiveOnly = () =>
    guard(async () => {
      if (unreceived.length) keepPicked(await receiveLines(unreceived));
    });

  const recheck = (receipt: Receipt) => {
    if (runner) return void runner.recheck([receipt.key]).catch(fail);

    void guard(async () => keepPicked(await send(receipt)));
  };

  const close = () => {
    if (canClose) onClose();
  };

  return (
    <>
      <StockWindow
        title={
          queue.data
            ? `인쇄대기 목록 ${count(lines.length)}줄`
            : '인쇄대기 목록'
        }
        size="w3"
        action={
          <PutawayButton
            warehouseId={target || null}
            onOpen={() => openPutaway(target)}
          />
        }
        covered={asking !== null}
        onClose={close}
        error={error}
        footer={
          <button
            type="button"
            className="btn"
            disabled={!canClose}
            onClick={close}
          >
            닫기
          </button>
        }
      >
        <SaveToast toast={toast} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Select
            label="라벨 크기"
            value={size}
            options={SKU_LABEL_SIZES.map((s) => ({
              value: s.value,
              name: s.text,
            }))}
            onChange={changeSize}
          />
          <Select<LabelQueueSort>
            label="정렬"
            value={sort}
            options={SORTS}
            disabled={frozen}
            onChange={setSort}
          />
          <span style={{ flex: 1 }} />
          <button
            type="button"
            className="btn dark"
            disabled={!printable.length || frozen || stale}
            onClick={startPrint}
          >
            {`선택한 ${count(printable.length)}줄 인쇄 · ${count(sheets)}장${inTurns ? ` 중 ${count(LABEL_MAX_TOTAL)}장` : ''}`}
          </button>
        </div>
        <div className="wnotes">
          {inTurns
            ? `한 번에 ${count(LABEL_MAX_TOTAL)}장까지 인쇄해요. 인쇄한 장수만큼만 줄고 나머지는 목록에 남아요.`
            : '인쇄하면 인쇄한 줄은 목록에서 지워져요. 다시 뽑으려면 다시 넣어 주세요.'}
        </div>
        {offline && (
          <div className="errline" role="alert">
            {NETWORK_FAILURE_MESSAGE}
          </div>
        )}
        {unknown && (
          <div
            className="wtext"
            role="status"
            style={{ display: 'flex', alignItems: 'center', gap: 8 }}
          >
            {`${nameOf(unknown.body.warehouseId)}에 ${sentText(unknown.lines)}을 입고했는지 아직 확인하지 못했어요`}
            <button
              type="button"
              className="btn sm"
              onClick={() => recheck(unknown)}
            >
              다시 확인
            </button>
          </div>
        )}
        {outdated && !saving && queue.fetchStatus === 'idle' && (
          <div
            className="errline"
            role="alert"
            style={{ display: 'flex', alignItems: 'center', gap: 8 }}
          >
            {QUEUE_LOAD_FAILED}
            <button
              type="button"
              className="btn sm"
              disabled={queue.isFetching || saving}
              onClick={() => void queue.refetch()}
            >
              다시 불러오기
            </button>
          </div>
        )}
        {msg && (
          <div className="wtext" role="status">
            {msg}
          </div>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="btn sm"
            disabled={!chosen.length || frozen}
            onClick={() => void deleteLines({ ids: chosen.map((l) => l.id) })}
          >
            선택삭제
          </button>
          <button
            type="button"
            className="btn sm redline"
            disabled={!lines.length || frozen}
            onClick={() => void deleteLines({ all: true })}
          >
            전체삭제
          </button>
          <span style={{ flex: 1 }} />
          <input
            className="qty"
            aria-label="전체 매수"
            inputMode="numeric"
            value={allCopies}
            onChange={(e) => setAllCopies(digits(e.target.value))}
          />
          <button
            type="button"
            className="btn sm"
            disabled={!lines.length || frozen}
            onClick={applyAll}
          >
            장씩 전체적용
          </button>
        </div>
        <div className="wbox">
          <table ref={table} aria-busy={queue.isLoading}>
            <thead>
              <tr>
                <th scope="col">
                  <input
                    type="checkbox"
                    aria-label="모두 선택"
                    disabled={isSent}
                    checked={allPicked}
                    onChange={() =>
                      setPicked(
                        allPicked ? new Set() : new Set(lines.map((l) => l.id))
                      )
                    }
                  />
                </th>
                <th scope="col">바코드번호</th>
                <th scope="col">공급처</th>
                <th scope="col">상품명</th>
                <th scope="col">옵션</th>
                <th scope="col">입고여부</th>
                <th scope="col" className="n">
                  매수
                </th>
                <th scope="col" className="qshelf">
                  들어갈 선반
                </th>
                <th scope="col">삭제</th>
              </tr>
            </thead>
            <tbody>
              {queue.isLoading && <SkeletonTableRows cols={9} />}
              {lines.map((line) => (
                <tr
                  key={line.id}
                  data-line={line.id}
                  className={line.deleted ? 'muted' : undefined}
                >
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`${line.productName} ${line.optionName} 선택`}
                      disabled={isSent}
                      checked={isPicked(line.id)}
                      onChange={() => toggle(line.id)}
                    />
                  </td>
                  <td className="code">{line.barcode ?? line.skuCode}</td>
                  <td>{line.supplierName ?? '-'}</td>
                  <td>
                    {line.productName}
                    {line.deleted && (
                      <span className="muted"> 삭제된 옵션 · 인쇄 안 됨</span>
                    )}
                  </td>
                  <td>{line.optionName}</td>
                  <td>{line.received ? '입고됨' : '미입고'}</td>
                  <td className="n">
                    <input
                      className="qty"
                      inputMode="numeric"
                      aria-label={`${line.productName} ${line.optionName} 매수`}
                      disabled={frozen}
                      value={drafts[line.id] ?? String(line.copies)}
                      onChange={(e) =>
                        setDrafts({
                          ...drafts,
                          [line.id]: digits(e.target.value),
                        })
                      }
                      onBlur={() => saveCopies(line)}
                    />
                  </td>
                  <td className="qshelf">
                    {line.received || line.deleted || !target ? (
                      landedText(line)
                    ) : (
                      <ShelfField
                        key={target}
                        sku={line}
                        warehouseId={target}
                        label={`${line.productName} ${line.optionName} 선반`}
                        value={placedOn(line, placed[line.id]).shelf}
                        text={placedOn(line, placed[line.id]).text}
                        invalid={
                          wrongIds.has(line.id) &&
                          !isPlacedRight(line, placedOn(line, placed[line.id]))
                        }
                        disabled={isSent}
                        canCreate={canCreateShelf}
                        onText={(text) => place(line.id, { text, shelf: null })}
                        onPick={(shelf) =>
                          place(line.id, { text: shelf.code, shelf })
                        }
                        onDone={focusNextShelf}
                      />
                    )}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn sm"
                      aria-label={`${line.productName} ${line.optionName} 삭제`}
                      disabled={frozen}
                      onClick={() => void deleteLines({ ids: [line.id] })}
                    >
                      삭제
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="wblock">
          <div className="wsub">미입고 줄 입고하기</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Select
              label="입고 창고"
              value={target}
              options={(warehouses.data ?? []).map((w) => ({
                value: w.id,
                name: w.name,
              }))}
              placeholder="창고 선택"
              disabled={frozen}
              onChange={changeTarget}
            />
            <button
              type="button"
              className="btn"
              disabled={!unreceived.length || !target || frozen || stale}
              onClick={() => void receiveOnly()}
            >
              {`미입고 ${count(unreceived.length)}줄 입고하기`}
            </button>
          </div>
          <div className="lbl">
            매수만큼 입고해요. 선반이 적힌 줄은 선반으로, 비워 둔 줄은
            입고존으로 들어가요
          </div>
        </div>
      </StockWindow>
      {asking && (
        <StockWindow
          title={`미입고 ${count(asking.filter((l) => !l.received).length)}줄은 인쇄하면 목록에서 사라져요. 먼저 입고할까요?`}
          size="w2"
          confirm
          onClose={() => setAsking(null)}
          footer={
            <>
              <button
                type="button"
                className="btn"
                onClick={() => setAsking(null)}
              >
                취소
              </button>
              <button
                type="button"
                className="btn"
                disabled={stale}
                onClick={printWithoutReceive}
              >
                입고 없이 인쇄
              </button>
              <button
                type="button"
                className="btn dark"
                disabled={!target || stale}
                onClick={receiveThenPrint}
              >
                입고하고 인쇄
              </button>
            </>
          }
        >
          <div className="wbox">
            <table>
              <tbody>
                {asking
                  .filter((l) => !l.received)
                  .map((line) => (
                    <tr key={line.id}>
                      <td>{line.productName}</td>
                      <td>{line.optionName}</td>
                      <td className="n">{`${count(line.copies)}장`}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          <div className="wtext">{`입고는 매수만큼, ${nameOf(target)}로 해요.`}</div>
        </StockWindow>
      )}
    </>
  );
}
