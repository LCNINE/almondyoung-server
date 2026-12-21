'use client';

import { useRef, useState, type KeyboardEvent } from 'react';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_FORM_TABLE,
  LIST_INPUT,
  LIST_TABLE,
} from '@/components/common/list-styles';
import { ListDialog } from '@/features/order/history/components/list/list-dialog';
import { usePermissionCheck } from '@/hooks/use-permission';
import { skusClient } from '@/lib/api/domains/inventory/skus.client';
import { stocksClient } from '@/lib/api/domains/inventory/stocks.client';
import { useAdjustStock, useSimpleInbound } from '@/lib/services/inventory';
import type {
  AdjustStockDto,
  StockSummaryGroupDto,
  WarehouseDto,
} from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import { useStockSave } from '../../hooks/use-stock-save';
import { dayText, numberText } from '../../utils/stock-row';
import {
  digits,
  maybeApplied,
  MEMO_MAX,
  onHandRows,
  pickAdjustLocation,
  SCANNED_INTO_QTY,
  scanIncrement,
  scannedIntoQty,
  StockError,
  sumQuantity,
  useRetryKeys,
} from '../../utils/stock-write';

type Line = { skuId: string; name: string; quantity: number };
type Unsure = { content: string; adjustBody?: AdjustStockDto };

