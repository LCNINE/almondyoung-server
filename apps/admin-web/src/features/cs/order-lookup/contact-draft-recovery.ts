import type { ContactDraft } from '@/features/order/stall-board/cs/cs-drafts';
import { ownCsDraftStorage, writableCsDraftStorage } from './cs-draft-owner';

const PREFIX = 'cs-contact:';

function key(userId: string, orderId: string): string {
  return `${PREFIX}${userId}:${orderId}`;
}

export function loadContactDraft(
  userId: string,
  orderId: string
): ContactDraft | null {
  try {
    const raw = ownCsDraftStorage(userId)?.getItem(key(userId, orderId));
    if (!raw) return null;

    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return null;
    }

    const row = value as Record<string, unknown>;
    if (
      typeof row.requestId !== 'string' ||
      (row.outcome !== null &&
        row.outcome !== 'reached' &&
        row.outcome !== 'no_answer' &&
        row.outcome !== 'messaged') ||
      typeof row.body !== 'string' ||
      typeof row.followUpOn !== 'string' ||
      (row.outcomeUnknown !== undefined &&
        typeof row.outcomeUnknown !== 'boolean')
    ) {
      return null;
    }

    const sent = row.sent;
    if (row.outcomeUnknown && !validSent(sent)) return null;

    return {
      requestId: row.requestId,
      outcome: row.outcome,
      body: row.body,
      followUpOn: row.followUpOn,
      outcomeUnknown: row.outcomeUnknown === true,
      ...(validSent(sent) ? { sent } : {}),
      keepRequestId: row.keepRequestId === true,
      uncertainConflict: row.uncertainConflict === true,
    };
  } catch {
    return null;
  }
}

function validSent(value: unknown): value is NonNullable<ContactDraft['sent']> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const row = value as Record<string, unknown>;
  return (
    (row.outcome === 'reached' ||
      row.outcome === 'no_answer' ||
      row.outcome === 'messaged') &&
    typeof row.body === 'string' &&
    (row.followUpOn === null || typeof row.followUpOn === 'string')
  );
}

export function saveContactDraft(
  userId: string,
  orderId: string,
  draft: ContactDraft
): boolean {
  try {
    const storage = writableCsDraftStorage(userId);
    if (!storage) return false;
    storage.setItem(key(userId, orderId), JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

export function clearContactDraft(userId: string, orderId: string): void {
  try {
    writableCsDraftStorage(userId)?.removeItem(key(userId, orderId));
  } catch {
    // 저장소 오류는 현재 화면의 복구를 막지 않는다.
  }
}
