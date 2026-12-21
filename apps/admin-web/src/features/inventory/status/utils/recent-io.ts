import { stocksClient } from '@/lib/api/domains/inventory/stocks.client';
import type { StockHistoryDto } from '@/lib/types/dto/inventory';
import { ioName, lineText, type IoLine, type IoRequest } from './pending-io';

const MINUTE = 60_000;
const RECENT = 10 * MINUTE;
const READ_LIMIT = 3_000;

type Scope = {
  mode: IoRequest['mode'];
  warehouseId: string;
  ownKeys: string[];
};

const isIo = (row: StockHistoryDto, { mode, warehouseId }: Scope) =>
  mode === 'in'
    ? row.transitionType === 'RECEIVE' && row.toWarehouseId === warehouseId
    : row.transitionType === 'ADJUST_DOWN' &&
      row.fromWarehouseId === warehouseId &&
      !!row.reason?.startsWith('출고');

async function readHistory(
  skuId: string,
  warehouseId: string
): Promise<StockHistoryDto[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      stocksClient.getStockHistory({
        skuId,
        warehouseId,
        startDate: new Date(Date.now() - RECENT).toISOString(),
      }),
      new Promise<StockHistoryDto[]>((resolve) => {
        timer = setTimeout(() => resolve([]), READ_LIMIT);
      }),
    ]);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function recentIoText(line: IoLine, scope: Scope): Promise<string[]> {
  const rows = await readHistory(line.skuId, scope.warehouseId);
  const cancelled = new Set(rows.map((row) => row.reversalOfEventId));
  const ages = rows
    .filter(
      (row) =>
        isIo(row, scope) &&
        row.quantity === line.quantity &&
        !row.reversalOfEventId &&
        !row.voidedByEventId &&
        !cancelled.has(row.id) &&
        !scope.ownKeys.some((key) => row.idempotencyKey?.includes(key))
    )
    .map((row) => Date.now() - Date.parse(row.occurredAt))
    .filter((age) => age <= RECENT);

  if (ages.length === 0) return [];

  const minutes = Math.floor(Math.min(...ages) / MINUTE);
  const when = minutes < 1 ? '방금' : `${minutes}분 전에`;

  return [`${when} ${lineText([line])}가 ${ioName(scope.mode)}됐어요.`];
}

export async function recentIoTexts(
  lines: IoLine[],
  scope: Scope
): Promise<string[]> {
  const texts = await Promise.all(
    lines.map((line) => recentIoText(line, scope))
  );

  return texts.flat();
}
