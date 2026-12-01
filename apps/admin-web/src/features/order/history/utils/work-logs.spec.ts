import type { SalesOrderShipmentOperationDto } from '@/lib/types/dto/orders';
import { filterWorkLogs, workLogsOf } from './work-logs';

const operation = (id: string, createdAt: string) =>
  ({
    operationId: id,
    type: 'split',
    status: 'completed',
    shipmentIds: ['box-1'],
    fulfillmentOrderId: 'fo',
    otherOrdersInBox: false,
    reasonCode: null,
    reason: null,
    requestChannel: null,
    note: null,
    operatorId: 'op',
    createdAt,
    completedAt: null,
  }) as SalesOrderShipmentOperationDto;

const logs = workLogsOf({
  orderDate: '2026-12-01T00:00:00Z',
  timeline: [],
  operations: [
    operation('b', '2026-12-03T00:00:00Z'),
    operation('a', '2026-12-02T00:00:00Z'),
  ],
  amendments: [],
  operatorName: (id) => (id === 'op' ? '작업자' : ''),
});

describe('작업 기록', () => {
  it('주문 접수부터 시간 순으로 놓고 상자 주소와 작업자를 싣는다', () => {
    expect(logs.map((l) => l.key)).toEqual(['entered', 'a', 'b']);
    expect(logs[1]).toMatchObject({
      operator: '작업자',
      boxes: [{ id: 'box-1', href: '/order/fulfillments/fo?shipmentId=box-1' }],
    });
  });

  it('기간으로 거르고 최근 것부터 개수를 자른다', () => {
    expect(
      filterWorkLogs(logs, { limit: 1, from: '', to: '' }).map((l) => l.key)
    ).toEqual(['b']);
    expect(
      filterWorkLogs(logs, {
        limit: 500,
        from: '2026-12-02',
        to: '2026-12-02',
      }).map((l) => l.key)
    ).toEqual(['a']);
  });
});
