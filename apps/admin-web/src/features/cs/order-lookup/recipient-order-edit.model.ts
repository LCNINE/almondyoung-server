import type {
  RecipientAddressInput,
  RecipientEditApplyRequest,
  RecipientEditPreviewResponse,
  RecipientOrderEdit,
} from '@/lib/api/domains/orders/order-edit.client';
import { parseServerError } from '@/lib/api/server-error';

export type RecipientEditFailure =
  | 'stale'
  | 'in_progress'
  | 'mismatch'
  | 'refused'
  | 'uncertain'
  | 'other';

export function classifyRecipientEditFailure(
  error: unknown
): RecipientEditFailure {
  const parsed = parseServerError(error);

  if (parsed.status === 409) {
    if (parsed.code === 'ORDER_EDIT_PREVIEW_STALE') return 'stale';
    if (parsed.code === 'ORDER_EDIT_IN_PROGRESS') return 'in_progress';
    if (parsed.code === 'FULFILLMENT_COMMAND_IN_PROGRESS') return 'uncertain';
    if (parsed.code === 'FULFILLMENT_IDEMPOTENCY_MISMATCH') return 'mismatch';
    return 'refused';
  }

  if (parsed.status === null || parsed.status >= 500) return 'uncertain';
  return 'other';
}

export function recipientEditOf(form: {
  mode: 'address' | 'password';
  address: RecipientAddressInput;
  entrancePassword: string;
}): RecipientOrderEdit | null {
  if (form.mode === 'password') {
    const entrancePassword = form.entrancePassword.trim();
    return entrancePassword ? { kind: 'recipient', entrancePassword } : null;
  }

  const recipientName = form.address.recipientName.trim();
  const phone = form.address.phone.trim();
  const postalCode = form.address.postalCode.trim();
  const roadAddress = form.address.roadAddress.trim();
  const detailAddress = form.address.detailAddress.trim();
  const deliveryNote = form.address.deliveryNote?.trim();

  if (!recipientName || !phone || !postalCode || !roadAddress || !detailAddress)
    return null;

  return {
    kind: 'recipient',
    recipientSnapshot: {
      recipientName,
      phone,
      postalCode,
      roadAddress,
      detailAddress,
      ...(deliveryNote ? { deliveryNote } : {}),
    },
    ...(form.entrancePassword.trim()
      ? { entrancePassword: form.entrancePassword.trim() }
      : {}),
  };
}

export function applyRequestOf(
  salesOrderId: string,
  edit: RecipientOrderEdit,
  preview: RecipientEditPreviewResponse,
  reason: string
): RecipientEditApplyRequest | null {
  if (!preview.allowed || !preview.token || !reason.trim()) return null;

  return {
    salesOrderId,
    edit,
    previewToken: preview.token,
    reason: reason.trim(),
    requestChannel: 'admin-web-cs',
  };
}
