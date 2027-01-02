import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '@/lib/api/client';
import {
  displayContactReason,
  type DisplayContactReason,
} from './contact-reason';

export interface CsCaseBrief {
  id: string;
  status: 'open' | 'pending' | 'closed';
  subject: string;
  description: string | null;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  contactReason: DisplayContactReason;
}

export async function getCsCaseBrief(id: string): Promise<CsCaseBrief> {
  const response = await client.get<unknown>(
    `${ALMONDYOUNG_API_BASE_URL}/cs-cases/${encodeURIComponent(id)}`
  );
  const value = response.data;
  if (typeof value !== 'object' || value === null) {
    throw new Error('CS 기록을 읽지 못했습니다.');
  }

  const row = value as Record<string, unknown>;
  if (
    row.id !== id ||
    typeof row.status !== 'string' ||
    !['open', 'pending', 'closed'].includes(row.status) ||
    typeof row.subject !== 'string' ||
    !['low', 'normal', 'high', 'urgent'].includes(String(row.priority)) ||
    (row.description !== null && typeof row.description !== 'string')
  ) {
    throw new Error('CS 기록을 읽지 못했습니다.');
  }

  return {
    id,
    status: row.status as CsCaseBrief['status'],
    subject: row.subject,
    description: row.description,
    priority: row.priority as CsCaseBrief['priority'],
    contactReason: displayContactReason(row.contactReason),
  };
}
