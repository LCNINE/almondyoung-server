import { BadRequestError } from '@app/shared';

const CURSOR_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const CURSOR_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type RelatedCursor = { at: string; id: string };

export function encodeRelatedCursor(at: string, id: string): string {
  return Buffer.from(JSON.stringify({ at, id }), 'utf8').toString('base64url');
}

export function decodeRelatedCursor(cursor: string): RelatedCursor {
  if (!/^[A-Za-z0-9_-]+$/.test(cursor) || cursor.length > 256) {
    throw new BadRequestError('커서가 올바르지 않습니다.');
  }

  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!value || typeof value !== 'object') throw new Error('Invalid cursor');

    const { at, id } = value as Record<string, unknown>;
    const millisecondTime = typeof at === 'string' ? `${at.slice(0, 23)}Z` : '';
    const parsed = new Date(millisecondTime);
    if (
      typeof at !== 'string' ||
      !CURSOR_AT.test(at) ||
      !Number.isFinite(parsed.getTime()) ||
      parsed.toISOString() !== millisecondTime
    ) {
      throw new Error('Invalid cursor timestamp');
    }
    if (typeof id !== 'string' || !CURSOR_ID.test(id)) throw new Error('Invalid cursor id');

    return { at, id };
  } catch {
    throw new BadRequestError('커서가 올바르지 않습니다.');
  }
}
