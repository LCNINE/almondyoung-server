export type PendingRecipient = {
  orderId: string;
  key: string;
  kind: 'recipient';
  at: number;
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function pendingRecipientStorageKey(orderId: string): string {
  return `cs-recipient-outcome:${orderId}`;
}

/** Explicit projection keeps the PII request body out of browser storage. */
export function serializePendingRecipient(pending: PendingRecipient): string {
  return JSON.stringify({
    orderId: pending.orderId,
    key: pending.key,
    kind: 'recipient',
    at: pending.at,
  });
}

export function parsePendingRecipient(
  raw: string | null,
  orderId: string
): PendingRecipient | null {
  if (!raw) return null;

  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null) return null;

    const pending = value as Partial<PendingRecipient>;
    if (
      pending.orderId !== orderId ||
      pending.kind !== 'recipient' ||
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
      kind: 'recipient',
      at: pending.at,
    };
  } catch {
    return null;
  }
}
