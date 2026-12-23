'use client';

import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  LABEL_MAX_COPIES,
  LABEL_MAX_TOTAL,
  labelSkipReasonText,
  type SkuLabelSize,
} from '@packages/domain-types/inventory-label';
import { toast } from 'sonner';
import { Can } from '@/components/auth/can';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  CS_TITLE,
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_INPUT,
  LIST_SMALL,
  LIST_SMALL_DANGER,
  LIST_TABLE,
} from '@/components/common/list-styles';
import type {
  LabelQueueLine,
  LabelQueueShelf,
  LabelQueueSort,
} from '@/lib/api/domains/inventory/label-queue.client';
import { usePermissionCheck } from '@/hooks/use-permission';
import {
  useCreateShelf,
  useSkuLabelImages,
  useWarehouses,
} from '@/lib/services/inventory';
import { userApi } from '@/lib/api/domains/users';
import { authQueryKeys } from '@/lib/services/auth/query-keys';
import { useMe } from '@/lib/services/users';
import { ShelfField } from '@/features/inventory/status/components/dialogs/shelf-field';
import {
  ASK_ADMIN,
  CHANGED_WHILE_CHECKING,
  isPlacedRight,
  isUsualUnread,
  noShelfText,
  placedOn,
  unknownShelfText,
  useFindShelf,
  USUAL_UNREAD,
  usualShelf,
  type Placed,
} from '@/features/inventory/status/hooks/use-shelves';
import { printLabelImages } from '@/features/inventory/labels/lib/print-labels';
import {
  copiesInParts,
  LABEL_QUEUE_KEY,
  queueChanged,
  fetchLabelQueue,
  readLabelQueue,
  rejectedForSure,
  useConsumeQueue,
  useDeleteQueueLines,
  useLabelQueue,
  useReceiveQueue,
  useSetQueueCopies,
} from '../hooks/use-label-queue';
import {
  pendingReceiveOf,
  pendingReceiveText,
  type Receipt,
} from '../lib/pending-receive';
import { downloadLabelQueueExcel } from '../lib/label-queue-excel';

const SORTS: { value: LabelQueueSort; text: string }[] = [
  { value: 'created', text: '넣은 순' },
  { value: 'name', text: '상품명순' },
  { value: 'supplier', text: '공급처순' },
];

const SIZES: { value: SkuLabelSize; text: string }[] = [
  { value: '30x10', text: '1×3' },
  { value: '50x30', text: '3×5' },
];

const SIZE_KEY = 'inventory.skuLabelSize';

const readSize = (): SkuLabelSize =>
  window.localStorage.getItem(SIZE_KEY) === '30x10' ? '30x10' : '50x30';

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
export const PRINT_NOTICE =
  '인쇄한 뒤 다 나왔다고 답하면 목록에서 빠져요. 다시 뽑으려면 다시 넣어 주세요.';
export const PRINT_KEPT = '목록에 그대로 뒀어요. 다시 인쇄할 수 있어요';
export const PRINT_KEPT_MERGED =
  '목록에 그대로 뒀어요. 같은 상품 줄이 합쳐져 매수가 바뀐 줄은 고르지 않았어요. 매수를 확인하고 다시 골라 주세요';

export const overTotal = (sheets: number) =>
  `한 번에 ${count(LABEL_MAX_TOTAL)}장까지 인쇄할 수 있어요. 지금 ${count(sheets)}장이에요`;

const printedList = (items: PrintItem[]) =>
  items
    .map(
      (i) =>
        `${i.line.productName} · ${i.line.optionName} (${i.line.received ? '입고됨' : '미입고'}) ${count(i.copies)}장`
    )
    .join(', ');

export const printedNotRemoved = (items: PrintItem[]) =>
  `바코드는 인쇄했는데 목록에서 빼지 못했어요. 아래 줄의 매수를 인쇄한 장수만큼 줄여 주세요. ${printedList(items)}`;

export const printedRemoveUnknown = (items: PrintItem[]) =>
  `바코드는 인쇄했는데 목록에서 뺐는지 확인하지 못했어요. 목록을 다시 불러와 먼저 확인하고, 아직 줄지 않은 줄만 인쇄한 장수만큼 줄여 주세요. ${printedList(items)}`;

