'use client';

import { useRef, useState, type KeyboardEvent } from 'react';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_INPUT,
  LIST_TABLE,
} from '@/components/common/list-styles';
import {
  ListDialog,
  Notice,
  NoticeLine,
} from '@/features/order/history/components/list/list-dialog';
import { usePermissionCheck } from '@/hooks/use-permission';
import { locationsClient } from '@/lib/api/domains/inventory/locations.client';
import { stocksClient } from '@/lib/api/domains/inventory/stocks.client';
import { useAdjustStock, useSetSafetyStock } from '@/lib/services/inventory';
import type {
  AdjustStockDto,
  StockSummaryGroupDto,
  StockSummaryGroupSkuDto,
  WarehouseDto,
} from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import { ME_UNREAD, useCurrentUser } from '../../hooks/use-current-user';
import { useStockSave } from '../../hooks/use-stock-save';
import { pendingIoOf, pendingIoText } from '../../utils/pending-io';
import { numberText } from '../../utils/stock-row';
import {
  ADJUST_REASONS,
  adjustReasonText,
  isQuantityText,
  keyRejected,
  maybeApplied,
  MEMO_MAX,
  onHandRows,
  pickAdjustLocation,
  QUANTITY_CELL,
  quantityProblem,
  STOCK_CHANGED,
  StockError,
  sumQuantity,
  useRetryKeys,
} from '../../utils/stock-write';

type Edit = { stock: string; safe: string; memo: string };
type Sent = { target: number; body: AdjustStockDto };

const EMPTY: Edit = { stock: '', safe: '', memo: '' };

