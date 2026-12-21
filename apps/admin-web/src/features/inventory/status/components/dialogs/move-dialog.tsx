'use client';

import { useState, type KeyboardEvent } from 'react';
import { useQueries } from '@tanstack/react-query';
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
import { locationsClient } from '@/lib/api/domains/inventory/locations.client';
import { stocksClient } from '@/lib/api/domains/inventory/stocks.client';
import { parseServerError } from '@/lib/api/server-error';
import { useMoveImmediately } from '@/lib/services/inventory';
import type { WarehouseDto } from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import type { StockLinkTarget } from '../../hooks/use-stock-link-batch';
import { useStockSave } from '../../hooks/use-stock-save';
import type { BatchResult } from '../../utils/batch';
import { planMoves, sourcesOf, type MoveSource } from '../../utils/move-plan';
import {
  getPendingMove,
  pendingMoveText,
  sendMove,
  usePendingMove,
  type MoveRequest,
} from '../../utils/pending-move';
import { targetName } from '../../utils/selection';
import { numberText } from '../../utils/stock-row';
import {
  isQuantityText,
  keyRejected,
  QUANTITY_CELL,
  quantityProblem,
  ResultUnknownError,
  StockError,
  stockErrorText,
  useRetryKeys,
} from '../../utils/stock-write';

type Shelf = { id: string; code: string };

const PAGE = 100;

async function findShelf(
  warehouseId: string,
  code: string
): Promise<Shelf | null> {
  for (let page = 1; ; page += 1) {
    const { items, hasNext } = await locationsClient.list(warehouseId, {
      search: code,
      isActive: true,
      isSystem: false,
      page,
      limit: PAGE,
    });
    const found = items.find((item) => item.code === code);

    if (found) return { id: found.id, code: found.code };
    if (items.length === 0 || !hasNext) return null;
  }
}

function moveErrorText(err: unknown): string {
  const { code, message } = parseServerError(err);

  if (message === 'insufficient quantity at from location') {
    return '그 사이 재고가 바뀌었어요. 목록을 확인하고 다시 옮겨 주세요';
  }
  if (code === 'MOVEMENT_DESTINATION_INACTIVE') return message;

  return stockErrorText(err);
}

