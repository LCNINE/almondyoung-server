import { allocationReadsAgree, ConfirmedRow, fulfillmentOrderItemIdsOf, SettlePlan } from './allocation-settler';

describe('맞추기 차이에서 잠글 출고주문 항목', () => {
  it('바뀔 줄과 떠돌이가 붙은 줄의 항목을 중복 없이 정렬해 낸다', () => {
    const line = (lineId: string, fulfillmentOrderItemId: string) => ({
      lineId,
      shipmentId: 's',
      fulfillmentOrderItemId,
      skuId: 'k',
      warehouseId: 'w',
      fromQty: 1,
      toQty: 0,
      rows: [],
    });
    const plan: SettlePlan = {
      lines: [line('l1', 'item-c'), line('l2', 'item-a')],
      strays: [
        {
          reservationId: 'r',
          lineId: 'l3',
          shipmentId: 's2',
          fulfillmentOrderItemId: 'item-c',
          skuId: 'k',
          warehouseId: 'w',
          qty: 1,
        },
      ],
    };

    expect(fulfillmentOrderItemIdsOf(plan)).toEqual(['item-a', 'item-c']);
  });

  it('차이가 없으면 빈 목록이다', () => {
    expect(fulfillmentOrderItemIdsOf({ lines: [], strays: [] })).toEqual([]);
  });
});

describe('맞추기 계획 읽기가 한 상태를 봤는가 (문장 사이 찢김)', () => {
  const row = (id: string, quantity: number): ConfirmedRow => ({
    id,
    quantity,
    createdAt: new Date('2026-01-01T00:00:00Z'),
  });

  it('일관된 읽기 — 수요 줄마다 확정 행 합이 지금 배정과 같으면 일치한다(예약 없는 줄은 둘 다 없다)', () => {
    const current = new Map([['l1', 3]]);
    const rowsByLine = new Map([['l1', [row('r1', 3)]]]);

    expect(allocationReadsAgree(['l1', 'l2'], current, rowsByLine)).toBe(true);
  });

  it('지금 배정 읽기에서만 수요 줄 하나가 빠졌으면(그 사이 고정분이 됐다) 일치하지 않는다', () => {
    const rowsByLine = new Map([
      ['l1', [row('r1', 3)]],
      ['l2', [row('r2', 2)]],
    ]);

    expect(allocationReadsAgree(['l1', 'l2'], new Map([['l2', 2]]), rowsByLine)).toBe(false);
  });

  it('확정 행이 여럿인 줄 — 합이 지금 배정과 같으면 일치한다', () => {
    const rowsByLine = new Map([['l1', [row('r1', 2), row('r2', 1)]]]);

    expect(allocationReadsAgree(['l1'], new Map([['l1', 3]]), rowsByLine)).toBe(true);
  });

  it('확정 행이 여럿인 줄 — 합이 지금 배정과 다르면 일치하지 않는다', () => {
    const rowsByLine = new Map([['l1', [row('r1', 2), row('r2', 1)]]]);

    expect(allocationReadsAgree(['l1'], new Map([['l1', 2]]), rowsByLine)).toBe(false);
  });

  it('지금 배정 읽기에 수요 줄 읽기에 없던 줄이 있으면(그 사이 고정분에서 풀려 수요 줄이 됐다) 일치하지 않는다', () => {
    const rowsByLine = new Map([['l1', [row('r1', 3)]]]);

    expect(
      allocationReadsAgree(
        ['l1'],
        new Map([
          ['l1', 3],
          ['l9', 2],
        ]),
        rowsByLine,
      ),
    ).toBe(false);
  });
});
