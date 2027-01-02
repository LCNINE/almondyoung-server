import { useState, type KeyboardEvent } from 'react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useApiClient } from '../core/data/ApiClientProvider';
import type { SkuWarehouseStock } from '../domains/inventory/types';
import { findShelfByCode } from '../domains/warehouse/findShelf';
import { SCANNED_INTO_QTY, scannedIntoQty, stockErrorText } from './api';
import { targetName, type BatchNote, type BatchResult } from './batch';
import { planMoves, sourcesOf, type MoveSource } from './movePlan';
import { FormRow, StockWindow } from './StockWindow';
import type { StockGroup, StockSku } from './types';

export interface MoveTarget {
  group: Pick<StockGroup, 'groupName'>;
  sku: Pick<StockSku, 'skuId' | 'skuName'>;
}

interface Shelf {
  id: string;
  code: string;
}

const NOT_FOUND = '없는 위치예요';
const TOO_MANY = '현재 수량보다 많이 옮길 수 없어요';

const digits = (v: string) => v.replace(/[^0-9]/g, '');
const count = (n: number) => n.toLocaleString('ko-KR');

export function MoveDialog({
  title,
  targets,
  warehouseId,
  onClose,
  onDone,
}: {
  title: string;
  targets: MoveTarget[];
  warehouseId: string;
  onClose(): void;
  onDone(result: BatchResult): void;
}) {
  const api = useApiClient();
  const qc = useQueryClient();
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [code, setCode] = useState('');
  const [shelf, setShelf] = useState<Shelf | null>(null);
  const [picks, setPicks] = useState<Record<string, Record<string, string>>>(
    {}
  );
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const stocks = useQueries({
    queries: targets.map(({ sku }) => ({
      queryKey: ['sku-warehouse-stock', sku.skuId, warehouseId],
      staleTime: 0,
      refetchOnMount: 'always',
      queryFn: () =>
        api.request<SkuWarehouseStock>({
          path: `/inventory/stocks/sku/${encodeURIComponent(sku.skuId)}/warehouse/${encodeURIComponent(warehouseId)}`,
        }),
    })),
  });
  const loading = stocks.some(
    (s) => !s.isFetchedAfterMount || s.fetchStatus !== 'idle'
  );

  const rows = targets.map((target, i) => {
    const data = stocks[i]?.data;

    return {
      target,
      name: targetName(target),
      sources: data ? sourcesOf(data.details) : [],
      error: stocks[i]?.error,
    };
  });

  const pickOf = (skuId: string, source: MoveSource) =>
    picks[skuId]?.[source.locationId] ?? String(source.quantity);

  const changePick = (skuId: string, locationId: string, value: string) =>
    setPicks({
      ...picks,
      [skuId]: { ...picks[skuId], [locationId]: digits(value) },
    });

  const lookup = async (): Promise<Shelf | null> => {
    const wanted = code.trim();

    if (!wanted) {
      setError('새 위치를 넣어 주세요');

      return null;
    }

    if (shelf && shelf.code === wanted) {
      return shelf;
    }

    try {
      const found = await findShelfByCode(api, warehouseId, wanted, null, {
        includeSystem: false,
      });

      setShelf(found);
      setError(found ? '' : NOT_FOUND);

      return found;
    } catch (err) {
      setError(stockErrorText(err));

      return null;
    }
  };

  const checkPicks = (): string => {
    for (const { target, sources } of rows) {
      if (sources.length < 2) {
        continue;
      }

      for (const source of sources) {
        const value = pickOf(target.sku.skuId, source);

        if (scannedIntoQty(value)) {
          return SCANNED_INTO_QTY;
        }

        if (Number(value) > source.quantity) {
          return TOO_MANY;
        }
      }
    }

    return '';
  };

  const save = async () => {
    if (busy || loading) {
      return;
    }

    const wrong = checkPicks();

    if (wrong) {
      setError(wrong);

      return;
    }

    setBusy(true);

    const to = await lookup();

    if (!to) {
      setBusy(false);

      return;
    }

    const failed: BatchNote[] = rows
      .filter((row) => row.error)
      .map((row) => ({ name: row.name, reason: stockErrorText(row.error) }));
    const { lines, skipped } = planMoves(
      rows
        .filter((row) => !row.error)
        .map(({ target, name, sources }) => ({
          name,
          skuId: target.sku.skuId,
          sources,
          picks:
            sources.length < 2
              ? undefined
              : Object.fromEntries(
                  sources.map((s) => [
                    s.locationId,
                    Number(pickOf(target.sku.skuId, s)),
                  ])
                ),
        })),
      to.id
    );
    const moved = rows.filter((row) =>
      lines.some((line) => line.skuId === row.target.sku.skuId)
    );

    if (!lines.length) {
      onDone({ done: 0, failed, skipped });

      return;
    }

    try {
      await api.request({
        method: 'POST',
        path: '/movement/move',
        body: {
          warehouseId,
          idempotencyKey,
          lines: lines.map((line) => ({ ...line, rememberAsUsual: true })),
        },
        idempotencyKey,
        summary: `${title} · 옵션 ${moved.length}개 → ${to.code}`,
      });
    } catch (err) {
      const reason = stockErrorText(err);

      onDone({
        done: 0,
        failed: [
          ...failed,
          ...moved.map((row) => ({ name: row.name, reason })),
        ],
        skipped,
      });

      return;
    }

    void qc.invalidateQueries({ queryKey: ['stock-groups'] });
    void qc.invalidateQueries({ queryKey: ['sku-warehouse-stock'] });
    onDone({ done: moved.length, failed, skipped });
  };

  const enter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || busy) {
      return;
    }

    event.preventDefault();
    void lookup();
  };

  const close = () => {
    if (!busy) {
      onClose();
    }
  };

  return (
    <StockWindow
      title={title}
      size="w2"
      notes={[
        '고른 옵션의 정상 재고를 새 위치로 옮겨요',
        '평소 위치가 비어 있는 옵션은 새 선반을 평소 위치로 기억해요',
      ]}
      error={error}
      onClose={close}
      footer={
        <>
          <button
            type="button"
            className="btn dark"
            disabled={busy || loading}
            onClick={() => void save()}
          >
            변경하기
          </button>
          <button type="button" className="btn" disabled={busy} onClick={close}>
            닫기
          </button>
        </>
      }
    >
      <FormRow label="새 위치">
        <input
          className="field"
          aria-label="새 위치"
          autoFocus
          value={code}
          onChange={(e) => {
            setCode(e.target.value);
            setShelf(null);
            setError('');
          }}
          onKeyDown={enter}
        />
        {shelf && (
          <span style={{ marginLeft: 10 }}>{`${shelf.code} 확인했어요`}</span>
        )}
      </FormRow>
      <div className="wbox">
        <table>
          <thead>
            <tr>
              <th scope="col">상품명</th>
              <th scope="col">옵션명</th>
              <th scope="col">현재 위치</th>
              <th scope="col" className="n">
                옮길 수량
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ target, sources, error: failed }) => {
              const { group, sku } = target;
              const span = Math.max(sources.length, 1);
              const head = (
                <>
                  <td rowSpan={span}>{group.groupName}</td>
                  <td rowSpan={span}>{sku.skuName}</td>
                </>
              );

              if (sources.length < 2) {
                const only = sources[0];

                return (
                  <tr key={sku.skuId}>
                    {head}
                    <td>
                      {only
                        ? `${only.locationCode} 현재 ${count(only.quantity)}개`
                        : failed
                          ? '재고를 못 읽었어요'
                          : '재고 없음'}
                    </td>
                    <td className="n">
                      {only ? `${count(only.quantity)}개` : '-'}
                    </td>
                  </tr>
                );
              }

              return sources.map((source, i) => (
                <tr key={`${sku.skuId}-${source.locationId}`}>
                  {i === 0 && head}
                  <td>{`${source.locationCode} 현재 ${count(source.quantity)}개`}</td>
                  <td className="n">
                    <input
                      className="qty"
                      inputMode="numeric"
                      aria-label={`${sku.skuName} ${source.locationCode} 옮길 수량`}
                      value={pickOf(sku.skuId, source)}
                      onChange={(e) =>
                        changePick(sku.skuId, source.locationId, e.target.value)
                      }
                    />
                  </td>
                </tr>
              ));
            })}
          </tbody>
        </table>
      </div>
    </StockWindow>
  );
}
