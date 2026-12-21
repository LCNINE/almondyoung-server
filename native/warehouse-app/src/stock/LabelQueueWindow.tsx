import { useState } from 'react';
import { LABEL_MAX_COPIES } from '@packages/domain-types/inventory-label';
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
import { StockError, stockErrorText, useRetryKeys } from './api';
import {
  useConsumeQueue,
  useDeleteQueueLines,
  useLabelQueue,
  useReceiveQueue,
  useSetQueueCopies,
  type LabelQueueLine,
  type LabelQueueSort,
} from './labelQueue';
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
  const { warehouseName: here } = useWarehouse();
  const [sort, setSort] = useState<LabelQueueSort>('created');
  const [size, setSize] = useState<SkuLabelSize>(() => readSkuLabelSize(prefs));
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [allCopies, setAllCopies] = useState('1');
  const [target, setTarget] = useState(warehouseId ?? '');
  const [asking, setAsking] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const queue = useLabelQueue(sort);
  const warehouses = useWarehouses();
  const setCopies = useSetQueueCopies();
  const remove = useDeleteQueueLines();
  const consume = useConsumeQueue();
  const receive = useReceiveQueue();
  const retry = useRetryKeys();
  const { run, busy } = usePrintLabels(prefs, print);

  const lines = queue.data ?? [];
  const chosen = lines.filter((l) => picked.has(l.id));
  const unreceived = chosen.filter((l) => !l.received);
  const sheets = chosen.reduce((t, l) => t + l.copies, 0);
  const allPicked = lines.length > 0 && chosen.length === lines.length;
  const warehouseName =
    warehouses.data?.find((w) => w.id === target)?.name ??
    (target === warehouseId ? here : null) ??
    '고른 창고';

  const say = (text: string) => {
    setMsg(text);
    setError('');
  };

  const fail = (err: unknown) => {
    setError(typeof err === 'string' ? err : stockErrorText(err));
    setMsg('');
  };

  const guard = async (go: () => Promise<void>) => {
    if (working) return;

    setWorking(true);
    try {
      await go();
    } catch (err) {
      fail(err);
    } finally {
      setWorking(false);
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
    prefs.set(SKU_LABEL_SIZE_KEY, value);
    setSize(value);
  };

  const saveCopies = (line: LabelQueueLine) => {
    const draft = drafts[line.id];

    if (draft === undefined) return;

    const n = Number(draft);
    setDrafts(({ [line.id]: _, ...rest }) => rest);

    if (n === line.copies) return;
    if (!validCopies(n)) return fail(COPIES_TEXT);

    void guard(async () => {
      await setCopies.mutateAsync({ id: line.id, copies: n });
    });
  };

  const applyAll = () =>
    guard(async () => {
      const n = Number(allCopies);

      if (!validCopies(n)) return fail(COPIES_TEXT);

      for (const line of lines.filter((l) => l.copies !== n))
        await setCopies.mutateAsync({ id: line.id, copies: n });
      say(`모든 줄을 ${count(n)}장으로 맞췄어요`);
    });

  const deleteLines = (body: { ids: string[] } | { all: true }) =>
    guard(async () => {
      const res = await remove.mutateAsync(body);
      setPicked(new Set());
      say(`${count(res.deleted)}줄을 지웠어요`);
    });

  const receiveLines = async (ids: string[]) => {
    if (!target) throw new StockError('입고할 창고를 골라 주세요');

    const body = { ids, warehouseId: target };
    const res = await receive.mutateAsync({
      ...body,
      idempotencyKey: retry.keyFor(body),
    });
    retry.done(body);

    return res;
  };

  const printLines = async (toPrint: LabelQueueLine[]) => {
    if (!toPrint.length) return fail('인쇄할 줄이 없어요');

    const result = await run(() =>
      fetchSkuLabels(api, {
        size,
        items: toPrint.map((l) => ({ skuId: l.skuId, copies: l.copies })),
      })
    );

    if (result.kind === 'no-printer') return fail(NO_LABEL_PRINTER_MESSAGE);
    if (result.kind === 'printer-error') return fail(PRINTER_FAILURE_MESSAGE);
    if (result.kind === 'nothing') return fail('찍을 라벨이 없어요');
    if (result.kind === 'ignored') return;

    const skipped = new Set(result.skipped.map((s) => s.ref));
    const done = toPrint.filter((l) => !skipped.has(l.skuId));

    if (done.length)
      await consume.mutateAsync(
        done.map((l) => ({ id: l.id, copies: l.copies }))
      );
    setPicked(new Set());
    say(
      skipped.size
        ? `바코드 ${count(result.labels)}장을 인쇄했어요. 바코드를 못 그린 ${count(toPrint.length - done.length)}줄은 남겨 뒀어요`
        : `바코드 ${count(result.labels)}장을 인쇄했어요`
    );
  };

  const startPrint = () => {
    if (!chosen.length) return;
    if (unreceived.length) return setAsking(true);

    void guard(() => printLines(chosen));
  };

  const printWithoutReceive = () => {
    setAsking(false);
    void guard(() => printLines(chosen));
  };

  const receiveThenPrint = () => {
    setAsking(false);
    void guard(async () => {
      const waiting = new Set(unreceived.map((l) => l.id));
      const res = await receiveLines([...waiting]);
      const ids = new Set([
        ...chosen.filter((l) => !waiting.has(l.id)).map((l) => l.id),
        ...res.lineIds,
      ]);
      const fresh = await queue.refetch();

      await printLines((fresh.data ?? []).filter((l) => ids.has(l.id)));
    });
  };

  const receiveOnly = () =>
    guard(async () => {
      const ids = unreceived.map((l) => l.id);
      const res = await receiveLines(ids);
      setPicked(
        (now) =>
          new Set(
            [...now].filter((id) => !ids.includes(id)).concat(res.lineIds)
          )
      );
      say(`미입고 ${count(res.received)}줄을 입고했어요`);
    });

  const pending = working || busy;

  return (
    <>
      <StockWindow
        title={`인쇄대기 목록 ${count(lines.length)}줄`}
        size="w3"
        onClose={onClose}
        error={error}
        footer={
          <button type="button" className="btn" onClick={onClose}>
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
            onChange={setSort}
          />
          <span style={{ flex: 1 }} />
          <button
            type="button"
            className="btn dark"
            disabled={!chosen.length || pending}
            onClick={startPrint}
          >
            {`선택한 ${count(chosen.length)}줄 인쇄 · ${count(sheets)}장`}
          </button>
        </div>
        <div className="wnotes">
          인쇄하면 인쇄한 줄은 목록에서 지워져요. 다시 뽑으려면 다시 넣어
          주세요.
        </div>
        {msg && (
          <div className="wtext" role="status">
            {msg}
          </div>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="btn sm"
            disabled={!chosen.length || pending}
            onClick={() => void deleteLines({ ids: chosen.map((l) => l.id) })}
          >
            선택삭제
          </button>
          <button
            type="button"
            className="btn sm redline"
            disabled={!lines.length || pending}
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
            disabled={!lines.length || pending}
            onClick={() => void applyAll()}
          >
            장씩 전체적용
          </button>
        </div>
        <div className="wbox">
          <table>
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
              {lines.map((line) => (
                <tr key={line.id}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`${line.productName} ${line.optionName} 선택`}
                      checked={picked.has(line.id)}
                      onChange={() => toggle(line.id)}
                    />
                  </td>
                  <td className="code">{line.barcode ?? line.skuCode}</td>
                  <td>{line.supplierName ?? '-'}</td>
                  <td>
                    {line.productName}
                    {line.deleted && (
                      <span className="muted"> 삭제된 옵션</span>
                    )}
                  </td>
                  <td>{line.optionName}</td>
                  <td>{line.received ? '입고됨' : '미입고'}</td>
                  <td className="n">
                    <input
                      className="qty"
                      inputMode="numeric"
                      aria-label={`${line.productName} ${line.optionName} 매수`}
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
                      disabled={pending}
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
              disabled={!unreceived.length || !target || pending}
              onClick={() => void receiveOnly()}
            >
              {`미입고 ${count(unreceived.length)}줄 입고하기`}
            </button>
          </div>
        </div>
      </StockWindow>
      {asking && (
        <StockWindow
          title={`미입고 ${count(unreceived.length)}줄은 인쇄하면 목록에서 사라져요. 먼저 입고할까요?`}
          size="w2"
          onClose={() => setAsking(false)}
          footer={
            <>
              <button
                type="button"
                className="btn"
                onClick={() => setAsking(false)}
              >
                취소
              </button>
              <button
                type="button"
                className="btn"
                onClick={printWithoutReceive}
              >
                입고 없이 인쇄
              </button>
              <button
                type="button"
                className="btn dark"
                disabled={!target}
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
                {unreceived.map((line) => (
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
