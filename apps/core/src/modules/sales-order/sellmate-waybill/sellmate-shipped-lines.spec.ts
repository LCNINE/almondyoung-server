import { sellmateShippedRefusal, uploadedWaybillsOf } from './sellmate-shipped-lines';

describe('uploadedWaybillsOf', () => {
  const line = { salesOrderLineId: 'a', productName: '아몬드', quantity: 1, remaining: 3 };

  it('is null without a waybill or without a bought line', () => {
    expect(uploadedWaybillsOf([line], [])).toBeNull();
    expect(uploadedWaybillsOf([], [{ id: 'w', items: [] }])).toBeNull();
  });

  it('splits the cancelled quantity into sent and unsent', () => {
    const sent = [{ id: 'w', items: [{ salesOrderLineId: 'a', quantity: 2 }] }];
    expect(uploadedWaybillsOf([line], sent)).toEqual({
      shippedLines: [],
      unsentLines: [{ productName: '아몬드', quantity: 1 }],
      unknownCount: 0,
    });
    expect(uploadedWaybillsOf([{ ...line, quantity: 3 }], sent)).toEqual({
      shippedLines: [{ productName: '아몬드', quantity: 2 }],
      unsentLines: [{ productName: '아몬드', quantity: 1 }],
      unknownCount: 0,
    });
  });

  it('adds the same line over waybills and never exceeds the cancelled quantity', () => {
    const sent = [
      { id: 'w1', items: [{ salesOrderLineId: 'a', quantity: 2 }] },
      { id: 'w2', items: [{ salesOrderLineId: 'a', quantity: 2 }] },
    ];
    expect(uploadedWaybillsOf([line], sent)).toEqual({
      shippedLines: [{ productName: '아몬드', quantity: 1 }],
      unsentLines: [],
      unknownCount: 0,
    });
  });

  it('counts waybills whose contents are unknown', () => {
    expect(uploadedWaybillsOf([line], [{ id: 'w', items: [] }])).toEqual({
      shippedLines: [],
      unsentLines: [{ productName: '아몬드', quantity: 1 }],
      unknownCount: 1,
    });
  });
});

describe('sellmateShippedRefusal', () => {
  const almond = { productName: '아몬드', quantity: 2 };
  const walnut = { productName: '호두', quantity: 1 };

  it('does not refuse when nothing in the cancel was sent', () => {
    expect(sellmateShippedRefusal(null, true)).toBeNull();
    expect(sellmateShippedRefusal({ shippedLines: [], unsentLines: [almond], unknownCount: 1 }, true)).toBeNull();
  });

  it('names what was sent, what can still be cancelled and who refunds', () => {
    const paid = sellmateShippedRefusal({ shippedLines: [almond], unsentLines: [walnut], unknownCount: 0 }, true);
    expect(paid).toContain('아몬드 2개');
    expect(paid).toContain('아직 안 나간 호두 1개');
    expect(paid).toContain('결제 상세');

    const manual = sellmateShippedRefusal({ shippedLines: [almond], unsentLines: [], unknownCount: 0 }, false);
    expect(manual).not.toContain('아직 안 나간');
    expect(manual).not.toContain('결제 상세');
    expect(manual).toContain('계좌');
  });
});
