'use client';

import { useRef, useState, type KeyboardEvent } from 'react';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_FORM_TABLE,
  LIST_INPUT,
  LIST_SMALL,
  LIST_TABLE,
} from '@/components/common/list-styles';
import {
  ListDialog,
  Notice,
  NoticeLine,
} from '@/features/order/history/components/list/list-dialog';
import { usePermissionCheck } from '@/hooks/use-permission';
import { skusClient } from '@/lib/api/domains/inventory/skus.client';
import { stocksClient } from '@/lib/api/domains/inventory/stocks.client';
import { parseServerError } from '@/lib/api/server-error';
import { useAdjustStock, useSimpleInbound } from '@/lib/services/inventory';
import type {
  AdjustStockDto,
  StockSummaryGroupDto,
  WarehouseDto,
} from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import { useStockSave } from '../../hooks/use-stock-save';
import {
  readPendingIo,
  removePendingIo,
  savePendingIo,
  type IoLine,
  type PendingIo,
} from '../../utils/pending-io';
import { dayText, numberText } from '../../utils/stock-row';
import {
  isQuantityText,
  maybeApplied,
  MEMO_MAX,
  onHandRows,
  pickAdjustLocation,
  QUANTITY_CELL,
  quantityProblem,
  ResultUnknownError,
  scanIncrement,
  StockError,
  sumQuantity,
  useRetryKeys,
} from '../../utils/stock-write';

const lineText = (lines: IoLine[]) =>
  lines.map((line) => `${line.name} ${numberText(line.quantity)}개`).join(', ');