export function MoveDialog({
  title,
  targets,
  warehouse,
  onClose,
  onResult,
}: {
  title: string;
  targets: StockLinkTarget[];
  warehouse: Pick<WarehouseDto, 'id' | 'name'>;
  onClose: () => void;
  onResult: (result: BatchResult) => void;
}) {
  const { canRun } = usePermissionCheck();
  const move = useMoveImmediately({ networkMode: 'always' });
  const { busy, error, setError, run, assertOpen, markStale, report } =
    useStockSave(`${warehouse.name} ${title}`, useMoveImmediately);
  const retry = useRetryKeys();
  const pending = usePendingMove();
  const [code, setCode] = useState('');
  const [shelf, setShelf] = useState<Shelf | null>(null);
  const [picks, setPicks] = useState<Record<string, Record<string, string>>>(
    {}
  );

  const stocks = useQueries({
    queries: targets.map(({ sku }) => ({
      queryKey: ['stock-move-sources', sku.skuId, warehouse.id],
      queryFn: () => stocksClient.getSkuWarehouseStock(sku.skuId, warehouse.id),
      refetchOnMount: 'always' as const,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      networkMode: 'always' as const,
      gcTime: 0,
      retry: false,
    })),
  });
  const ready = stocks.every(
    (stock) => stock.isFetchedAfterMount && !stock.isFetching
  );
  const rows = targets.map((target, index) => {
    const { data, error: failed } = stocks[index];

    return {
      target,
      name: targetName(target),
      sources: data && !failed ? sourcesOf(data.details) : [],
      failed,
    };
  });

  const allowed = canRun(useMoveImmediately);
  const waiting = !!pending && !(busy && !pending.unsure);
  const locked = busy || waiting;

  const pickOf = (skuId: string, source: MoveSource) =>
    picks[skuId]?.[source.locationId] ?? String(source.quantity);

  const changePick = (skuId: string, locationId: string, value: string) =>
    setPicks((prev) => ({
      ...prev,
      [skuId]: { ...prev[skuId], [locationId]: value },
    }));

  const pickProblem = () => {
    const picked = rows
      .filter(({ sources }) => sources.length > 1)
      .flatMap(({ target, sources }) =>
        sources.map((source) => ({
          text: pickOf(target.sku.skuId, source),
          max: source.quantity,
        }))
      );
    const problem = quantityProblem(picked.map(({ text }) => text));

    if (problem) return problem;

    return picked.some(({ text, max }) => Number(text) > max)
      ? '현재 수량보다 많이 옮길 수 없어요'
      : null;
  };

  const lookup = async () => {
    const wanted = code.trim();

    if (!wanted) throw new StockError('새 위치를 넣어 주세요');

    const found = await findShelf(warehouse.id, wanted);

    setShelf(found);

    if (!found) throw new StockError('없는 위치예요');

    return found;
  };

  const post = ({ key, body }: MoveRequest) => {
    markStale();

    return move.mutateAsync({ ...body, idempotencyKey: key });
  };

  const save = () => {
    if (locked || !ready || !allowed) return;

    const problem = pickProblem();

    if (problem) {
      setError(problem);

      return;
    }

    void run(async (progress) => {
      const to = await lookup();
      const failed = rows.flatMap((row) =>
        row.failed
          ? [{ name: row.name, reason: stockErrorText(row.failed) }]
          : []
      );
      const { lines, skipped } = planMoves(
        rows
          .filter((row) => !row.failed)
          .map(({ target: { sku }, name, sources }) => ({
            name,
            skuId: sku.skuId,
            sources,
            picks:
              sources.length > 1
                ? Object.fromEntries(
                    sources.map((source) => [
                      source.locationId,
                      Number(pickOf(sku.skuId, source)),
                    ])
                  )
                : undefined,
          })),
        to.id
      );
      const names = rows
        .filter(({ target }) =>
          lines.some((line) => line.skuId === target.sku.skuId)
        )
        .map(({ name }) => name);
      const result = { done: names.length, failed, skipped };

      if (lines.length === 0) {
        report(result, () => onResult(result));

        return;
      }

      const body = {
        warehouseId: warehouse.id,
        lines: lines.map((line) => ({ ...line, rememberAsUsual: true })),
      };

      progress.current = names.join(', ');
      assertOpen();

      try {
        await sendMove(
          {
            key: retry.keyFor(body),
            warehouse,
            names,
            toCode: to.code,
            body,
            result,
          },
          post
        );
      } catch (err) {
        if (err instanceof ResultUnknownError) throw err;

        const reason = moveErrorText(err);

        if (!keyRejected(err)) throw new StockError(reason);

        retry.done(body);

        const rejected = {
          done: 0,
          failed: [...failed, ...names.map((name) => ({ name, reason }))],
          skipped,
        };

        report(rejected, () => onResult(rejected));

        return;
      }

      retry.done(body);
      report(result, () => onResult(result));
    });
  };

  const recheck = () => {
    const unsure = getPendingMove();

    if (!unsure || unsure.sending || !allowed) return;

    const { request } = unsure;

    void run(async (progress) => {
      progress.label = `${request.warehouse.name} 위치 변경`;
      progress.current = request.names.join(', ');

      try {
        await sendMove(request, post);
      } catch (err) {
        throw new StockError(
          keyRejected(err)
            ? `${moveErrorText(err).replace(/\.$/, '')}. 앞 요청이 늦게 반영될 수 있어요. 새로 옮기려면 화면을 새로고침해 재고를 확인해 주세요`
            : '아직 확인하지 못했어요. 잠시 뒤 다시 확인을 눌러 주세요'
        );
      }

      report(request.result, () => onResult(request.result));
    });
  };

  const enter = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;

    event.preventDefault();

    if (locked) return;

    void run(async () => {
      await lookup();
    });
  };

  return (
    <ListDialog
      title={title}
      onClose={onClose}
      locked={busy}
      className="sm:max-w-[860px]"
      footer={
        <>
          <button
            type="button"
            className={LIST_BUTTON_PRIMARY}
            disabled={locked || !ready || !allowed}
            onClick={save}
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
      {pending && waiting && (
        <div role="alert">
          <Notice tone="danger">
            <NoticeLine>{pendingMoveText(pending)}</NoticeLine>
            <NoticeLine>
              다시 확인을 누르면 같은 요청이라 두 번 반영되지 않아요
            </NoticeLine>
            <li className="pt-2">
              <button
                type="button"
                className={LIST_SMALL}
                disabled={busy || pending.sending || !allowed}
                onClick={recheck}
              >
                다시 확인
              </button>
            </li>
          </Notice>
        </div>
      )}

      <Notice tone="info">
        <NoticeLine>고른 옵션의 정상 재고를 새 위치로 옮겨요</NoticeLine>
        <NoticeLine>
          평소 위치가 비어 있는 옵션은 새 선반을 평소 위치로 기억해요
        </NoticeLine>
      </Notice>

      <table className={LIST_FORM_TABLE}>
        <tbody>
          <tr>
            <th scope="row">새 위치</th>
            <td>
              <input
                autoFocus
                className={cn(LIST_INPUT, 'mr-2.5')}
                aria-label="새 위치"
                value={code}
                disabled={waiting}
                readOnly={busy}
                onChange={(event) => {
                  setCode(event.target.value);
                  setShelf(null);
                  setError('');
                }}
                onKeyDown={enter}
              />
              {shelf && `${shelf.code} 확인했어요`}
            </td>
          </tr>
        </tbody>
      </table>

      <table className={cn(LIST_TABLE, 'mt-3.5')}>
        <thead>
          <tr>
            <th scope="col">상품명</th>
            <th scope="col">옵션명</th>
            <th scope="col">현재 위치</th>
            <th scope="col">옮길 수량</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ target: { group, sku }, sources, failed }, index) => {
            const head = (
              <>
                <td rowSpan={sources.length || 1}>{group.groupName}</td>
                <td rowSpan={sources.length || 1}>{sku.skuName}</td>
              </>
            );

            if (sources.length === 0) {
              const reading = !stocks[index].isFetchedAfterMount;

              return (
                <tr key={sku.skuId}>
                  {head}
                  <td>
                    {reading
                      ? '불러오는 중이에요'
                      : failed
                        ? '재고를 못 읽었어요'
                        : '재고 없음'}
                  </td>
                  <td className="text-right">-</td>
                </tr>
              );
            }

            return sources.map((source, at) => {
              const text = pickOf(sku.skuId, source);

              return (
                <tr key={`${sku.skuId}-${source.locationId}`}>
                  {at === 0 && head}
                  <td>
                    {`${source.locationCode} 현재 ${numberText(source.quantity)}개`}
                  </td>
                  <td className="text-right whitespace-nowrap">
                    {sources.length === 1 ? (
                      `${numberText(source.quantity)}개`
                    ) : (
                      <input
                        className={cn(LIST_INPUT, QUANTITY_CELL)}
                        inputMode="numeric"
                        aria-label={`${sku.skuName} ${source.locationCode} 옮길 수량`}
                        aria-invalid={!isQuantityText(text)}
                        value={text}
                        disabled={locked}
                        onChange={(event) =>
                          changePick(
                            sku.skuId,
                            source.locationId,
                            event.target.value
                          )
                        }
                      />
                    )}
                  </td>
                </tr>
              );
            });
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
