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
  WarehouseDto,
} from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import { useStockSave } from '../../hooks/use-stock-save';
import { numberText } from '../../utils/stock-row';
import {
  ADJUST_REASONS,
  adjustReasonText,
  digits,
  maybeApplied,
  MEMO_MAX,
  onHandRows,
  pickAdjustLocation,
  SCANNED_INTO_QTY,
  scannedIntoQty,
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
  const adjust = useAdjustStock({ networkMode: 'always' });
  const setSafety = useSetSafetyStock();
  const { busy, error, setError, run, assertOpen } = useStockSave();
  const retry = useRetryKeys();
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

    const finish = () => {
      if (changed.current.size > 0) {
        onDone(`재고를 ${[...changed.current.values()].join(', ')}로 바꿨어요`);
      } else {
        onDone('안정재고를 바꿨어요');
      }
    };

    if (stockRows.length === 0 && safeRows.length === 0) {
      if (changed.current.size > 0) {
        finish();
      } else {
        onClose();
      }

      return;
    }

    if (
      stockRows.some(({ edit }) => scannedIntoQty(edit.stock)) ||
      safeRows.some(({ edit }) => scannedIntoQty(edit.safe))
    ) {
      setError(SCANNED_INTO_QTY);

      return;
    }

    if (stockRows.length > 0 && !reason) {
      setError('사유를 골라 주세요');

      return;
    }

    await run(async () => {
      const planned: Array<{
        name: string;
        target: number;
        body: AdjustStockDto;
      }> = [];

      for (const { sku, edit } of stockRows) {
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
            ? before
            : undefined;

        if (again && now === target) {
          retry.done(again.body);
          stockSaved(sku.skuId, sku.skuName, target);
          continue;
        }

        if (now !== sku.onHandQuantity) throw new StockError(STOCK_CHANGED);

        if (again) {
          planned.push({ name: sku.skuName, target, body: again.body });
          continue;
        }

        const at = pickAdjustLocation(
          details,
          onHand.length === 0 ? await defaultLocationId() : undefined
        );

        if ('error' in at) {
          throw new StockError(`${sku.skuName}: ${at.error}`);
        }

        planned.push({
          name: sku.skuName,
          target,
          body: {
            skuId: sku.skuId,
            warehouseId: warehouse.id,
            locationId: at.locationId,
            delta: target - now,
            expectedQuantity: now,
            reason: reasonText,
          },
        });
      }

      for (const { name, target, body } of planned) {
        assertOpen();

        const before = sent.current.get(body.skuId);

        if (before && before.body !== body) retry.done(before.body);

        try {
          await adjust.mutateAsync({
            ...body,
            idempotencyKey: retry.keyFor(body),
          });
        } catch (err) {
          if (maybeApplied(err, before?.body === body)) {
            sent.current.set(body.skuId, { target, body });
          } else {
            sent.current.delete(body.skuId);
          }

          throw err;
        }

        retry.done(body);
        stockSaved(body.skuId, name, target);
      }

      for (const { sku, edit } of safeRows) {
        const safetyStock = Number(edit.safe);

        assertOpen();
        await setSafety.mutateAsync({
          skuId: sku.skuId,
          skuCode: sku.skuCode,
          safetyStock,
        });
        setSkus((prev) =>
          prev.map((item) =>
            item.skuId === sku.skuId ? { ...item, safetyStock } : item
          )
        );
      }

      finish();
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
                    className={cn(LIST_INPUT, 'w-[90px] text-right')}
                    inputMode="numeric"
                    aria-label={`${sku.skuName} 현재재고변경`}
                    value={edit.stock}
                    disabled={busy || !canStock}
                    onChange={(event) =>
                      change(sku.skuId, { stock: digits(event.target.value) })
                    }
                    onKeyDown={enter}
                  />
                </td>
                <td className="text-center">
                  <input
                    className={cn(LIST_INPUT, 'w-[90px] text-right')}
                    inputMode="numeric"
                    aria-label={`${sku.skuName} 안정재고변경`}
                    value={edit.safe}
                    disabled={busy || !canSafe}
                    onChange={(event) =>
                      change(sku.skuId, { safe: digits(event.target.value) })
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
