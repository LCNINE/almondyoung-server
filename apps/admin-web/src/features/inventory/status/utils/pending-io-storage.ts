import type { IoLine, IoRequest } from './pending-io';
import type { Pending, PendingStorage } from './pending-request';

const PREFIX = 'inventory-status:pendingIo:';
const DAY = 24 * 60 * 60_000;

/** 서버는 같은 키를 알아보는 기록을 30일 뒤 지운다. 그 뒤에 다시 보내면 두 번 반영된다. */
const RESEND_LIMIT = 29 * DAY;

const sentAts = new Map<string, number>();

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string =>
  typeof value === 'string' && value !== '';

const isFlag = (value: unknown) =>
  value === undefined || typeof value === 'boolean';

const isQuantity = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

const isLine = (value: unknown): value is IoLine =>
  isObject(value) &&
  isText(value.skuId) &&
  typeof value.name === 'string' &&
  isQuantity(value.quantity) &&
  isFlag(value.remember) &&
  (value.shelf === undefined ||
    (isObject(value.shelf) &&
      isText(value.shelf.id) &&
      isText(value.shelf.code)));

const isInboundBody = (body: Record<string, unknown>) =>
  Array.isArray(body.items) &&
  body.items.length > 0 &&
  body.items.every(
    (item) => isObject(item) && isText(item.skuId) && isQuantity(item.quantity)
  );

const isOutboundBody = (body: Record<string, unknown>) =>
  isText(body.skuId) &&
  isText(body.reason) &&
  typeof body.delta === 'number' &&
  isQuantity(-body.delta);

function isIoRequest(value: unknown): value is IoRequest {
  if (!isObject(value) || !isText(value.key)) return false;

  const { warehouse, lines, body, mode } = value;

  if (!isObject(warehouse) || !isText(warehouse.id)) return false;
  if (typeof warehouse.name !== 'string') return false;
  if (!Array.isArray(lines) || lines.length === 0) return false;
  if (!lines.every(isLine)) return false;
  if (!isObject(body) || body.warehouseId !== warehouse.id) return false;

  if (mode === 'out') return isOutboundBody(body);

  return (
    mode === 'in' &&
    isInboundBody(body) &&
    isFlag(value.toQueue) &&
    isFlag(value.scanned)
  );
}

type Saved = { sentAt: number; pending: Pending<IoRequest> };

function parse(raw: string, storageKey: string, prefix: string): Saved | null {
  try {
    const value: unknown = JSON.parse(raw);

    if (!isObject(value) || !isIoRequest(value.request)) return null;
    if (typeof value.sentAt !== 'number') return null;
    if (storageKey !== `${prefix}${value.request.key}`) return null;

    return {
      sentAt: value.sentAt,
      pending: { request: value.request, sending: false, unsure: true },
    };
  } catch {
    return null;
  }
}

/** 시계가 바뀌어 앞날로 적힌 것도 언제 보냈는지 알 수 없으니 다시 보내지 않는다. */
export function isTooOldIo({ key }: IoRequest): boolean {
  const sentAt = sentAts.get(key);

  return sentAt !== undefined && Math.abs(Date.now() - sentAt) >= RESEND_LIMIT;
}

/** 요청마다 칸을 따로 써서, 여러 탭이 서로의 남은 요청을 덮거나 지우지 않게 한다. */
export function pendingIoStorage(userId: string): PendingStorage<IoRequest> {
  const prefix = `${PREFIX}${userId}:`;
  const keyOf = (request: IoRequest) => `${prefix}${request.key}`;
  let parsed = new Map<string, Saved | null>();
  let list: Pending<IoRequest>[] = [];

  const readRaws = (): [string, string][] => {
    try {
      const { localStorage } = window;

      return Array.from({ length: localStorage.length }, (_, i) =>
        localStorage.key(i)
      ).flatMap((key) => {
        const raw = key?.startsWith(prefix) ? localStorage.getItem(key) : null;

        return key && raw !== null ? [[key, raw]] : [];
      });
    } catch {
      return [];
    }
  };

  return {
    read: () => {
      const raws = readRaws();
      const idOf = ([key, raw]: [string, string]) => `${key}\n${raw}`;
      const same =
        raws.length === parsed.size &&
        raws.every((row) => parsed.has(idOf(row)));

      if (same) return list;

      parsed = new Map(
        raws.map((row) => {
          const known = parsed.get(idOf(row));

          return [
            idOf(row),
            known === undefined ? parse(row[1], row[0], prefix) : known,
          ];
        })
      );

      const saved = [...parsed.values()]
        .filter((entry) => entry !== null)
        .sort((a, b) => a.sentAt - b.sentAt);

      saved.forEach(({ sentAt, pending }) =>
        sentAts.set(pending.request.key, sentAt)
      );
      list = saved.map(({ pending }) => pending);

      return list;
    },
    save: (request) => {
      const sentAt = sentAts.get(request.key) ?? Date.now();

      sentAts.set(request.key, sentAt);

      try {
        window.localStorage.setItem(
          keyOf(request),
          JSON.stringify({ sentAt, request })
        );
      } catch {
        // 저장할 수 없는 브라우저에서는 이 탭의 메모리에만 남는다.
      }
    },
    remove: (request) => {
      try {
        window.localStorage.removeItem(keyOf(request));
      } catch {
        // 저장할 수 없는 브라우저에는 지울 것도 없다.
      }
    },
    watch: (changed) => {
      if (typeof window === 'undefined') return;

      window.addEventListener('storage', ({ key, newValue }) => {
        if (key !== null && !key.startsWith(prefix)) return;

        changed((request) => key === keyOf(request) && newValue === null);
      });
    },
  };
}
