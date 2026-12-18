import { Select } from '../core/design/Select';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useWarehouse } from '../app/warehouse-context';
import { useApiClient } from '../core/data/ApiClientProvider';
import { useAdjustStock } from '../domains/inventory/useAdjustStock';
import { useSystemLocations } from '../domains/inventory/useSkuDetail';
import type { SkuWarehouseStock } from '../domains/inventory/types';
import {
  StockError,
  pickAdjustLocation,
  stockErrorText,
  useSetSafetyStock,
  SCANNED_INTO_QTY,
  scannedIntoQty,
} from './api';
import { useEscape } from './StockWindow';
import type { StockGroup } from './types';

const digits = (v: string) => v.replace(/[^0-9]/g, '');
const count = (n: number) => n.toLocaleString('ko-KR');

interface Edit {
  stock: string;
  safe: string;
  memo: string;
}

export function AdjustDialog({
  group,
  onClose,
  onDone,
}: {
  group: StockGroup;
  onClose(): void;
  onDone(message: string): void;
}) {
  const api = useApiClient();
  const qc = useQueryClient();
  const { warehouseId, warehouseName } = useWarehouse();
  const system = useSystemLocations(warehouseId);
  const adjust = useAdjustStock();
  const setSafety = useSetSafetyStock();
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEscape(onClose);

  const edit = (skuId: string) =>
    edits[skuId] ?? { stock: '', safe: '', memo: '' };
  const change = (skuId: string, field: keyof Edit, value: string) =>
    setEdits({
      ...edits,
      [skuId]: {
        ...edit(skuId),
        [field]: field === 'memo' ? value : digits(value),
      },
    });

  const save = async () => {
    if (!warehouseId || busy) return;

    const stockRows = group.skus
      .map((s) => ({ s, e: edit(s.skuId) }))
      .filter(
        ({ s, e }) => e.stock !== '' && Number(e.stock) !== s.onHandQuantity
      );
    const safeRows = group.skus
      .map((s) => ({ s, e: edit(s.skuId) }))
      .filter(({ s, e }) => e.safe !== '' && Number(e.safe) !== s.safetyStock);

    if (!stockRows.length && !safeRows.length) return onClose();
    if (
      [
        ...stockRows.map((r) => r.e.stock),
        ...safeRows.map((r) => r.e.safe),
      ].some(scannedIntoQty)
    )
      return setError(SCANNED_INTO_QTY);

    setBusy(true);
    setError('');
    try {
      const baseId = system.data?.items.find(
        (l) => l.systemRole === 'inbound_default'
      )?.id;
      const planned = [];

      for (const { s, e } of stockRows) {
        const stock = await api.request<SkuWarehouseStock>({
          path: `/inventory/stocks/sku/${encodeURIComponent(s.skuId)}/warehouse/${encodeURIComponent(warehouseId)}`,
        });
        const at = pickAdjustLocation(stock.details, baseId);

        if ('error' in at) throw new StockError(`${s.skuName}: ${at.error}`);

        const onHand = stock.details.filter((d) => d.stockState === 'ON_HAND');
        const now = onHand.reduce((t, d) => t + d.quantity, 0);
        const there = onHand
          .filter((d) => d.locationId === at.locationId)
          .reduce((t, d) => t + d.quantity, 0);

        planned.push({
          s,
          target: Number(e.stock),
          delta: Number(e.stock) - now,
          there,
          memo: e.memo.trim(),
          locationId: at.locationId,
        });
      }

      for (const p of planned.filter((p) => p.delta !== 0))
        await adjust.mutateAsync({
          skuId: p.s.skuId,
          warehouseId,
          locationId: p.locationId,
          delta: p.delta,
          expectedQuantity: p.there,
          reason: p.memo ? `재고조정 · ${p.memo}` : '재고조정',
          idempotencyKey: crypto.randomUUID(),
        });

      for (const { s, e } of safeRows)
        await setSafety.mutateAsync({
          skuId: s.skuId,
          skuCode: s.skuCode,
          safetyStock: Number(e.safe),
        });

      onDone(
        planned.length
          ? `재고를 ${planned.map((p) => `${p.s.skuName} ${count(p.target)}개`).join(', ')}로 바꿨어요`
          : '안정재고를 바꿨어요'
      );
    } catch (err) {
      setError(stockErrorText(err));
      setBusy(false);
    } finally {
      void qc.invalidateQueries({ queryKey: ['stock-groups'] });
    }
  };

  return (
    <div className="dim">
      <section
        className="card modal"
        role="dialog"
        aria-modal="true"
        aria-label="재고조정"
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <h2 style={{ margin: 0, fontSize: 19, fontWeight: 600 }}>재고조정</h2>
          <button type="button" className="btn" onClick={onClose}>
            닫기
          </button>
        </div>
        <div className="wnotes">
          <div>현재재고보다 많게 바꾸면 입고(개별 · 재고조정)로 등록돼요</div>
          <div>현재재고보다 적게 바꾸면 출고(개별 · 재고조정)로 등록돼요</div>
          <div>안정재고 수량은 창고별로 관리되지 않아요</div>
        </div>
        <div className="pline" style={{ padding: 0 }}>
          <span className="lbl">상품명</span>
          <b>{group.groupName}</b>
          <span className="lbl" style={{ marginLeft: 14 }}>
            창고
          </span>
          <Select
            label="창고"
            value={warehouseName ?? ''}
            options={[warehouseName ?? '']}
            onChange={() => {}}
            disabled
            title="지금 창고에서만 조정해요"
          />
        </div>
        <table>
          <thead>
            <tr>
              <th scope="col">옵션이름</th>
              <th scope="col" className="n">
                현재재고
              </th>
              <th scope="col" className="n">
                안정재고
              </th>
              <th scope="col" className="n">
                현재재고변경
              </th>
              <th scope="col" className="n">
                안정재고변경
              </th>
              <th scope="col">작업메모</th>
            </tr>
          </thead>
          <tbody>
            {group.skus.map((s) => {
              const e = edit(s.skuId);
              const enter = (ev: React.KeyboardEvent) => {
                if (ev.key === 'Enter' && !ev.nativeEvent.isComposing)
                  void save();
              };

              return (
                <tr key={s.skuId}>
                  <td className="pname">{s.skuName}</td>
                  <td className="n">{count(s.onHandQuantity)} 개</td>
                  <td className="n">
                    {s.safetyStock === null
                      ? '-'
                      : `${count(s.safetyStock)} 개`}
                  </td>
                  <td className="n">
                    <input
                      className="qty"
                      inputMode="numeric"
                      aria-label={`${s.skuName} 현재재고변경`}
                      value={e.stock}
                      onChange={(ev) =>
                        change(s.skuId, 'stock', ev.target.value)
                      }
                      onKeyDown={enter}
                    />
                  </td>
                  <td className="n">
                    <input
                      className="qty"
                      inputMode="numeric"
                      aria-label={`${s.skuName} 안정재고변경`}
                      value={e.safe}
                      onChange={(ev) =>
                        change(s.skuId, 'safe', ev.target.value)
                      }
                      onKeyDown={enter}
                    />
                  </td>
                  <td>
                    <input
                      className="field"
                      style={{ width: 150 }}
                      aria-label={`${s.skuName} 작업메모`}
                      value={e.memo}
                      onChange={(ev) =>
                        change(s.skuId, 'memo', ev.target.value)
                      }
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {error && (
          <div className="errline" role="alert">
            {error}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="btn lg dark"
            disabled={busy}
            onClick={() => void save()}
          >
            변경하기
          </button>
        </div>
      </section>
    </div>
  );
}
