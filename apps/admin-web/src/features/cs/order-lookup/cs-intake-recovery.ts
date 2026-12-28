import { ownCsDraftStorage, writableCsDraftStorage } from './cs-draft-owner';

export interface CsIntakeDraft {
  userId: string;
  orderId: string;
  intakeId: string;
  subject: string;
  description: string;
  initialStatus: 'open' | 'closed' | null;
  priority: 'normal' | 'high';
  /** 새 화면에서 모르는 값이어도 결과 불명 재시도의 원문은 보존한다. */
  contactReason?: string | null;
  createdAt: number;
  outcomeUnknown: boolean;
}

const PREFIX = 'cs-intake:';

function key(userId: string, orderId: string): string {
  return `${PREFIX}${userId}:${orderId}`;
}

export function loadCsIntakeDraft(
  userId: string,
  orderId: string
): CsIntakeDraft | null {
  try {
    const raw = ownCsDraftStorage(userId)?.getItem(key(userId, orderId));
    if (!raw) return null;

    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null) return null;
    const row = value as Record<string, unknown>;
    if (
      row.userId !== userId ||
      row.orderId !== orderId ||
      typeof row.intakeId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        row.intakeId
      ) ||
      typeof row.subject !== 'string' ||
      typeof row.description !== 'string' ||
      (row.initialStatus !== null &&
        row.initialStatus !== 'open' &&
        row.initialStatus !== 'closed') ||
      (row.priority !== 'normal' && row.priority !== 'high') ||
      typeof row.createdAt !== 'number' ||
      !Number.isFinite(row.createdAt) ||
      typeof row.outcomeUnknown !== 'boolean'
    ) {
      return null;
    }

    return {
      userId,
      orderId,
      intakeId: row.intakeId,
      subject: row.subject,
      description: row.description,
      initialStatus: row.initialStatus,
      priority: row.priority,
      ...(row.contactReason === undefined
        ? {}
        : {
            contactReason:
              typeof row.contactReason === 'string' ? row.contactReason : null,
          }),
      createdAt: row.createdAt,
      outcomeUnknown: row.outcomeUnknown,
    };
  } catch {
    return null;
  }
}

export function saveCsIntakeDraft(draft: CsIntakeDraft): boolean {
  try {
    const storage = writableCsDraftStorage(draft.userId);
    if (!storage) return false;
    storage.setItem(key(draft.userId, draft.orderId), JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

export function clearCsIntakeDraft(userId: string, orderId: string): void {
  try {
    writableCsDraftStorage(userId)?.removeItem(key(userId, orderId));
  } catch {
    // A blocked sessionStorage cannot block the current form.
  }
}
