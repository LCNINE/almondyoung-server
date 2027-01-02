import type { AmendmentListItem } from '@/lib/api/domains/orders/sales-order-amendments.shape';
import { blockedDeltas, filterChanges } from './filter-changes';

function row(
  id: string,
  patch: Partial<AmendmentListItem> = {}
): AmendmentListItem {
  return {
    id,
    salesOrderId: `so-${id}`,
    origin: 'channel',
    status: 'pending',
    salesChannel: 'naver',
    channelOrderId: `2026121388${id}`,
    displayOrderNo: null,
    occurredAt: '2026-12-13T15:30:00.000Z',
    deltas: [
      {
        type: 'shipping_address_change',
        outcome: 'pending',
        blockers: [{ code: 'WAYBILL_ISSUED' }],
      },
    ],
    ...patch,
  };
}

describe('filterChanges', () => {
  const items = [
    row('1'),
    row('2', {
      salesChannel: 'coupang',
      occurredAt: '2026-12-13T14:59:00.000Z',
      deltas: [
        { type: 'quantity_correction', outcome: 'applied' },
        {
          type: 'amount_correction',
          outcome: 'pending',
          blockers: [{ code: 'OUT_OF_SCOPE' }],
        },
      ],
    }),
  ];
  const ids = (filter: Parameters<typeof filterChanges>[1]) =>
    filterChanges(items, filter).map((r) => r.id);

  it('조건이 없으면 그대로', () => {
    expect(ids({})).toEqual(['1', '2']);
  });

  it('판매채널·막힌 이유·주문번호 일부로 거른다', () => {
    expect(ids({ salesChannel: 'coupang' })).toEqual(['2']);
    expect(ids({ blocker: 'WAYBILL_ISSUED' })).toEqual(['1']);
    expect(ids({ orderNo: '881' })).toEqual(['1']);
  });

  it('변경 종류는 반영을 막은 델타만 본다', () => {
    expect(ids({ deltaType: 'quantity_correction' })).toEqual([]);
    expect(ids({ deltaType: 'amount_correction' })).toEqual(['2']);
  });

  it('날짜는 KST 달력일이다', () => {
    expect(ids({ from: '2026-12-14', to: '2026-12-14' })).toEqual(['1']);
    expect(ids({ to: '2026-12-13' })).toEqual(['2']);
  });
});

describe('blockedDeltas', () => {
  it('막힌 델타가 없는 옛 행은 전부를 보여 준다', () => {
    expect(
      blockedDeltas(row('3', { deltas: [{ type: 'add_product' }] }))
    ).toHaveLength(1);
  });
});