export function AdjustDialog({
  group,
  warehouse,
  onClose,
  onDone,
}: {
  group: StockSummaryGroupDto;
  warehouse: Pick<WarehouseDto, 'id' | 'name'>;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const { canRun } = usePermissionCheck();
  const adjust = useAdjustStock({
    networkMode: 'always',
    refreshStocks: false,
  });
  const setSafety = useSetSafetyStock({ refreshStocks: false });
  const { busy, error, setError, run, complete, assertOpen, markStale } =
    useStockSave(`${warehouse.name} 재고조정`);
  const retry = useRetryKeys();
  const { userId } = useCurrentUser();
  const sent = useRef(new Map<string, Sent>());
  const changed = useRef(new Map<string, string>());
  const [skus, setSkus] = useState(group.skus);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [reason, setReason] = useState('');

  const canStock = canRun(useAdjustStock);
  const canSafe = canRun(useSetSafetyStock);

  const editOf = (skuId: string) => edits[skuId] ?? EMPTY;
  const change = (skuId: string, next: Partial<Edit>) =>
    setEdits((prev) => ({
      ...prev,
      [skuId]: { ...(prev[skuId] ?? EMPTY), ...next },
    }));

  const stockSaved = (skuId: string, name: string, onHandQuantity: number) => {
    sent.current.delete(skuId);
    changed.current.set(skuId, `${name} ${numberText(onHandQuantity)}개`);
    setSkus((prev) =>
      prev.map((sku) =>
        sku.skuId === skuId ? { ...sku, onHandQuantity } : sku
      )
    );
  };

  const defaultLocationId = async () => {
    const { items } = await locationsClient.list(warehouse.id, {
      isSystem: true,
      limit: 100,
    });

    return items.find((item) => item.systemRole === 'inbound_default')?.id;
  };

  const judge = async ({
    sku,
    edit,
  }: {
    sku: StockSummaryGroupSkuDto;
    edit: Edit;
  }): Promise<{ body: AdjustStockDto; reached: boolean }> => {
    const target = Number(edit.stock);
    const reasonText = adjustReasonText(reason, edit.memo);
    const { details } = await stocksClient.getSkuWarehouseStock(
      sku.skuId,
      warehouse.id
    );
    const onHand = onHandRows(details);
    const now = sumQuantity(onHand);
    const before = sent.current.get(sku.skuId);
    const again =
      before?.target === target && before.body.reason === reasonText
        ? before.body
        : undefined;

    if (now !== sku.onHandQuantity) markStale();

    if (again && now === target) return { body: again, reached: true };
    if (now !== sku.onHandQuantity) throw new StockError(STOCK_CHANGED);
    if (again) return { body: again, reached: false };

    const at = pickAdjustLocation(
      details,
      onHand.length === 0 ? await defaultLocationId() : undefined
    );

    if ('error' in at) throw new StockError(`${sku.skuName}: ${at.error}`);

    return {
      body: {
        skuId: sku.skuId,
        warehouseId: warehouse.id,
        locationId: at.locationId,
        delta: target - now,
        expectedQuantity: now,
        reason: reasonText,
      },
      reached: false,
    };
  };

  const save = async () => {
    const rows = skus.map((sku) => ({ sku, edit: editOf(sku.skuId) }));
    const stockRows = rows.filter(
      ({ sku, edit }) =>
        edit.stock !== '' && Number(edit.stock) !== sku.onHandQuantity
    );
    const safeRows = rows.filter(
      ({ sku, edit }) =>
        edit.safe !== '' && Number(edit.safe) !== sku.safetyStock
    );

    const finish = () =>
      onDone(
        changed.current.size > 0
          ? `재고를 ${[...changed.current.values()].join(', ')}로 바꿨어요`
          : '안정재고를 바꿨어요'
      );

    if (stockRows.length === 0 && safeRows.length === 0) {
      if (changed.current.size > 0) {
        finish();
      } else {
        onClose();
      }

      return;
    }

    const problem = quantityProblem([
      ...stockRows.map(({ edit }) => edit.stock),
      ...safeRows.map(({ edit }) => edit.safe),
    ]);

    if (problem) {
      setError(problem);

      return;
    }

    if (stockRows.length > 0 && !reason) {
      setError('사유를 골라 주세요');

      return;
    }

    if (stockRows.length > 0 && !userId) {
      setError(ME_UNREAD);

      return;
    }

    const pending = pendingIoOf(userId)
      .all()
      .find(
        ({ request }) =>
          request.warehouse.id === warehouse.id &&
          request.lines.some((line) =>
            stockRows.some(({ sku }) => sku.skuId === line.skuId)
          )
      );

    if (pending) {
      setError(
        `${pendingIoText(pending)}. 입고·출고 창에서 먼저 확인해 주세요`
      );

      return;
    }

    const stockName = ({ sku, edit }: (typeof rows)[number]) =>
      `${sku.skuName} ${numberText(Number(edit.stock))}개`;
    const safeName = ({ sku, edit }: (typeof rows)[number]) =>
      `${sku.skuName} 안정재고 ${numberText(Number(edit.safe))}개`;

    await run(async (progress) => {
      const keep = (row: (typeof rows)[number], body: AdjustStockDto) => {
        retry.done(body);
        stockSaved(row.sku.skuId, row.sku.skuName, Number(row.edit.stock));
        progress.done.push(stockName(row));
      };
      const left: typeof stockRows = [];

      for (const row of stockRows) {
        const judged = stockRows.length > 1 ? await judge(row) : undefined;

        if (judged?.reached) {
          keep(row, judged.body);
        } else {
          left.push(row);
        }
      }

      for (const [index, row] of left.entries()) {
        const { sku } = row;
        const target = Number(row.edit.stock);

        progress.current = [
          ...left.slice(index).map(stockName),
          ...safeRows.map(safeName),
        ].join(', ');

        const { body, reached } = await judge(row);

        if (!reached) {
          const before = sent.current.get(sku.skuId);

          assertOpen();
          progress.current = stockName(row);

          if (before && before.body !== body) retry.done(before.body);

          markStale();

          try {
            await adjust.mutateAsync({
              ...body,
              idempotencyKey: retry.keyFor(body),
            });
          } catch (err) {
            if (maybeApplied(err, before?.body === body)) {
              sent.current.set(sku.skuId, { target, body });
            } else {
              sent.current.delete(sku.skuId);

              if (keyRejected(err)) retry.done(body);
            }

            throw err;
          }
        }

        keep(row, body);
      }

      for (const [index, row] of safeRows.entries()) {
        const { sku } = row;
        const safetyStock = Number(row.edit.safe);

        progress.current = safeRows.slice(index).map(safeName).join(', ');
        await setSafety.mutateAsync({
          skuId: sku.skuId,
          skuCode: sku.skuCode,
          safetyStock,
          beforeWrite: () => {
            assertOpen();
            markStale();
            progress.current = safeName(row);
          },
        });
        setSkus((prev) =>
          prev.map((item) =>
            item.skuId === sku.skuId ? { ...item, safetyStock } : item
          )
        );
        progress.done.push(safeName(row));
      }

      complete(finish);
    });
  };

  const enter = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;

    event.preventDefault();
    void save();
  };

  return (
    <ListDialog
      title="재고조정"
      onClose={onClose}
      locked={busy}
      className="sm:max-w-[860px]"
      footer={
        <>
          <button
            type="button"
            className={LIST_BUTTON_PRIMARY}
            disabled={busy || (!canStock && !canSafe)}
            onClick={() => void save()}
          >
            변경하기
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
      <Notice tone="info">
        <NoticeLine>
          현재재고보다 많게 바꾸면 입고(개별 · 재고조정)로 등록돼요
        </NoticeLine>
        <NoticeLine>
          현재재고보다 적게 바꾸면 출고(개별 · 재고조정)로 등록돼요
        </NoticeLine>
        <NoticeLine>안정재고 수량은 창고별로 관리되지 않아요</NoticeLine>
      </Notice>

      <p className="mb-2">
        상품명 <b>{group.groupName}</b> · 창고 {warehouse.name}
      </p>
      <p className="mb-2.5 flex items-center gap-2">
        <label htmlFor="adjust-reason" className="font-bold">
          사유
        </label>
        <select
          id="adjust-reason"
          className={cn(LIST_INPUT, 'w-[180px]')}
          value={reason}
          disabled={busy || !canStock}
          onChange={(event) => setReason(event.target.value)}
        >
          <option value="">사유 선택</option>
          {ADJUST_REASONS.map((item) => (
            <option key={item}>{item}</option>
          ))}
        </select>
        <span className="text-[#555]">현재재고를 바꿀 때 꼭 골라 주세요</span>
      </p>

      <table className={LIST_TABLE}>
        <thead>
          <tr>
            <th scope="col">옵션이름</th>
            <th scope="col">현재재고</th>
            <th scope="col">안정재고</th>
            <th scope="col">현재재고변경</th>
            <th scope="col">안정재고변경</th>
            <th scope="col">작업메모</th>
          </tr>
        </thead>
        <tbody>
          {skus.map((sku) => {
            const edit = editOf(sku.skuId);

            return (
              <tr key={sku.skuId}>
                <td>{sku.skuName}</td>
                <td className="text-right whitespace-nowrap">
                  {numberText(sku.onHandQuantity)} 개
                </td>
                <td className="text-right whitespace-nowrap">
                  {sku.safetyStock === null
                    ? '-'
                    : `${numberText(sku.safetyStock)} 개`}
                </td>
                <td className="text-center">
                  <input
                    className={cn(LIST_INPUT, QUANTITY_CELL)}
                    inputMode="numeric"
                    aria-label={`${sku.skuName} 현재재고변경`}
                    aria-invalid={!isQuantityText(edit.stock)}
                    value={edit.stock}
                    disabled={busy || !canStock}
                    onChange={(event) =>
                      change(sku.skuId, { stock: event.target.value })
                    }
                    onKeyDown={enter}
                  />
                </td>
                <td className="text-center">
                  <input
                    className={cn(LIST_INPUT, QUANTITY_CELL)}
                    inputMode="numeric"
                    aria-label={`${sku.skuName} 안정재고변경`}
                    aria-invalid={!isQuantityText(edit.safe)}
                    value={edit.safe}
                    disabled={busy || !canSafe}
                    onChange={(event) =>
                      change(sku.skuId, { safe: event.target.value })
                    }
                    onKeyDown={enter}
                  />
                </td>
                <td>
                  <input
                    className={cn(LIST_INPUT, 'w-full')}
                    aria-label={`${sku.skuName} 작업메모`}
                    placeholder="(선택)"
                    maxLength={MEMO_MAX}
                    value={edit.memo}
                    disabled={busy || !canStock}
                    onChange={(event) =>
                      change(sku.skuId, { memo: event.target.value })
                    }
                    onKeyDown={enter}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {error && (
        <p role="alert" className="mt-2.5 text-[13px] text-[#a94442]">
          {error}
        </p>
      )}
    </ListDialog>
  );
}
