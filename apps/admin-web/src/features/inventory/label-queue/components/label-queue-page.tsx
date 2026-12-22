'use client';

import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  LABEL_MAX_COPIES,
  LABEL_MAX_TOTAL,
  labelSkipReasonText,
  type SkuLabelSize,
} from '@packages/domain-types/inventory-label';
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
  LabelQueueSort,
} from '@/lib/api/domains/inventory/label-queue.client';
import { useSkuLabelImages, useWarehouses } from '@/lib/services/inventory';
import { printLabelImages } from '@/features/inventory/labels/lib/print-labels';
import {
  LABEL_QUEUE_KEY,
  queueChanged,
  rejectedForSure,
  useConsumeQueue,
  useDeleteQueueLines,
  useLabelQueue,
  useReceiveQueue,
  useSetQueueCopies,
} from '../hooks/use-label-queue';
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
export const PRINT_NOTICE =
  '인쇄하면 인쇄한 줄은 목록에서 지워져요. 다시 뽑으려면 다시 넣어 주세요.';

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

type PrintOutcome = 'printed' | 'failed' | 'not-removed';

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
  const [refreshing, setRefreshing] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [patchedAt, setPatchedAt] = useState(0);
  const running = useRef(false);
  const unsaved = useRef(drafts);
  const queue = useLabelQueue(sort);
  const warehouses = useWarehouses();
  const labels = useSkuLabelImages();
  const setCopies = useSetQueueCopies();
  const remove = useDeleteQueueLines();
  const consume = useConsumeQueue();
  const receive = useReceiveQueue();

  useEffect(() => setSize(readSize()), []);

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
  const allPicked = lines.length > 0 && chosen.length === lines.length;
  const targetWarehouse = warehouses.data?.find((w) => w.id === target);
  const warehouseName = targetWarehouse?.name ?? '고른 창고';
  const locked = working || saving || refreshing;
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

  const receiveLines = async (toReceive: LabelQueueLine[]) => {
    if (!targetWarehouse) throw new Error('입고할 창고를 골라 주세요');

    try {
      return await receive.mutateAsync({
        ids: toReceive.map((l) => l.id),
        warehouseId: target,
        expected: toReceive.map((l) => ({ id: l.id, copies: l.copies })),
      });
    } catch (err) {
      throw queueChanged(err) ? new Error(QUEUE_CHANGED) : err;
    }
  };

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
        items: items.map((i) => ({ skuId: i.line.skuId, copies: i.copies })),
      });
      const context = size === '30x10' ? 'sku-30x10' : 'sku-50x30';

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

      await printLabelImages(batch.images, { waitForAfterPrint: true });

      const done = items.filter((i) => !skipped.has(i.line.skuId));

      setPicked(new Set());

      try {
        await consume.mutateAsync(
          done.map((i) => ({ id: i.line.id, copies: i.copies }))
        );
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
          : `바코드 ${count(batch.labels)}장을 인쇄 창으로 보냈어요`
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

        return (
          found !== undefined &&
          found.copies === line.copies &&
          found.received === line.received &&
          found.deleted === line.deleted
        );
      });

    if (!same) fail(QUEUE_CHANGED);

    return same;
  };

  const printShown = (shown: LabelQueueLine[]) =>
    guard(async () => {
      if (!(await sameAsShown(shown))) return;

      await printItems(asItems(shown));
    });

  const asItems = (list: LabelQueueLine[]) =>
    list.map((line) => ({ line, copies: line.copies }));

  const startPrint = () => {
    if (!printable.length || locked || stale) return;

    if (sheets > LABEL_MAX_TOTAL) return fail(overTotal(sheets));

    if (unreceived.length) return setAsking(printable);

    void printShown(printable);
  };

  const printWithoutReceive = () => {
    const held = asking ?? [];

    setAsking(null);

    if (stale) return;

    void printShown(held);
  };

  const receiveThenPrint = () => {
    const held = asking ?? [];

    setAsking(null);

    if (stale) return;

    const toReceive = held.filter((l) => !l.received);
    const want = new Map<string, number>();

    for (const line of held)
      want.set(line.skuId, (want.get(line.skuId) ?? 0) + line.copies);

    void guard(async () => {
      if (!toReceive.length) return;

      const res = await receiveLines(toReceive);
      const fresh = await queue.refetch();

      setPicked(new Set());

      if (fresh.isError || !fresh.data) return fail(RECEIVED_PRINT_AGAIN);

      const now = fresh.data;
      const returned = now.filter((l) => res.lineIds.includes(l.id));
      const receiving = new Set(toReceive.map((l) => l.skuId));
      const handled = new Set<string>();
      const items: PrintItem[] = [];
      let uncovered = false;

      const keep = (chosenLine: LabelQueueLine) => {
        const line = now.find((l) => l.id === chosenLine.id);

        if (line)
          items.push({
            line,
            copies: Math.min(chosenLine.copies, line.copies),
          });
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
          items.push({
            line,
            copies: Math.min(want.get(skuId) ?? 0, line.copies),
          });
          continue;
        }

        uncovered = true;
      }

      if (!items.length) return fail(RECEIVED_PRINT_AGAIN);

      const printed = await printItems(items);

      if (uncovered || printed === 'failed')
        setError((e) =>
          e && e !== RECEIVED_PRINT_AGAIN
            ? `${RECEIVED_PRINT_AGAIN}. ${e}`
            : RECEIVED_PRINT_AGAIN
        );
    });
  };

  const receiveOnly = () => {
    if (stale) return;

    return guard(async () => {
      if (!unreceived.length) return;

      const ids = unreceived.map((l) => l.id);
      const res = await receiveLines(unreceived);

      setPicked(
        (now) =>
          new Set(
            [...now].filter((id) => !ids.includes(id)).concat(res.lineIds)
          )
      );
      say(`미입고 ${count(res.received)}줄을 입고했어요`);
    });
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
            disabled={saving}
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
            {`선택한 ${count(printable.length)}줄 인쇄 · ${count(sheets)}장`}
          </button>
        </Can>
      </div>
      <p className="text-[12px] text-[#666]">{PRINT_NOTICE}</p>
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
      <table className={LIST_TABLE}>
        <thead>
          <tr>
            <th scope="col" className="w-8">
              <input
                type="checkbox"
                aria-label="모두 선택"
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
            <th scope="col">삭제</th>
          </tr>
        </thead>
        <tbody>
          {!queue.data && (
            <tr>
              <td colSpan={8} className="py-6 text-center text-[#666]">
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
              <td colSpan={8} className="py-6 text-center text-[#666]">
                인쇄대기 줄이 없어요
              </td>
            </tr>
          )}
          {lines.map((line) => (
            <tr
              key={line.id}
              className={line.deleted ? 'text-[#999]' : undefined}
            >
              <td className="text-center">
                <input
                  type="checkbox"
                  aria-label={`${line.productName} ${line.optionName} 선택`}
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
              onChange={(e) => setTarget(e.target.value)}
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
              {`미입고 ${count(heldUnreceived.length)}줄은 인쇄하면 목록에서 사라져요. 먼저 입고할까요?`}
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
    </div>
  );
}
