import type { OrderContact } from '@/lib/api/domains/orders/order-cs.shape';
import type { CsRecord } from '@/lib/api/domains/orders/order-work-view.client';
import type { SalesOrderBusinessTimelineItemDto } from '@/lib/types/dto/orders';
import { csRecordRows } from './cs-record-rows';

const contact = (id: string, at: string): OrderContact => ({
  id,
  at,
  authorId: 'operator-a',
  outcome: 'reached',
  body: '연락 내용',
  followUpOn: null,
});

const work = (key: string, at: string): CsRecord => ({
  key,
  at,
  actorId: null,
  type: 'consult',
  done: true,
  salesOrderLineId: null,
  shipmentIds: null,
});

const link = (
  id: string,
  relationName: string
): SalesOrderBusinessTimelineItemDto => ({
  id: `link-${id}`,
  relationName,
  direction: 'inbound',
  source: { type: 'cs_case', id, externalRef: null },
  target: { type: 'sales_order', id: 'order-a', externalRef: null },
  linkedEntity: { type: 'cs_case', id, externalRef: null },
  metadata: {},
  occurredAt: '2026-12-24T02:00:00.000Z',
  createdAt: '2026-12-24T02:00:00.000Z',
});

it('연락 본문과 처리 기록의 같은 id를 한 줄로 합친다', () => {
  const rows = csRecordRows({
    orderId: 'order-a',
    contacts: [contact('contact-a', '2026-12-24T01:00:00.000Z')],
    workRecords: [work('contact:contact-a', '2026-12-24T01:00:00.000Z')],
    timeline: [],
  });

  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ kind: 'contact', key: 'contact:contact-a' });
});

it('연락 조회가 실패하거나 권한이 없으면 처리 기록의 연락 줄을 남긴다', () => {
  const rows = csRecordRows({
    orderId: 'order-a',
    contacts: undefined,
    workRecords: [work('contact:contact-a', '2026-12-24T01:00:00.000Z')],
    timeline: [],
  });

  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ kind: 'work', key: 'contact:contact-a' });
});

it('직접 연결된 CS 건만 싣고 접수와 일반 연결을 구별한다', () => {
  const rows = csRecordRows({
    orderId: 'order-a',
    contacts: [],
    workRecords: [],
    timeline: [
      link('case-a', 'opened_for_sales_order'),
      link('case-b', 'related_to'),
    ],
  });

  expect(rows.map((row) => row.label)).toEqual(['상담 접수', 'CS 건 연결']);
});

it('잘못된 시각의 기록도 버리지 않고 마지막에 둔다', () => {
  const rows = csRecordRows({
    orderId: 'order-a',
    contacts: [contact('contact-a', 'invalid')],
    workRecords: [work('work-a', '2026-12-24T01:00:00.000Z')],
    timeline: [],
  });

  expect(rows.map((row) => row.key)).toEqual(['work-a', 'contact:contact-a']);
  expect(rows[1].at).toBeNull();
});
