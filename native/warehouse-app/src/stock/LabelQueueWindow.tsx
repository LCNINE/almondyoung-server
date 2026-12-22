import { useEffect, useRef, useState } from 'react';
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
import { workSummary } from '../core/operations/pendingWork';
import { ApiError } from '../core/data/httpClient';
import { StockError, stockErrorText, useRetryKeys } from './api';
import {
  patchQueueCopies,
  useConsumeQueue,
  useDeleteQueueLines,
  useLabelQueue,
  useReceiveQueue,
  type LabelQueueLine,
  type LabelQueueSort,
} from './labelQueue';
import { SkeletonTableRows } from './Skeleton';
import { StockWindow } from './StockWindow';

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
export const printedNotRemoved = (
  items: {
    productName: string;
    optionName: string;
    received: boolean;
    copies: number;
  }[]
) =>
  `바코드는 인쇄됐는데 목록에서 빼지 못했어요. 아래 줄의 매수를 인쇄한 장수만큼 줄여 주세요. ${items
    .map(
      (i) =>
        `${i.productName} · ${i.optionName} (${i.received ? '입고됨' : '미입고'}) ${count(i.copies)}장`
    )
    .join(', ')}`;
const overTotal = (sheets: number) =>
  `한 번에 ${count(LABEL_MAX_TOTAL)}장까지 인쇄할 수 있어요. 지금 ${count(sheets)}장이에요`;

interface PrintItem {
  line: LabelQueueLine;
  copies: number;
}

