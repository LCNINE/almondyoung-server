import { parseServerError, record } from '@/lib/api/server-error';
import { ioName, lineText, type IoLine, type IoRequest } from './pending-io';
import { REPEATED } from './stock-write';

const MINUTE = 60_000;
const KNOWN_MAX = 1000;

export type RepeatHit = {
  eventId: string;
  skuId: string;
  quantity: number;
  occurredAt: string;
};

export type CreatedEvent = { skuId: string; eventId: string | null };

export const repeatCheckOf = (eventIds: string[]) => ({
  knownEventIds: [...new Set(eventIds)].slice(-KNOWN_MAX),
});

function hitOf(value: unknown): RepeatHit[] {
  const row = record(value);

  if (
    typeof row?.eventId !== 'string' ||
    typeof row.skuId !== 'string' ||
    typeof row.quantity !== 'number' ||
    typeof row.occurredAt !== 'string'
  ) {
    return [];
  }

  const { eventId, skuId, quantity, occurredAt } = row;

  return [{ eventId, skuId, quantity, occurredAt }];
}

export function repeatHitsOf(err: unknown): RepeatHit[] {
  const { code, details } = parseServerError(err);

  if (code !== REPEATED) return [];

  const rows = record(details)?.recentSameStockChanges;

  return Array.isArray(rows) ? rows.flatMap(hitOf) : [];
}

export function repeatTexts(
  hits: RepeatHit[],
  lines: IoLine[],
  mode: IoRequest['mode']
): string[] {
  return lines.flatMap((line) => {
    const times = hits
      .filter(
        ({ skuId, quantity }) =>
          skuId === line.skuId && quantity === line.quantity
      )
      .map(({ occurredAt }) => Date.parse(occurredAt));

    if (times.length === 0) return [];

    const minutes = Math.floor((Date.now() - Math.max(...times)) / MINUTE);
    const when = minutes < 1 ? '방금' : `${minutes}분 전에`;

    return [`${when} ${lineText([line])}가 ${ioName(mode)}됐어요.`];
  });
}
