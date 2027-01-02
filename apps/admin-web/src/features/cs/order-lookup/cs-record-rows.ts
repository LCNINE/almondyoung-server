import {
  outcomeLabel,
  type OrderContact,
} from '@/lib/api/domains/orders/order-cs.shape';
import type { CsRecord } from '@/lib/api/domains/orders/order-work-view.client';
import type { SalesOrderBusinessTimelineItemDto } from '@/lib/types/dto/orders';
import { CS_TYPE_LABEL } from '@/features/order/history/utils/cs-lines';
import { linkedCsCaseIds } from './linked-cs-cases';

export type CsRecordRow = {
  key: string;
  kind: 'contact' | 'work' | 'case';
  label: string;
  at: string | null;
  contact?: OrderContact;
  work?: CsRecord;
  caseId?: string;
};

const validAt = (at: string): string | null =>
  Number.isFinite(new Date(at).getTime()) ? at : null;

export function csRecordRows({
  orderId,
  contacts,
  workRecords,
  timeline,
}: {
  orderId: string;
  contacts: readonly OrderContact[] | undefined;
  workRecords: readonly CsRecord[] | undefined;
  timeline: readonly SalesOrderBusinessTimelineItemDto[] | undefined;
}): CsRecordRow[] {
  const rows: CsRecordRow[] = [];
  const contactIds = new Set(contacts?.map((contact) => contact.id) ?? []);

  for (const contact of contacts ?? []) {
    rows.push({
      key: `contact:${contact.id}`,
      kind: 'contact',
      label: outcomeLabel(contact.outcome),
      at: validAt(contact.at),
      contact,
    });
  }

  for (const work of workRecords ?? []) {
    if (
      work.key.startsWith('contact:') &&
      contactIds.has(work.key.slice('contact:'.length))
    ) {
      continue;
    }

    rows.push({
      key: work.key,
      kind: 'work',
      label: CS_TYPE_LABEL[work.type] ?? '유형 확인 필요',
      at: validAt(work.at),
      work,
    });
  }

  for (const caseId of linkedCsCaseIds(orderId, timeline)) {
    const link = timeline?.find((item) =>
      item.source.type === 'sales_order' && item.source.id === orderId
        ? item.target.type === 'cs_case' && item.target.id === caseId
        : item.target.type === 'sales_order' &&
          item.target.id === orderId &&
          item.source.type === 'cs_case' &&
          item.source.id === caseId
    );

    if (!link) continue;

    rows.push({
      key: `case:${caseId}`,
      kind: 'case',
      label:
        link.relationName === 'opened_for_sales_order'
          ? '상담 접수'
          : 'CS 건 연결',
      at: validAt(link.occurredAt),
      caseId,
    });
  }

  const byKey = new Map(rows.map((row) => [row.key, row]));

  return [...byKey.values()].sort((a, b) => {
    if (a.at === null) return b.at === null ? a.key.localeCompare(b.key) : 1;
    if (b.at === null) return -1;

    return (
      new Date(b.at).getTime() - new Date(a.at).getTime() ||
      a.key.localeCompare(b.key)
    );
  });
}