export function IoDialog({
  group,
  mode,
  warehouse,
  showCost,
  onClose,
  onDone,
}: {
  group: StockSummaryGroupDto;
  mode: 'in' | 'out';
  warehouse: Pick<WarehouseDto, 'id' | 'name'>;
  showCost: boolean;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const io = mode === 'in' ? '입고' : '출고';
  const { canRun } = usePermissionCheck();
  const inbound = useSimpleInbound({ networkMode: 'always' });
  const adjust = useAdjustStock({ networkMode: 'always' });
  const { busy, error, setError, run, complete, assertOpen, isRunning } =
    useStockSave(`${warehouse.name} 상품 ${io}`);
  const retry = useRetryKeys();
  const saved = useRef<IoLine[]>([]);
  const [restored] = useState(() =>
    readPendingIo(
      warehouse.id,
      mode,
      group.skus.map((sku) => sku.skuId)
    )
  );
  const [pending, setPending] = useState(restored);
  const [tab, setTab] = useState<'each' | 'code'>('each');
  const [skus, setSkus] = useState(group.skus);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [memo, setMemo] = useState('');
  const [codeQuantity, setCodeQuantity] = useState('1');
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');

  const allowed = canRun(mode === 'in' ? useSimpleInbound : useAdjustStock);

  const pendingLines = pending.flatMap((item) => item.lines);
  const waiting = pending.length > 0;
  const shownMemo = waiting
    ? [...new Set(pending.map((item) => item.memo))].filter(Boolean).join(', ')
    : memo;
  const note = shownMemo.trim();

  const forget = (item: PendingIo) => {
    removePendingIo(item.key);
    setPending((prev) => prev.filter(({ key }) => key !== item.key));
  };

  const clearQuantities = (lines: IoLine[]) =>
    setQuantities((prev) => ({
      ...prev,
      ...Object.fromEntries(lines.map(({ skuId }) => [skuId, ''])),
    }));

  const applied = (lines: IoLine[]) =>
    setSkus((prev) =>
      prev.map((sku) => {
        const quantity =
          lines.find(({ skuId }) => skuId === sku.skuId)?.quantity ?? 0;

        return {
          ...sku,
          onHandQuantity:
            sku.onHandQuantity + (mode === 'in' ? quantity : -quantity),
        };
      })
    );

  const send = async (item: PendingIo, again: boolean) => {
    assertOpen();
    savePendingIo(item);
    retry.remember(item.body, item.key);

    try {
      if (item.mode === 'in') {
        await inbound.mutateAsync({ ...item.body, idempotencyKey: item.key });
      } else {
        await adjust.mutateAsync({ ...item.body, idempotencyKey: item.key });
      }
    } catch (err) {
      if (!maybeApplied(err, again)) {
        forget(item);

        throw err;
      }

      setPending((prev) => [
        ...prev.filter(({ key }) => key !== item.key),
        item,
      ]);

      const { status } = parseServerError(err);

      throw status !== null && status < 500 && status !== 408
        ? err
        : new ResultUnknownError();
    }

    retry.done(item.body);
    forget(item);

    if (!restored.includes(item)) applied(item.lines);
  };

  const receive = async (lines: IoLine[]) => {
    const body = {
      warehouseId: warehouse.id,
      items: lines.map(({ skuId, quantity }) => ({
        skuId,
        quantity,
        ...(note && { memo: note }),
      })),
    };

    await send(
      {
        mode: 'in',
        key: retry.keyFor(body),
        warehouseId: warehouse.id,
        memo: note,
        lines,
        body,
      },
      false
    );
  };

  const shipBody = async (line: IoLine): Promise<AdjustStockDto> => {
    const { details } = await stocksClient.getSkuWarehouseStock(
      line.skuId,
      warehouse.id
    );
    const onHand = sumQuantity(onHandRows(details));

    if (line.quantity > onHand) {
      throw new StockError(
        `${line.name} 재고가 ${numberText(onHand)}개뿐이에요`
      );
    }

    const at = pickAdjustLocation(details, undefined);

    if ('error' in at) throw new StockError(`${line.name}: ${at.error}`);

    return {
      skuId: line.skuId,
      warehouseId: warehouse.id,
      locationId: at.locationId,
      delta: -line.quantity,
      expectedQuantity: onHand,
      reason: note ? `출고 · ${note}` : '출고',
    };
  };

  const ship = async (line: IoLine) => {
    const body = await shipBody(line);

    await send(
      {
        mode: 'out',
        key: retry.keyFor(body),
        warehouseId: warehouse.id,
        memo: note,
        lines: [line],
        body,
      },
      false
    );
  };

  const saveAll = (lines: IoLine[], finish: (saved: IoLine[]) => void) => {
    void run(async (progress) => {
      const batches = mode === 'in' && lines.length > 0 ? [lines] : [];
      const steps = [
        ...pending.map((item) => ({
          lines: item.lines,
          go: () => send(item, true),
        })),
        ...batches.map((batch) => ({
          lines: batch,
          go: () => receive(batch),
        })),
        ...(mode === 'out' ? lines : []).map((line) => ({
          lines: [line],
          go: () => ship(line),
        })),
      ];
      const done: IoLine[] = [];

      progress.current = lineText([...pendingLines, ...lines]);

      if (mode === 'out' && lines.length > 1) {
        for (const line of lines) await shipBody(line);
      }

      for (const [index, step] of steps.entries()) {
        progress.current = lineText(
          steps.slice(index).flatMap((item) => item.lines)
        );
        await step.go();
        done.push(...step.lines);
        saved.current.push(...step.lines);
        progress.done.push(lineText(step.lines));

        if (tab === 'each') clearQuantities(step.lines);
      }

      complete(() => finish(done));
    });
  };

  const saveEach = () => {
    const fresh = skus.filter(
      ({ skuId }) => !pendingLines.some((line) => line.skuId === skuId)
    );
    const problem = quantityProblem(
      fresh.map(({ skuId }) => quantities[skuId] ?? '')
    );

    if (problem) {
      setError(problem);

      return;
    }

    const lines = fresh
      .map((sku) => ({
        skuId: sku.skuId,
        name: sku.skuName,
        quantity: Number(quantities[sku.skuId] || 0),
      }))
      .filter((line) => line.quantity > 0);

    if (lines.length === 0 && !waiting) {
      setError(`${io}수량을 넣어 주세요`);

      return;
    }

    saveAll(lines, () => onDone(`${lineText(saved.current)} ${io}했어요`));
  };

  const showSaved = (lines: IoLine[]) =>
    setMessage(`${lineText(lines)} ${io}했어요`);

  const scan = () => {
    if (waiting) {
      setMessage('');
      saveAll([], showSaved);

      return;
    }

    const scanned = code.trim();
    const problem = quantityProblem([codeQuantity]);

    setCode('');

    if (scanned && isRunning()) {
      setError(`앞 바코드를 처리하는 중이에요. ${scanned} 를 다시 찍어 주세요`);

      return;
    }

    if (problem) {
      setError(problem);

      return;
    }

    if (!scanned || isRunning()) return;

    setMessage('');

    if (!(Number(codeQuantity) > 0)) {
      setError('수량을 넣어 주세요');

      return;
    }

    void run(async (progress) => {
      progress.current = `바코드 ${scanned}`;

      const {
        items: [hit],
      } = await skusClient.getSkus({ barcode: scanned });

      if (!hit) throw new StockError(`등록되지 않은 바코드예요 ${scanned}`);

      const line: IoLine = {
        skuId: hit.id,
        name: hit.name,
        quantity: Number(codeQuantity) * scanIncrement(hit.barcodes, scanned),
      };
      const left = readPendingIo(warehouse.id, mode, [hit.id]);

      progress.current = lineText([line]);

      if (left.length > 0) {
        setPending(left);

        throw new ResultUnknownError();
      }

      if (mode === 'in') {
        await receive([line]);
      } else {
        await ship(line);
      }

      progress.done.push(lineText([line]));
      complete(() => showSaved([line]));
    });
  };

  const discard = () => {
    for (const item of pending) {
      retry.done(item.body);
      forget(item);
    }

    clearQuantities(pendingLines);
    setMemo('');
    setError('');
  };

  const submit = () => {
    if (!allowed) return;

    if (tab === 'each') {
      saveEach();
    } else {
      scan();
    }
  };

  const enter = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;

    event.preventDefault();
    submit();
  };

  const tabButton = (value: typeof tab, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === value}
      className={tab === value ? LIST_BUTTON_PRIMARY : LIST_BUTTON}
      disabled={busy || (waiting && tab !== value)}
      onClick={() => {
        setTab(value);
        setError('');
        setMessage('');
      }}
    >
      {label}
    </button>
  );

  return (
    <ListDialog
      title={`상품 ${io}`}
      onClose={onClose}
      locked={busy}
      className="sm:max-w-[860px]"
      footer={
        <>
          <button
            type="button"
            className={LIST_BUTTON_PRIMARY}
            disabled={
              busy || !allowed || (tab === 'code' && !waiting && !code.trim())
            }
            onClick={submit}
          >
            {io}하기
          </button>
          <button
            type="button"
            className={LIST_BUTTON}
            disabled={busy}
            onClick={onClose}
          >
            닫기
          </button>
        </>
      }
    >
      <div role="tablist" className="mb-3 flex gap-1">
        {tabButton('each', `개별${io}`)}
        {tabButton('code', `바코드${io}`)}
      </div>

      {waiting && !busy && (
        <div role="alert">
          <Notice tone="danger">
            <NoticeLine>
              지난 {io}({lineText(pendingLines)})의 결과를 확인하지 못했어요
            </NoticeLine>
            <NoticeLine>
              {io}하기를 다시 누르면 같은 요청이라 두 번 반영되지 않아요
            </NoticeLine>
            <NoticeLine>
              재고를 직접 확인했으면 기록을 지우고 새로 넣어 주세요
            </NoticeLine>
            <li className="pt-2">
              <button type="button" className={LIST_SMALL} onClick={discard}>
                기록 지우고 새로 입력
              </button>
            </li>
          </Notice>
        </div>
      )}

      <table className={LIST_FORM_TABLE}>
        <tbody>
          <tr>
            <th scope="row">{io}일자</th>
            <td>
              {dayText(new Date().toISOString())} · {warehouse.name}
            </td>
          </tr>
          <tr>
            <th scope="row">작업메모</th>
            <td>
              <input
                className={cn(LIST_INPUT, 'w-full')}
                aria-label="작업메모"
                placeholder="(선택)"
                maxLength={MEMO_MAX}
                value={shownMemo}
                disabled={busy || waiting}
                onChange={(event) => setMemo(event.target.value)}
              />
            </td>
          </tr>
          {tab === 'code' && (
            <>
              <tr>
                <th scope="row">{io}수량</th>
                <td>
                  <input
                    className={cn(LIST_INPUT, QUANTITY_CELL, 'mr-2')}
                    inputMode="numeric"
                    aria-label="수량"
                    aria-invalid={!isQuantityText(codeQuantity)}
                    value={codeQuantity}
                    disabled={busy || waiting}
                    onChange={(event) => setCodeQuantity(event.target.value)}
                    onKeyDown={enter}
                  />
                  찍을 때마다 이 수량만큼 {io}돼요
                </td>
              </tr>
              <tr>
                <th scope="row">바코드 번호</th>
                <td>
                  <input
                    autoFocus
                    className={cn(LIST_INPUT, 'w-full')}
                    aria-label="바코드 번호"
                    placeholder="상품 바코드를 찍어 주세요"
                    value={code}
                    disabled={waiting}
                    onChange={(event) => setCode(event.target.value)}
                    onKeyDown={enter}
                  />
                </td>
              </tr>
            </>
          )}
        </tbody>
      </table>

      {tab === 'each' && (
        <>
          <p className="mt-3.5 mb-2">
            상품명 <b>{group.groupName}</b> · 공급처명{' '}
            {group.supplierName ?? '-'}
          </p>
          <table className={LIST_TABLE}>
            <thead>
              <tr>
                <th scope="col">바코드번호</th>
                <th scope="col">위치</th>
                <th scope="col">옵션이름</th>
                {showCost && <th scope="col">원가</th>}
                <th scope="col">현재재고</th>
                <th scope="col">{io}수량</th>
              </tr>
            </thead>
            <tbody>
              {skus.map((sku) => {
                const left = pendingLines.find(
                  (line) => line.skuId === sku.skuId
                );
                const text = left
                  ? String(left.quantity)
                  : (quantities[sku.skuId] ?? '');

                return (
                  <tr key={sku.skuId}>
                    <td>{sku.barcodes.join(', ') || '-'}</td>
                    <td>{sku.shelfPosition ?? '-'}</td>
                    <td>{sku.skuName}</td>
                    {showCost && (
                      <td className="text-right whitespace-nowrap">
                        {sku.unitCost === null
                          ? '-'
                          : `${numberText(sku.unitCost)}원`}
                      </td>
                    )}
                    <td className="text-right whitespace-nowrap">
                      {numberText(sku.onHandQuantity)} 개
                    </td>
                    <td className="text-center">
                      <input
                        className={cn(LIST_INPUT, QUANTITY_CELL)}
                        inputMode="numeric"
                        aria-label={`${sku.skuName} ${io}수량`}
                        aria-invalid={!isQuantityText(text)}
                        value={text}
                        disabled={busy || !!left}
                        onChange={(event) => {
                          const next = event.target.value;

                          setQuantities((prev) => ({
                            ...prev,
                            [sku.skuId]: next,
                          }));
                        }}
                        onKeyDown={enter}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}

      {error && (
        <p role="alert" className="mt-2.5 text-[13px] text-[#a94442]">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="mt-2.5 text-[13px] font-bold">
          {message}
        </p>
      )}
    </ListDialog>
  );
}