const lineText = (lines: Line[]) =>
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
  const { busy, error, setError, run, assertOpen, isRunning } = useStockSave();
  const retry = useRetryKeys();
  const unsure = useRef(new Map<string, Unsure>());
  const saved = useRef<Line[]>([]);
  const [tab, setTab] = useState<'each' | 'code'>('each');
  const [skus, setSkus] = useState(group.skus);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [memo, setMemo] = useState('');
  const [codeQuantity, setCodeQuantity] = useState('1');
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');

  const allowed = canRun(mode === 'in' ? useSimpleInbound : useAdjustStock);

  const applied = ({ skuId, quantity }: Line) => {
    const delta = mode === 'in' ? quantity : -quantity;

    setSkus((prev) =>
      prev.map((sku) =>
        sku.skuId === skuId
          ? { ...sku, onHandQuantity: sku.onHandQuantity + delta }
          : sku
      )
    );
  };

  const assertSameAsUnsure = (lines: Line[], content: string) => {
    const different = lines.some(({ skuId }) => {
      const before = unsure.current.get(skuId);

      return before && before.content !== content;
    });

    if (different) {
      throw new StockError(
        `앞에 보낸 ${io}가 반영됐는지 알 수 없어요. 같은 수량과 메모로 다시 누르거나, 창을 닫고 재고를 확인해 주세요`
      );
    }
  };

  const send = async (
    lines: Line[],
    body: object,
    attempt: Unsure,
    request: (idempotencyKey: string) => Promise<unknown>
  ) => {
    const wasUnsure = lines.some(({ skuId }) => unsure.current.has(skuId));

    try {
      await request(retry.keyFor(body));
      retry.done(body);
      lines.forEach(({ skuId }) => unsure.current.delete(skuId));
    } catch (err) {
      if (maybeApplied(err, wasUnsure)) {
        lines.forEach(({ skuId }) => unsure.current.set(skuId, attempt));
      } else {
        retry.done(body);
        lines.forEach(({ skuId }) => unsure.current.delete(skuId));
      }

      throw err;
    }
  };

  const receive = async (lines: Line[]) => {
    const note = memo.trim();
    const body = {
      warehouseId: warehouse.id,
      items: lines.map(({ skuId, quantity }) => ({
        skuId,
        quantity,
        ...(note && { memo: note }),
      })),
    };
    const content = JSON.stringify(body);

    assertSameAsUnsure(lines, content);
    await send(lines, body, { content }, (idempotencyKey) =>
      inbound.mutateAsync({ ...body, idempotencyKey })
    );
    lines.forEach(applied);
  };

  const ship = async (lines: Line[], onSaved: (line: Line) => void) => {
    const note = memo.trim();
    const reason = note ? `출고 · ${note}` : '출고';
    const planned: Array<{
      line: Line;
      attempt: Unsure;
      body: AdjustStockDto;
    }> = [];

    for (const line of lines) {
      const content = JSON.stringify([line.skuId, line.quantity, reason]);

      assertSameAsUnsure([line], content);

      const before = unsure.current.get(line.skuId)?.adjustBody;

      if (before) {
        planned.push({
          line,
          attempt: { content, adjustBody: before },
          body: before,
        });
        continue;
      }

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

      const body: AdjustStockDto = {
        skuId: line.skuId,
        warehouseId: warehouse.id,
        locationId: at.locationId,
        delta: -line.quantity,
        reason,
      };

      planned.push({ line, attempt: { content, adjustBody: body }, body });
    }

    for (const { line, attempt, body } of planned) {
      assertOpen();
      await send([line], body, attempt, (idempotencyKey) =>
        adjust.mutateAsync({ ...body, idempotencyKey })
      );
      applied(line);
      onSaved(line);
    }
  };

  const saveEach = () => {
    const lines = skus
      .map((sku) => ({
        skuId: sku.skuId,
        name: sku.skuName,
        quantity: Number(quantities[sku.skuId] || 0),
      }))
      .filter((line) => line.quantity > 0);

    if (lines.length === 0) {
      setError(`${io}수량을 넣어 주세요`);

      return;
    }

    if (lines.some(({ skuId }) => scannedIntoQty(quantities[skuId] ?? ''))) {
      setError(SCANNED_INTO_QTY);

      return;
    }

    void run(async () => {
      if (mode === 'in') {
        await receive(lines);
        saved.current.push(...lines);
      } else {
        await ship(lines, (line) => {
          saved.current.push(line);
          setQuantities((prev) => ({ ...prev, [line.skuId]: '' }));
        });
      }

      onDone(`${lineText(saved.current)} ${io}했어요`);
    });
  };

  const scan = () => {
    const scanned = code.trim();

    if (!scanned) return;

    setCode('');

    if (isRunning()) {
      setError(`앞 바코드를 처리하는 중이에요. ${scanned} 를 다시 찍어 주세요`);

      return;
    }

    setMessage('');

    if (scannedIntoQty(codeQuantity)) {
      setError(SCANNED_INTO_QTY);

      return;
    }

    if (!(Number(codeQuantity) > 0)) {
      setError('수량을 넣어 주세요');

      return;
    }

    void run(async () => {
      const {
        items: [hit],
      } = await skusClient.getSkus({ barcode: scanned });

      if (!hit) throw new StockError(`등록되지 않은 바코드예요 ${scanned}`);

      const line: Line = {
        skuId: hit.id,
        name: hit.name,
        quantity: Number(codeQuantity) * scanIncrement(hit.barcodes, scanned),
      };

      assertOpen();

      if (mode === 'in') {
        await receive([line]);
      } else {
        await ship([line], () => {});
      }

      setMessage(`${lineText([line])} ${io}했어요`);
    });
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
      disabled={busy}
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
            disabled={busy || !allowed || (tab === 'code' && !code.trim())}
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
                value={memo}
                disabled={busy}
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
                    className={cn(LIST_INPUT, 'mr-2 w-[80px] text-right')}
                    inputMode="numeric"
                    aria-label="수량"
                    value={codeQuantity}
                    disabled={busy}
                    onChange={(event) =>
                      setCodeQuantity(digits(event.target.value))
                    }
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
              {skus.map((sku) => (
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
                      className={cn(LIST_INPUT, 'w-[90px] text-right')}
                      inputMode="numeric"
                      aria-label={`${sku.skuName} ${io}수량`}
                      value={quantities[sku.skuId] ?? ''}
                      disabled={busy}
                      onChange={(event) => {
                        const next = digits(event.target.value);

                        setQuantities((prev) => ({
                          ...prev,
                          [sku.skuId]: next,
                        }));
                      }}
                      onKeyDown={enter}
                    />
                  </td>
                </tr>
              ))}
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
