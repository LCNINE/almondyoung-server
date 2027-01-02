import type {
  CustomerReturnView,
  CustomerReturnViewItem,
} from '@/lib/types/dto/customer-returns';
import {
  arrivalItems,
  editReceiveEntry,
  inspectionItems,
  receiveOutcome,
  startReceiveForm,
} from './receive-form';

const item = (
  id: string,
  expectedQty: number,
  arrivedQty = 0
): CustomerReturnViewItem => ({
  id,
  skuId: `sku-${id}`,
  skuName: `상품 ${id}`,
  skuCode: id,
  qtyPerUnit: 1,
  expectedQty,
  arrivedQty,
  acceptedQty: null,
  rejectedQty: null,
  heldQty: null,
});

const view = (
  items: CustomerReturnViewItem[],
  change: Partial<CustomerReturnView> = {}
) =>
  ({
    id: 'return-1',
    kind: 'return',
    status: 'arrived',
    exchangeReleasedAt: null,
    csResolution: null,
    lines: [{ id: 'line-1', items }],
    ...change,
  }) as CustomerReturnView;

const closedMissing = {
  csResolution: { missing: { memo: '분실', by: 'cs', at: '2026-12-28' } },
};

describe('반품 입고처리 칸', () => {
  it('남은 수량이 받은 수량에 미리 채워진다', () => {
    expect(startReceiveForm(view([item('a', 4, 2)]))).toEqual({
      a: { received: 2, rejected: 0, held: 0 },
    });
  });

  it('받은 수량은 남은 수량을 넘지 못한다', () => {
    const v = view([item('a', 4, 2)]);
    const form = editReceiveEntry(v, startReceiveForm(v), 'a', { received: 9 });

    expect(form.a.received).toBe(2);
  });

  it('불량과 보류의 합은 온 수량을 넘지 못한다', () => {
    const v = view([item('a', 4, 2)]);
    const rejected = editReceiveEntry(v, startReceiveForm(v), 'a', {
      rejected: 3,
    });

    expect(editReceiveEntry(v, rejected, 'a', { held: 5 }).a).toEqual({
      received: 2,
      rejected: 3,
      held: 1,
    });
    expect(
      editReceiveEntry(v, startReceiveForm(v), 'a', { rejected: 7 }).a.rejected
    ).toBe(4);
  });

  it('불량을 늘려도 보류를 밀어내지 않고, 함께 되살릴 때는 보류를 먼저 살린다', () => {
    const v = view([item('a', 2, 2)]);
    const held = editReceiveEntry(v, startReceiveForm(v), 'a', { held: 1 });

    expect(editReceiveEntry(v, held, 'a', { rejected: 2 }).a).toEqual({
      received: 0,
      rejected: 1,
      held: 1,
    });
    expect(
      editReceiveEntry(v, startReceiveForm(v), 'a', { rejected: 2, held: 1 }).a
    ).toEqual({ received: 0, rejected: 1, held: 1 });
  });

  it('이미 온 수량을 도착 요청에 함께 싣는다', () => {
    const v = view([item('a', 4, 2)]);

    expect(arrivalItems(v, startReceiveForm(v))).toEqual([
      { customerReturnItemId: 'a', quantity: 2, knownArrivedQty: 2 },
    ]);
  });

  it('하나라도 덜 오면 모든 불량과 보류가 0 이 된다', () => {
    const v = view([item('a', 2), item('b', 1)]);
    const marked = editReceiveEntry(v, startReceiveForm(v), 'b', {
      rejected: 1,
    });
    const form = editReceiveEntry(v, marked, 'a', { received: 1 });

    expect(form.b).toEqual({ received: 1, rejected: 0, held: 0 });
    expect(receiveOutcome(v, form)).toBe('short');
    expect(arrivalItems(v, form)).toEqual([
      { customerReturnItemId: 'a', quantity: 1, knownArrivedQty: 0 },
      { customerReturnItemId: 'b', quantity: 1, knownArrivedQty: 0 },
    ]);
  });

  it('새로 받은 것이 없고 덜 왔으면 none', () => {
    const v = view([item('a', 4, 2)]);
    const form = editReceiveEntry(v, startReceiveForm(v), 'a', { received: 0 });

    expect(receiveOutcome(v, form)).toBe('none');
  });

  it('모두 이미 도착했으면 도착은 보내지 않고 환불까지 간다', () => {
    const v = view([item('a', 2, 2)]);
    const form = startReceiveForm(v);

    expect(arrivalItems(v, form)).toEqual([]);
    expect(receiveOutcome(v, form)).toBe('refund');
    expect(inspectionItems(v, form)).toEqual([
      { customerReturnItemId: 'a', accepted: 2, rejected: 0, held: 0 },
    ]);
  });

  it('미도착으로 닫은 반품은 도착한 수량만으로 검수한다', () => {
    const v = view([item('a', 4, 2), item('b', 1, 0)], closedMissing);
    const form = editReceiveEntry(v, startReceiveForm(v), 'a', { rejected: 3 });

    expect(receiveOutcome(v, form)).toBe('refund');
    expect(arrivalItems(v, form)).toEqual([]);
    expect(inspectionItems(v, form)).toEqual([
      { customerReturnItemId: 'a', accepted: 0, rejected: 2, held: 0 },
      { customerReturnItemId: 'b', accepted: 0, rejected: 0, held: 0 },
    ]);
  });

  it('보류가 있으면 held, 교환은 교환품을 이미 보냈는지로 갈린다', () => {
    const v = view([item('a', 2)]);
    const held = editReceiveEntry(v, startReceiveForm(v), 'a', { held: 1 });
    const exchange = view([item('a', 2)], { kind: 'exchange' });
    const released = view([item('a', 2)], {
      kind: 'exchange',
      exchangeReleasedAt: '2026-12-28T00:00:00.000Z',
    });

    expect(receiveOutcome(v, held)).toBe('held');
    expect(receiveOutcome(exchange, startReceiveForm(exchange))).toBe(
      'exchange'
    );
    expect(receiveOutcome(released, startReceiveForm(released))).toBe(
      'exchange_released'
    );
    expect(receiveOutcome(released, held)).toBe('held');
  });
});
