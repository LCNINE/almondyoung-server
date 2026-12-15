export type PendingLineComposition = {
  orderId: string;
  key: string;
  kind: 'line_composition';
  at: number;
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function lineCompositionStorageKey(orderId: string): string {
  return `cs-line-composition-outcome:${orderId}`;
}

export function serializePendingLineComposition(
  pending: PendingLineComposition
): string {
  return JSON.stringify({
    orderId: pending.orderId,
    key: pending.key,
    kind: pending.kind,
    at: pending.at,
  });
}

export function parsePendingLineComposition(
  raw: string | null,
  orderId: string
): PendingLineComposition | null {
  if (!raw) return null;

  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null) return null;

    const pending = value as Partial<PendingLineComposition>;
    if (
      pending.orderId !== orderId ||
      pending.kind !== 'line_composition' ||
      typeof pending.key !== 'string' ||
      !UUID.test(pending.key) ||
      typeof pending.at !== 'number' ||
      !Number.isSafeInteger(pending.at) ||
      pending.at < 0
    ) {
      return null;
    }

    return {
      orderId,
      key: pending.key,
      kind: 'line_composition',
      at: pending.at,
    };
  } catch {
    return null;
  }
}
