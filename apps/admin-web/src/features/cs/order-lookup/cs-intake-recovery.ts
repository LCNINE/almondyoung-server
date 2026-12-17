import { isCsContactReason, type CsContactReason } from './contact-reason';

export interface CsIntakeDraft {
  userId: string;
  orderId: string;
  intakeId: string;
  subject: string;
  description: string;
  initialStatus: 'open' | 'closed' | null;
  priority: 'normal' | 'high';
  contactReason?: CsContactReason | null;
  createdAt: number;
  outcomeUnknown: boolean;
}

const PREFIX = 'cs-intake:';
const OWNER_KEY = 'cs-intake-owner';

function key(userId: string, orderId: string): string {
  return `${PREFIX}${userId}:${orderId}`;
}

function ownStorage(userId: string): Storage | null {
  try {
    const storage = window.sessionStorage;
    const owner = storage.getItem(OWNER_KEY);

    if (owner && owner !== userId) {
      for (let index = storage.length - 1; index >= 0; index -= 1) {
        const existing = storage.key(index);
        if (existing?.startsWith(PREFIX)) storage.removeItem(existing);
      }
    }

    storage.setItem(OWNER_KEY, userId);
    return storage;
  } catch {
    return null;
  }
}

function writableStorage(userId: string): Storage | null {
  try {
    const storage = window.sessionStorage;
    const owner = storage.getItem(OWNER_KEY);
    if (owner && owner !== userId) return null;
    if (!owner) storage.setItem(OWNER_KEY, userId);
    return storage;
  } catch {
    return null;
  }
}

export function loadCsIntakeDraft(
  userId: string,
  orderId: string
): CsIntakeDraft | null {
  try {
    const raw = ownStorage(userId)?.getItem(key(userId, orderId));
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
      (row.contactReason !== undefined &&
        row.contactReason !== null &&
        !isCsContactReason(row.contactReason)) ||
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
        : { contactReason: row.contactReason as CsContactReason | null }),
      createdAt: row.createdAt,
      outcomeUnknown: row.outcomeUnknown,
    };
  } catch {
    return null;
  }
}

export function saveCsIntakeDraft(draft: CsIntakeDraft): boolean {
  try {
    const storage = writableStorage(draft.userId);
    if (!storage) return false;
    storage.setItem(key(draft.userId, draft.orderId), JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

export function clearCsIntakeDraft(userId: string, orderId: string): void {
  try {
    writableStorage(userId)?.removeItem(key(userId, orderId));
  } catch {
    // A blocked sessionStorage cannot block the current form.
  }
}