const errorText = (err: unknown) =>
  typeof err === 'string'
    ? err
    : err instanceof Error && err.message
      ? err.message
      : '처리하지 못했어요';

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

const isSameLine = (now: LabelQueueLine | undefined, seen: LabelQueueLine) =>
  now !== undefined &&
  now.copies === seen.copies &&
  now.received === seen.received &&
  now.deleted === seen.deleted;

const isSameUsual = (now: LabelQueueLine, seen: LabelQueueLine) =>
  now.usualShelfId === seen.usualShelfId &&
  now.usualShelfCode === seen.usualShelfCode &&
  now.canRememberUsual === seen.canRememberUsual;

function landedText({ landed }: LabelQueueLine) {
  if (!landed) return '-';

  return landed.pending ? '입고존 · 적치 대기' : (landed.code ?? '-');
}

type PrintOutcome = 'printed' | 'kept' | 'failed' | 'not-removed';

export function LabelQueuePage({
  initialWarehouseId,
}: {
  initialWarehouseId?: string;
}) {
  const qc = useQueryClient();
  const [sort, setSort] = useState<LabelQueueSort>('created');
  const [size, setSize] = useState<SkuLabelSize>('50x30');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [allCopies, setAllCopies] = useState('1');
  const [target, setTarget] = useState(initialWarehouseId ?? '');
  const [asking, setAsking] = useState<LabelQueueLine[] | null>(null);
  const [printed, setPrinted] = useState<{
    sheets: number;
    answer: (all: boolean) => void;
  } | null>(null);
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
  const [wrongIds, setWrongIds] = useState<Set<string>>(new Set());
  const { data: me } = useMe();
  const pendingReceive = pendingReceiveOf(me?.id ?? '');
  const pending = pendingReceive.usePending();
  // 이 화면에서 보낸 입고와, 이어서 인쇄하려던 줄. 화면을 떠나면 잊어 저절로 인쇄하지 않는다.
  const asked = useRef<{ key: string; toPrint: LabelQueueLine[] | null }>(null);
  const shownMistake = useRef<{ id: string } | null>(null);
  const table = useRef<HTMLTableElement>(null);
  const alive = useRef(true);
  const { canRun } = usePermissionCheck();
  const findShelf = useFindShelf();
  const warehouses = useWarehouses();
  const targetWarehouse = warehouses.data?.find((w) => w.id === target);
  const listAt = targetWarehouse?.id ?? '';
  const queue = useLabelQueue(sort, listAt, !target || !warehouses.isPending);
  const labels = useSkuLabelImages();
  const setCopies = useSetQueueCopies();
  const remove = useDeleteQueueLines();
  const consume = useConsumeQueue();
  const receive = useReceiveQueue();

  useEffect(() => setSize(readSize()), []);

  useEffect(() => {
    alive.current = true;

    return () => {
      alive.current = false;
    };
  }, []);

  // 입고하는 동안 잠긴 칸에는 포커스가 가지 않아, 풀린 뒤에 옮긴다.
  useEffect(() => {
    if (working || shownMistake.current === mistake) return;

    shownMistake.current = mistake;

    if (mistake) {
      table.current
        ?.querySelector<HTMLInputElement>(
          `[data-line="${mistake.id}"] [aria-invalid="true"]`
        )
        ?.focus();
    }
  }, [mistake, working]);

  unsaved.current = drafts;

  const { refetch } = queue;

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

  useEffect(() => {
    if (!queue.data) return;

    const ids = new Set(queue.data.map((l) => l.id));

    setDrafts((now) =>
      Object.keys(now).every((id) => ids.has(id))
        ? now
        : Object.fromEntries(Object.entries(now).filter(([id]) => ids.has(id)))
    );
  }, [queue.data]);

  const lines = queue.data ?? [];
  const chosen = lines.filter((l) => picked.has(l.id));
  const printable = chosen.filter((l) => !l.deleted);
  const unreceived = printable.filter((l) => !l.received);
  const sheets = printable.reduce((t, l) => t + l.copies, 0);
  // 한 줄이 혼자 상한을 넘으면 나눠 인쇄할 수밖에 없다.
  const inTurns = printable.length === 1 && sheets > LABEL_MAX_TOTAL;
  const allPicked = lines.length > 0 && chosen.length === lines.length;
  const warehouseName = targetWarehouse?.name ?? '고른 창고';
  const held = working || pending !== null;
  const locked = held || saving || refreshing;
  const heldUnreceived = (asking ?? []).filter((l) => !l.received);
  const outdated = queue.isError || queue.dataUpdatedAt < patchedAt;
  const stale = outdated || queue.isFetching;

  const say = (text: string) => {
    setMsg(text);
    setError('');
  };

  const fail = (err: unknown) => {
    setError(errorText(err));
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
      setPatchedAt(Date.now());
      await qc.cancelQueries({ queryKey: LABEL_QUEUE_KEY });
      await qc.invalidateQueries({ queryKey: LABEL_QUEUE_KEY });
      running.current = false;
      setSaving(false);
    }
  };

  const toggle = (id: string) =>
    setPicked((now) => {
      const next = new Set(now);

      if (next.has(id)) next.delete(id);
      else next.add(id);

      return next;
    });

  const changeSize = (value: SkuLabelSize) => {
    window.localStorage.setItem(SIZE_KEY, value);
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
        await setCopies.mutateAsync({ id: line.id, copies: n });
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
          await setCopies.mutateAsync({ id: line.id, copies: n });
          done += 1;
        }
        say(`모든 줄을 ${count(n)}장으로 맞췄어요`);
      } catch (err) {
        fail(
          `${count(done)}줄은 ${count(n)}장으로 맞췄고, 나머지 ${count(todo.length - done)}줄은 못 바꿨어요. ${errorText(err)}`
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

  const markWrong = (wrong: { id: string }) => {
    setMistake(wrong);
    setWrongIds((now) => new Set(now).add(wrong.id));
  };

  const markRight = (id: string) =>
    setWrongIds((now) => new Set([...now].filter((wrong) => wrong !== id)));

  const place = (id: string, next: Placed) => {
    setPlaced((now) => ({ ...now, [id]: next }));

    if (next.shelf) markRight(id);
  };

  const focusNextShelf = () => {
    const fields = [
      ...(table.current?.querySelectorAll<HTMLInputElement>(
        '[data-shelf-input]'
      ) ?? []),
    ];
    const at = fields.findIndex((field) => field === document.activeElement);

    fields[at + 1]?.focus();
  };

  const changeTarget = (next: string) => {
    setTarget(next);
    setPlaced({});
    setMistake(null);
    setWrongIds(new Set());
  };

  const warn = (text: string, wrong?: { id: string }) => {
    setError('');
    setMsg('');

    if (wrong) markWrong(wrong);

    toast.error(text);

    return null;
  };

  /** 서버에서 읽지 못한 것은 사라지지 않게 화면에 남긴다. */
  const warnUnread = (err: unknown, wrong: { id: string }) => {
    markWrong(wrong);
    fail(err);

    return null;
  };

  /** 줄마다 넣을 선반을 정하고, 보내기 직전에 서버의 목록과 견준다. 한 줄이라도 막히면 아무것도 보내지 않는다. */
  const prepare = async (
    toReceive: LabelQueueLine[]
  ): Promise<Receipt | null> => {
    if (!targetWarehouse) throw new Error('입고할 창고를 골라 주세요');

    if (!me) {
      throw new Error(
        '내 계정을 확인하지 못했어요. 새로고침한 뒤 다시 눌러 주세요'
      );
    }

    const checked: { line: LabelQueueLine; sent: Placed }[] = [];

    for (const line of toReceive) {
      const { text, shelf } = placedOn(line, placed[line.id]);

      try {
        const found =
          shelf ?? (text.trim() ? await findShelf(target, text) : null);

        if (found) markRight(line.id);

        checked.push({ line, sent: { text, shelf: found } });
      } catch (err) {
        return warnUnread(err, { id: line.id });
      }
    }

    const now = await fetchLabelQueue(qc, sort, listAt).catch(() => {
      throw new Error(QUEUE_LOAD_FAILED);
    });
    const fresh = toReceive.map((line) => now.find((l) => l.id === line.id));

    if (fresh.some((l, i) => !isSameLine(l, toReceive[i]))) {
      throw new Error(QUEUE_CHANGED);
    }

    const unread = fresh.find((l) => l && isUsualUnread(l));

    if (unread) {
      return warnUnread(`${USUAL_UNREAD} ${ASK_ADMIN}`, { id: unread.id });
    }

    if (fresh.some((l, i) => l && !isSameUsual(l, toReceive[i]))) {
      return warn(CHANGED_WHILE_CHECKING);
    }

    const shelves: LabelQueueShelf[] = [];

    for (const { line, sent } of checked) {
      const { id } = line;

      if (sent.shelf) {
        shelves.push({
          id,
          locationId: sent.shelf.id,
          ...(line.canRememberUsual && { rememberAsUsual: true }),
        });
      } else if (sent.text.trim()) {
        return warn(unknownShelfText(sent.text, canRun(useCreateShelf)), {
          id,
        });
      } else if (usualShelf(line)) {
        return warn(noShelfText(line.optionName), { id });
      }
    }

    return {
      body: {
        ids: toReceive.map((l) => l.id),
        warehouseId: target,
        expected: toReceive.map((l) => ({ id: l.id, copies: l.copies })),
        ...(shelves.length > 0 && { shelves }),
        idempotencyKey: crypto.randomUUID(),
      },
      lines: toReceive,
      warehouseName: targetWarehouse.name,
    };
  };

  const send = async (receipt: Receipt) => {
    const all = receipt.lines.length;
    const shelved = receipt.body.shelves?.length ?? 0;
    const again = pendingReceive.get() !== null;

    try {
      const res = await pendingReceive.send(receipt, ({ body }) =>
        receive.mutateAsync(body)
      );

      toast.success(
        `${again ? `${receipt.warehouseName}에 ` : ''}미입고 ${count(all)}줄 입고 · 선반 ${count(shelved)}줄, 적치에 남김 ${count(all - shelved)}줄`
      );

      return res;
    } catch (err) {
      if (pendingReceive.get()) {
        if (again) {
          fail(
            `${receipt.warehouseName} 입고를 아직 확인하지 못했어요. 잠시 뒤 다시 확인을 눌러 주세요`
          );
        }

        return null;
      }

      const why = queueChanged(err) ? QUEUE_CHANGED : errorText(err);

      const refused = `${receipt.warehouseName}에 입고하지 못했어요. ${why}`;

      if (!alive.current) toast.error(refused);

      throw new Error(again ? refused : why);
    }
  };

  /** 보낸 입고가 확인되면 하려던 일을 한 번만 잇는다. */
  const settle = async (receipt: Receipt) => {
    const res = await send(receipt);

    if (!res || !alive.current) return;

    const mine =
      asked.current?.key === receipt.body.idempotencyKey ? asked.current : null;

    asked.current = null;

    if (mine?.toPrint) {
      await printReceived(mine.toPrint, receipt.lines, res.lineIds);

      return;
    }

    const { ids } = receipt.body;

    setPicked(
      (now) =>
        new Set(
          [...now]
            .filter((id) => !ids.includes(id))
            .concat(mine ? res.lineIds : [])
        )
    );
    setError('');
    setMsg('');
  };

  const receiveLines = async (
    toReceive: LabelQueueLine[],
    toPrint: LabelQueueLine[] | null
  ) => {
    setError('');
    setMsg('');

    const receipt = await prepare(toReceive);

    if (!receipt || !alive.current) return;

    asked.current = { key: receipt.body.idempotencyKey, toPrint };
    await settle(receipt);
  };

  const recheck = () => {
    const left = pendingReceive.get();

    if (!left || left.sending || !canRun(useReceiveQueue)) return;

    void guard(async () => {
      const now = await userApi.getMe().catch(() => {
        throw new Error(
          '내 계정을 확인하지 못해 보내지 않았어요. 잠시 뒤 다시 확인해 주세요'
        );
      });

      if (now.id !== me?.id) {
        qc.setQueryData(authQueryKeys.me(), now);
        void qc.invalidateQueries({ queryKey: authQueryKeys.myPermissions() });

        throw new Error(
          '로그인한 계정이 바뀌어 앞 사람의 입고를 다시 확인하지 않았어요'
        );
      }

      if (!alive.current) return;

      await settle(left.request);
    });
  };

  /** 한 줄이 상한을 넘어 일부만 인쇄했을 때 남은 장수. */
  const remainText = ([only, ...rest]: PrintItem[], total: number) => {
    const isPart =
      rest.length === 0 &&
      total === LABEL_MAX_TOTAL &&
      only.line.copies > total;

    if (!isPart) return '';

    const list = readLabelQueue(qc, sort, listAt);

    if (list?.status !== 'success' || list.isInvalidated) {
      return '. 나머지는 목록에 남겨 뒀어요';
    }

    const left = list.data?.find((l) => l.id === only.line.id)?.copies;

    return left ? `. ${count(left)}장은 목록에 남겨 뒀어요` : '';
  };

  /** 인쇄 창은 취소해도 인쇄한 것과 똑같이 닫혀, 바코드가 나왔는지 사람에게 묻는다. */
  const askPrinted = (sheets: number) =>
    new Promise<boolean>((resolve) =>
      setPrinted({
        sheets,
        answer: (all) => {
          setPrinted(null);
          resolve(all);
        },
      })
    );

  const printItems = async (all: PrintItem[]): Promise<PrintOutcome> => {
    const items = all.filter((i) => !i.line.deleted && i.copies > 0);
    const total = items.reduce((t, i) => t + i.copies, 0);

    if (!items.length) {
      fail('인쇄할 줄이 없어요');

      return 'failed';
    }

    if (total > LABEL_MAX_TOTAL) {
      fail(overTotal(total));

      return 'failed';
    }

    let skippedText = '';
    let skipped = new Set<string>();

    try {
      const batch = await labels.mutateAsync({
        size,
        items: inParts(items, (l) => ({ skuId: l.skuId })),
      });
      const context = size === '30x10' ? 'sku-30x10' : 'sku-50x30';

      if (!alive.current) return 'failed';

      skipped = new Set(batch.skipped.map((s) => s.ref));
      skippedText = batch.skipped
        .map((s) => labelSkipReasonText(s.reason, context))
        .join(', ');

      if (!batch.images.length || batch.labels === 0) {
        fail(
          skippedText
            ? `찍을 라벨이 없어요. ${skippedText}`
            : '찍을 라벨이 없어요'
        );

        return 'failed';
      }

      await printLabelImages(batch.images, {
        waitForAfterPrint: true,
        isCancelled: () => !alive.current,
      });

      if (!alive.current) return 'failed';

      if (!(await askPrinted(batch.labels))) {
        say(PRINT_KEPT);

        return 'kept';
      }

      const done = items.filter((i) => !skipped.has(i.line.skuId));

      setPicked(new Set());

      try {
        await consume.mutateAsync(inParts(done, (l) => ({ id: l.id })));
      } catch (err) {
        fail(
          rejectedForSure(err)
            ? printedNotRemoved(done)
            : printedRemoveUnknown(done)
        );

        return 'not-removed';
      }

      say(
        skipped.size
          ? `바코드 ${count(batch.labels)}장을 인쇄 창으로 보냈어요. 바코드를 못 그린 ${count(items.length - done.length)}줄은 남겨 뒀어요. ${skippedText}`
          : `바코드 ${count(batch.labels)}장을 인쇄 창으로 보냈어요${remainText(items, total)}`
      );

      return 'printed';
    } catch (err) {
      fail(err);

      return 'failed';
    }
  };

  const sameAsShown = async (shown: LabelQueueLine[]) => {
    const fresh = await refetch();

    if (fresh.isError || !fresh.data) throw new Error(QUEUE_LOAD_FAILED);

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
      if (!(await sameAsShown(shown)) || !alive.current) return;

      await printItems(asItems(shown));
    });

  const asItems = (list: LabelQueueLine[]) =>
    list.map((line) => ({
      line,
      copies: Math.min(line.copies, LABEL_MAX_TOTAL),
    }));

  const startPrint = () => {
    if (!printable.length || locked || stale) return;

    if (sheets > LABEL_MAX_TOTAL && !inTurns) return fail(overTotal(sheets));

    if (unreceived.length) return setAsking(printable);

    void printShown(printable);
  };

  const printWithoutReceive = () => {
    const held = asking ?? [];

    setAsking(null);

    if (stale) return;

    void printShown(held);
  };

  /** 합쳐진 줄에 다른 매수가 더 있어도 고른 매수만 인쇄한다. */
  const printReceived = async (
    held: LabelQueueLine[],
    toReceive: LabelQueueLine[],
    lineIds: string[]
  ) => {
    const want = new Map<string, number>();

    for (const line of held)
      want.set(line.skuId, (want.get(line.skuId) ?? 0) + line.copies);

    const fresh = await queue.refetch();

    if (!alive.current) return;

    setPicked(new Set());

    if (fresh.isError || !fresh.data) return fail(RECEIVED_PRINT_AGAIN);

    const now = fresh.data;
    const returned = now.filter((l) => lineIds.includes(l.id));
    const receiving = new Set(toReceive.map((l) => l.skuId));
    const handled = new Set<string>();
    const items: PrintItem[] = [];
    const unchanged = new Set<string>();

    for (const { id, skuId, copies } of held) {
      const merged = receiving.has(skuId);

      if (merged && handled.has(skuId)) continue;

      handled.add(skuId);

      const line = merged
        ? returned.find((l) => l.skuId === skuId)
        : now.find((l) => l.id === id);
      const wanted = merged ? (want.get(skuId) ?? 0) : copies;

      if (!line || line.deleted || line.copies < wanted) {
        return fail(RECEIVED_COPIES_CHANGED);
      }

      if (line.copies === wanted) unchanged.add(line.id);

      items.push({ line, copies: Math.min(wanted, LABEL_MAX_TOTAL) });
    }

    const outcome = await printItems(items);

    if (outcome === 'kept') {
      setPicked(unchanged);

      if (unchanged.size < items.length) say(PRINT_KEPT_MERGED);
    }

    if (outcome === 'failed')
      setError((e) =>
        e && e !== RECEIVED_PRINT_AGAIN
          ? `${RECEIVED_PRINT_AGAIN}. ${e}`
          : RECEIVED_PRINT_AGAIN
      );
  };

  const receiveThenPrint = () => {
    const held = asking ?? [];
    const toReceive = held.filter((l) => !l.received);

    setAsking(null);

    if (stale || !toReceive.length) return;

    void guard(() => receiveLines(toReceive, held));
  };

  const receiveOnly = () => {
    if (stale) return;

    if (!unreceived.length) return;

    return guard(() => receiveLines(unreceived, null));
  };

  const downloadExcel = () => {
    try {
      downloadLabelQueueExcel(lines);
    } catch (err) {
      fail(err);
    }
  };

  return (
    <div className="flex min-h-screen w-full flex-col gap-2 bg-white p-4 text-[13px] text-[#333]">
      <div className="flex items-center gap-2">
        <h1 className={CS_TITLE}>
          {queue.data
            ? `바코드 인쇄대기 목록 ${count(lines.length)}줄`
            : '바코드 인쇄대기 목록'}
        </h1>
        <span className="flex-1" />
        <label className="flex items-center gap-1">
          라벨 크기
          <select
            className={LIST_INPUT}
            value={size}
            onChange={(e) =>
              changeSize(e.target.value === '30x10' ? '30x10' : '50x30')
            }
          >
            {SIZES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.text}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1">
          정렬
          <select
            className={LIST_INPUT}
            value={sort}
            disabled={locked}
            onChange={(e) =>
              setSort(
                SORTS.find((s) => s.value === e.target.value)?.value ??
                  'created'
              )
            }
          >
            {SORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.text}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className={LIST_BUTTON}
          disabled={!lines.length}
          onClick={downloadExcel}
        >
          엑셀 다운로드
        </button>
        <Can run={[useSkuLabelImages, useConsumeQueue]}>
          <button
            type="button"
            className={LIST_BUTTON_PRIMARY}
            disabled={!printable.length || locked || stale}
            onClick={startPrint}
          >
            {`선택한 ${count(printable.length)}줄 인쇄 · ${count(sheets)}장${inTurns ? ` 중 ${count(LABEL_MAX_TOTAL)}장` : ''}`}
          </button>
        </Can>
      </div>
      <p className="text-[12px] text-[#666]">
        {inTurns
          ? `한 번에 ${count(LABEL_MAX_TOTAL)}장까지 인쇄해요. 다 나왔다고 답하면 그 장수만큼만 줄고 나머지는 목록에 남아요.`
          : PRINT_NOTICE}
      </p>
      {pending && !working && (
        <p
          role="status"
          className="flex items-center gap-2 text-[12px] font-bold text-[#333]"
        >
          {pendingReceiveText(pending)}
          {pending.unsure && canRun(useReceiveQueue) && (
            <button
              type="button"
              className={LIST_SMALL}
              disabled={pending.sending}
              onClick={recheck}
            >
              다시 확인
            </button>
          )}
        </p>
      )}
      {msg && (
        <p role="status" className="text-[12px] font-bold text-[#333]">
          {msg}
        </p>
      )}
      {error && (
        <p role="alert" className="text-[12px] font-bold text-[#c20000]">
          {error}
        </p>
      )}
      {queue.data && outdated && !saving && !queue.isFetching && (
        <p
          role="alert"
          className="flex items-center gap-2 text-[12px] text-[#c20000]"
        >
          {QUEUE_LOAD_FAILED}
          <button
            type="button"
            className={LIST_SMALL}
            onClick={() => void queue.refetch()}
          >
            다시 불러오기
          </button>
        </p>
      )}
      <div className="flex items-center gap-2">
        <Can run={useDeleteQueueLines}>
          <button
            type="button"
            className={LIST_SMALL}
            disabled={!chosen.length || locked}
            onClick={() => void deleteLines({ ids: chosen.map((l) => l.id) })}
          >
            선택삭제
          </button>
          <button
            type="button"
            className={LIST_SMALL_DANGER}
            disabled={!lines.length || locked}
            onClick={() => void deleteLines({ all: true })}
          >
            전체삭제
          </button>
        </Can>
        <span className="flex-1" />
        <Can run={useSetQueueCopies}>
          <input
            className={`${LIST_INPUT} w-16 text-right`}
            aria-label="전체 매수"
            inputMode="numeric"
            value={allCopies}
            onChange={(e) => setAllCopies(digits(e.target.value))}
          />
          <button
            type="button"
            className={LIST_SMALL}
            disabled={!lines.length || locked}
            onClick={applyAll}
          >
            장씩 전체적용
          </button>
        </Can>
      </div>
      <table ref={table} className={LIST_TABLE}>
        <thead>
          <tr>
            <th scope="col" className="w-8">
              <input
                type="checkbox"
                aria-label="모두 선택"
                disabled={held}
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
            <th scope="col">매수</th>
            <th scope="col" className="w-[170px]">
              들어갈 선반
            </th>
            <th scope="col">삭제</th>
          </tr>
        </thead>
        <tbody>
          {!queue.data && (
            <tr>
              <td colSpan={9} className="py-6 text-center text-[#666]">
                {queue.isError ? (
                  <span
                    role="alert"
                    className="inline-flex items-center gap-2 text-[#c20000]"
                  >
                    {QUEUE_LOAD_FAILED}
                    <button
                      type="button"
                      className={LIST_SMALL}
                      onClick={() => void queue.refetch()}
                    >
                      다시 불러오기
                    </button>
                  </span>
                ) : (
                  '불러오는 중이에요'
                )}
              </td>
            </tr>
          )}
          {queue.data && !lines.length && (
            <tr>
              <td colSpan={9} className="py-6 text-center text-[#666]">
                인쇄대기 줄이 없어요
              </td>
            </tr>
          )}
          {lines.map((line) => (
            <tr
              key={line.id}
              data-line={line.id}
              className={line.deleted ? 'text-[#999]' : undefined}
            >
              <td className="text-center">
                <input
                  type="checkbox"
                  aria-label={`${line.productName} ${line.optionName} 선택`}
                  disabled={held}
                  checked={picked.has(line.id)}
                  onChange={() => toggle(line.id)}
                />
              </td>
              <td className="font-mono">{line.barcode ?? line.skuCode}</td>
              <td>{line.supplierName ?? '-'}</td>
              <td>
                {line.productName}
                {line.deleted && (
                  <span className="text-[#999]"> 삭제된 옵션 · 인쇄 안 됨</span>
                )}
              </td>
              <td>{line.optionName}</td>
              <td className="text-center">
                {line.received ? '입고됨' : '미입고'}
              </td>
              <td className="text-center">
                <Can run={useSetQueueCopies} fallback={count(line.copies)}>
                  <input
                    className={`${LIST_INPUT} w-16 text-right`}
                    inputMode="numeric"
                    aria-label={`${line.productName} ${line.optionName} 매수`}
                    disabled={locked}
                    value={drafts[line.id] ?? String(line.copies)}
                    onChange={(e) =>
                      setDrafts({
                        ...drafts,
                        [line.id]: digits(e.target.value),
                      })
                    }
                    onBlur={() => saveCopies(line)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur();
                    }}
                  />
                </Can>
              </td>
              <td>
                {!line.received &&
                !line.deleted &&
                targetWarehouse &&
                canRun(useReceiveQueue) ? (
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
                    disabled={held}
                    onText={(text) => place(line.id, { text, shelf: null })}
                    onPick={(shelf) =>
                      place(line.id, { text: shelf.code, shelf })
                    }
                    onDone={focusNextShelf}
                  />
                ) : (
                  landedText(line)
                )}
              </td>
              <td className="text-center">
                <Can run={useDeleteQueueLines}>
                  <button
                    type="button"
                    className={LIST_SMALL_DANGER}
                    aria-label={`${line.productName} ${line.optionName} 삭제`}
                    disabled={locked}
                    onClick={() => void deleteLines({ ids: [line.id] })}
                  >
                    삭제
                  </button>
                </Can>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Can run={useReceiveQueue}>
        <div className="mt-2 flex flex-col gap-2">
          <h2 className={CS_TITLE}>미입고 줄 입고하기</h2>
          <div className="flex items-center gap-2">
            <select
              className={LIST_INPUT}
              aria-label="입고 창고"
              value={target}
              disabled={locked}
              onChange={(e) => changeTarget(e.target.value)}
            >
              <option value="">창고 선택</option>
              {(warehouses.data ?? []).map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className={LIST_BUTTON}
              disabled={
                !unreceived.length || !targetWarehouse || locked || stale
              }
              onClick={() => void receiveOnly()}
            >
              {`미입고 ${count(unreceived.length)}줄 입고하기`}
            </button>
          </div>
          <p className="text-[12px] text-[#666]">
            매수만큼 입고해요. 선반이 적힌 줄은 선반으로, 비워 둔 줄은
            입고존으로 들어가요
          </p>
        </div>
      </Can>
      <Dialog
        open={asking !== null}
        onOpenChange={(open) => {
          if (!open) setAsking(null);
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle className="text-[14px]">
              {`미입고 ${count(heldUnreceived.length)}줄은 인쇄 후 다 나왔다고 답하면 목록에서 빠져요. 먼저 입고할까요?`}
            </DialogTitle>
            <DialogDescription>{`입고는 매수만큼, ${warehouseName}로 해요.`}</DialogDescription>
          </DialogHeader>
          <table className={LIST_TABLE}>
            <tbody>
              {heldUnreceived.map((line) => (
                <tr key={line.id}>
                  <td>{line.productName}</td>
                  <td>{line.optionName}</td>
                  <td className="text-right">{`${count(line.copies)}장`}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <DialogFooter>
            <button
              type="button"
              className={LIST_BUTTON}
              onClick={() => setAsking(null)}
            >
              취소
            </button>
            <button
              type="button"
              className={LIST_BUTTON}
              disabled={stale || locked}
              onClick={printWithoutReceive}
            >
              입고 없이 인쇄
            </button>
            <Can run={useReceiveQueue}>
              <button
                type="button"
                className={LIST_BUTTON_PRIMARY}
                disabled={!targetWarehouse || stale || locked}
                onClick={receiveThenPrint}
              >
                입고하고 인쇄
              </button>
            </Can>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={printed !== null}
        onOpenChange={(open) => {
          if (!open) printed?.answer(false);
        }}
      >
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle className="text-[14px]">
              바코드가 다 나왔나요?
            </DialogTitle>
            <DialogDescription>
              {`${count(printed?.sheets ?? 0)}장을 인쇄 창으로 보냈어요. 인쇄 창에서 취소했거나 덜 나왔으면 그대로 두세요.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <button
              type="button"
              className={LIST_BUTTON}
              onClick={() => printed?.answer(false)}
            >
              아니요, 그대로 두기
            </button>
            <button
              type="button"
              className={LIST_BUTTON_PRIMARY}
              onClick={() => printed?.answer(true)}
            >
              네, 목록에서 빼기
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
