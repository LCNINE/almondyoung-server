export type PendingCancel = {
  version: 1;
  orderId: string;
  key: string;
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const STORAGE_PREFIX = 'cs-cancel-outcome:';

export function pendingCancelStorageKey(orderId: string): string {
  return `${STORAGE_PREFIX}${orderId}`;
}

export function parsePendingCancel(
  raw: string | null,
  orderId: string
): PendingCancel | null {
  if (!raw) return null;

  try {
    const value: unknown = JSON.parse(raw);

    if (typeof value !== 'object' || value === null) return null;
    const pending = value as Partial<PendingCancel>;

    return pending.version === 1 &&
      pending.orderId === orderId &&
      typeof pending.key === 'string' &&
      UUID.test(pending.key)
      ? { version: 1, orderId, key: pending.key }
      : null;
  } catch {
    return null;
  }
}
