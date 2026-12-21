import { record } from '@/lib/api/server-error';
import type {
  AdjustStockDto,
  SimpleInboundDto,
} from '@/lib/types/dto/inventory';

export type IoLine = { skuId: string; name: string; quantity: number };

export type PendingIo = {
  key: string;
  warehouseId: string;
  memo: string;
  lines: IoLine[];
} & (
  | { mode: 'in'; body: SimpleInboundDto }
  | { mode: 'out'; body: AdjustStockDto }
);

const STORAGE_KEY = 'inventory-status:pendingIo';

let memory: string | null = null;

function read(): string | null {
  if (memory !== null) return memory;

  try {
    return window.sessionStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function write(list: PendingIo[]) {
  const value = JSON.stringify(list);

  try {
    window.sessionStorage.setItem(STORAGE_KEY, value);
    memory = null;
  } catch {
    memory = value;
  }
}

function isLine(value: unknown): value is IoLine {
  const line = record(value);

  return (
    typeof line?.skuId === 'string' &&
    typeof line.name === 'string' &&
    typeof line.quantity === 'number'
  );
}

function isInboundBody(value: unknown): value is SimpleInboundDto {
  const body = record(value);

  return (
    typeof body?.warehouseId === 'string' &&
    Array.isArray(body.items) &&
    body.items.length > 0 &&
    body.items.every((value) => {
      const item = record(value);

      return (
        typeof item?.skuId === 'string' && typeof item.quantity === 'number'
      );
    })
  );
}

function isAdjustBody(value: unknown): value is AdjustStockDto {
  const body = record(value);

  return (
    typeof body?.skuId === 'string' &&
    typeof body.warehouseId === 'string' &&
    typeof body.delta === 'number' &&
    typeof body.reason === 'string'
  );
}

function isPendingIo(value: unknown): value is PendingIo {
  const item = record(value);

  return (
    typeof item?.key === 'string' &&
    typeof item.warehouseId === 'string' &&
    typeof item.memo === 'string' &&
    Array.isArray(item.lines) &&
    item.lines.length > 0 &&
    item.lines.every(isLine) &&
    ((item.mode === 'in' && isInboundBody(item.body)) ||
      (item.mode === 'out' && isAdjustBody(item.body)))
  );
}

function readAll(): PendingIo[] {
  try {
    const list: unknown = JSON.parse(read() ?? '[]');

    return Array.isArray(list) ? list.filter(isPendingIo) : [];
  } catch {
    return [];
  }
}

export const readPendingIo = (
  warehouseId: string,
  mode: PendingIo['mode'],
  skuIds: string[]
) =>
  readAll().filter(
    (item) =>
      item.warehouseId === warehouseId &&
      item.mode === mode &&
      item.lines.some((line) => skuIds.includes(line.skuId))
  );

export const removePendingIo = (key: string) =>
  write(readAll().filter((item) => item.key !== key));

export const savePendingIo = (pending: PendingIo) =>
  write([...readAll().filter((item) => item.key !== pending.key), pending]);
