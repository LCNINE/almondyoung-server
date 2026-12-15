export type PendingSendExtra = {
  orderId: string;
  key: string;
  kind: 'send_extra';
  at: number;
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function sendExtraStorageKey(orderId: string): string {
  return `cs-send-extra-outcome:${orderId}`;
}

export function parsePendingSendExtra(
  raw: string | null,
  orderId: string
): PendingSendExtra | null {
  if (!raw) return null;

  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null) return null;

    const item = value as Partial<PendingSendExtra>;
    if (
      item.orderId !== orderId ||
      item.kind !== 'send_extra' ||
      typeof item.key !== 'string' ||
      !UUID.test(item.key) ||
      typeof item.at !== 'number' ||
      !Number.isSafeInteger(item.at) ||
      item.at < 0
    )
      return null;

    return { orderId, key: item.key, kind: 'send_extra', at: item.at };
  } catch {
    return null;
  }
}
