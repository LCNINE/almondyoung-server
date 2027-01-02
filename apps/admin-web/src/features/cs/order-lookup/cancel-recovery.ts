export type CancelReason =
  | 'CUSTOMER_REQUEST'
  | 'OUT_OF_STOCK'
  | 'ADMIN_REQUEST'
  | 'OTHER';

export type CancelApplyBody = {
  salesOrderId: string;
  edit: {
    kind: 'cancel';
    cancelReason: CancelReason;
    lines: [{ salesOrderLineId: string; quantity: number }];
  };
  previewToken: string;
  reason: string;
  reasonCode: CancelReason;
};

export type PendingCancel = {
  orderId: string;
  key: string;
} & ({ version: 1 } | { version: 2; body: CancelApplyBody });

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const STORAGE_PREFIX = 'cs-cancel-outcome:';
const REASONS = [
  'CUSTOMER_REQUEST',
  'OUT_OF_STOCK',
  'ADMIN_REQUEST',
  'OTHER',
] as const;

function isCancelApplyBody(
  value: unknown,
  orderId: string
): value is CancelApplyBody {
  if (typeof value !== 'object' || value === null) return false;
  const body = value as Partial<CancelApplyBody>;
  const edit = body.edit;
  const line = edit?.lines?.[0];

  return (
    body.salesOrderId === orderId &&
    edit?.kind === 'cancel' &&
    REASONS.some((reason) => reason === edit.cancelReason) &&
    edit.lines.length === 1 &&
    line !== undefined &&
    typeof line.salesOrderLineId === 'string' &&
    UUID.test(line.salesOrderLineId) &&
    Number.isSafeInteger(line.quantity) &&
    line.quantity > 0 &&
    typeof body.previewToken === 'string' &&
    body.previewToken.length > 0 &&
    body.previewToken.length <= 64 &&
    typeof body.reason === 'string' &&
    body.reason.trim().length > 0 &&
    body.reason.length <= 480 &&
    body.reasonCode === edit.cancelReason
  );
}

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
    const pending = value as {
      version?: unknown;
      orderId?: unknown;
      key?: unknown;
      body?: unknown;
    };

    if (
      pending.orderId !== orderId ||
      typeof pending.key !== 'string' ||
      !UUID.test(pending.key)
    ) {
      return null;
    }

    if (pending.version === 1) return { version: 1, orderId, key: pending.key };
    if (pending.version !== 2 || !isCancelApplyBody(pending.body, orderId))
      return null;

    const { edit, previewToken, reason, reasonCode } = pending.body;

    return {
      version: 2,
      orderId,
      key: pending.key,
      body: {
        salesOrderId: orderId,
        edit: {
          kind: 'cancel',
          cancelReason: edit.cancelReason,
          lines: [
            {
              salesOrderLineId: edit.lines[0].salesOrderLineId,
              quantity: edit.lines[0].quantity,
            },
          ],
        },
        previewToken,
        reason,
        reasonCode,
      },
    };
  } catch {
    return null;
  }
}