export function LabelQueueWindow({
  warehouseId,
  prefs = localStoragePrefs,
  print,
  onClose,
}: {
  warehouseId: string | null;
  prefs?: DevicePrefs;
  print?: PrintRaw;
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
  const queue = useLabelQueue(sort);
  const warehouses = useWarehouses();
  const remove = useDeleteQueueLines();
  const consume = useConsumeQueue();
  const receive = useReceiveQueue();
  const retry = useRetryKeys();
  const { run, busy } = usePrintLabels(prefs, print);

  const lines = queue.data ?? [];
  const isPicked = (id: string) => picked === null || picked.has(id);
  const chosen = lines.filter((l) => isPicked(l.id));
  const printable = chosen.filter((l) => !l.deleted);
  const unreceived = printable.filter((l) => !l.received);
  const sheets = printable.reduce((t, l) => t + l.copies, 0);
  const allPicked = lines.length > 0 && chosen.length === lines.length;
  const warehouseName =
    warehouses.data?.find((w) => w.id === target)?.name ??
    (target === warehouseId ? here : null) ??
    '고른 창고';
  const pending = working || busy;
  const locked = pending || saving || refreshing;
  const { refetch } = queue;

  unsaved.current = drafts;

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
  const outdated = queue.isError || queue.dataUpdatedAt < patchedAt;
  const stale = outdated || queue.isFetching;

  const say = (text: string) => {
    setMsg(text);
    setError('');
  };

  const fail = (err: unknown) => {
    setError(typeof err === 'string' ? err : stockErrorText(err));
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

  const receiveLines = async (toReceive: LabelQueueLine[]) => {
    if (!target) throw new StockError('입고할 창고를 골라 주세요');

    const body = {
      ids: toReceive.map((l) => l.id),
      warehouseId: target,
      expected: toReceive.map((l) => ({ id: l.id, copies: l.copies })),
    };

    try {
      const res = await receive.mutateAsync({
        ...body,
        idempotencyKey: retry.keyFor(body),
        summary: workSummary(
          toReceive.map((l) => ({
            name: `${l.productName} ${l.optionName}`,
            quantity: l.copies,
          }))
        ),
      });
      retry.done(body);

      return res;
    } catch (err) {
      if (err instanceof ApiError && err.outcome === 'rejected')
        retry.done(body);

      if (err instanceof ApiError && err.code === 'LABEL_QUEUE_CHANGED') {
        await refetch();
        throw new StockError(QUEUE_CHANGED);
      }

      throw err;
    }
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

    const result = await run(() =>
      fetchSkuLabels(api, {
        size,
        items: items.map((i) => ({ skuId: i.line.skuId, copies: i.copies })),
      })
    );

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
        await consume.mutateAsync(
          done.map((i) => ({ id: i.line.id, copies: i.copies }))
        );
    } catch {
      fail(
        printedNotRemoved(
          done.map((i) => ({
            productName: i.line.productName,
            optionName: i.line.optionName,
            received: i.line.received,
            copies: i.copies,
          }))
        )
      );

      return 'not-removed';
    }

    say(
      skipped.size
        ? `바코드 ${count(result.labels)}장을 인쇄했어요. 바코드를 못 그린 ${count(items.length - done.length)}줄은 남겨 뒀어요`
        : `바코드 ${count(result.labels)}장을 인쇄했어요`
    );

    return 'printed';
  };

  const asItems = (list: LabelQueueLine[]) =>
    list.map((line) => ({ line, copies: line.copies }));

  const sameAsShown = async (shown: LabelQueueLine[]) => {
    const fresh = await refetch();

    if (fresh.isError || !fresh.data) throw new StockError(QUEUE_LOAD_FAILED);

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

  const startPrint = () => {
    if (!printable.length || locked || stale) return;
    if (sheets > LABEL_MAX_TOTAL) return fail(overTotal(sheets));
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
      const fresh = await queue.refetch();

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
        already.filter((l) => l.skuId === skuId).forEach(keep);
      }

      setPicked(new Set());

      if (!items.length) return fail(RECEIVED_PRINT_AGAIN);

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

  const receiveOnly = () =>
    guard(async () => {
      if (!unreceived.length) return;

      const ids = unreceived.map((l) => l.id);
      const res = await receiveLines(unreceived);
      setPicked(
        (now) =>
          new Set(
            [...(now ?? lines.map((l) => l.id))]
              .filter((id) => !ids.includes(id))
              .concat(res.lineIds)
          )
      );
      say(`미입고 ${count(res.received)}줄을 입고했어요`);
    });

  const close = () => {
    if (!locked) onClose();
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
        onClose={close}
        error={error}
        footer={
          <button
            type="button"
            className="btn"
            disabled={locked}
            onClick={close}
          >
            닫기
          </button>
        }
      >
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
            disabled={saving}
            onChange={setSort}
          />
          <span style={{ flex: 1 }} />
          <button
            type="button"
            className="btn dark"
            disabled={!printable.length || locked || stale}
            onClick={startPrint}
          >
            {`선택한 ${count(printable.length)}줄 인쇄 · ${count(sheets)}장`}
          </button>
        </div>
        <div className="wnotes">
          인쇄하면 인쇄한 줄은 목록에서 지워져요. 다시 뽑으려면 다시 넣어
          주세요.
        </div>
        {outdated && !saving && !queue.isFetching && (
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
            disabled={!chosen.length || locked}
            onClick={() => void deleteLines({ ids: chosen.map((l) => l.id) })}
          >
            선택삭제
          </button>
          <button
            type="button"
            className="btn sm redline"
            disabled={!lines.length || locked}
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
            disabled={!lines.length || locked}
            onClick={applyAll}
          >
            장씩 전체적용
          </button>
        </div>
        <div className="wbox">
          <table aria-busy={queue.isLoading}>
            <thead>
              <tr>
                <th scope="col">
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
                <th scope="col" className="n">
                  매수
                </th>
                <th scope="col">삭제</th>
              </tr>
            </thead>
            <tbody>
              {queue.isLoading && <SkeletonTableRows cols={8} />}
              {lines.map((line) => (
                <tr
                  key={line.id}
                  className={line.deleted ? 'muted' : undefined}
                >
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`${line.productName} ${line.optionName} 선택`}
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
                      disabled={locked}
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
                  <td>
                    <button
                      type="button"
                      className="btn sm"
                      aria-label={`${line.productName} ${line.optionName} 삭제`}
                      disabled={locked}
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
              onChange={setTarget}
            />
            <button
              type="button"
              className="btn"
              disabled={!unreceived.length || !target || locked}
              onClick={() => void receiveOnly()}
            >
              {`미입고 ${count(unreceived.length)}줄 입고하기`}
            </button>
          </div>
        </div>
      </StockWindow>
      {asking && (
        <StockWindow
          title={`미입고 ${count(asking.filter((l) => !l.received).length)}줄은 인쇄하면 목록에서 사라져요. 먼저 입고할까요?`}
          size="w2"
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
          <div className="wtext">{`입고는 매수만큼, ${warehouseName}로 해요.`}</div>
        </StockWindow>
      )}
    </>
  );
}
