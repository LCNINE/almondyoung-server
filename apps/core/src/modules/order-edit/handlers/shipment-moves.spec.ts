import type { ShipmentLineView } from '../order-edit-target.reader';
import { moveRefusal } from './shipment-moves';

const ORDER = 'order-1';
const line = (id: string, qty: number, salesOrderId: string | null = ORDER): ShipmentLineView => ({
  id,
  fulfillmentOrderItemId: `item-${id}`,
  salesOrderId,
  skuId: `sku-${id}`,
  qty,
  reservedQty: 0,
  lineVersion: 1,
});
const DIRECT = { supplierBox: false };

describe('moveRefusal', () => {
  it('refuses the same line twice', () => {
    const refusal = moveRefusal(
      [line('a', 3), line('b', 2)],
      ORDER,
      [
        { shipmentLineId: 'a', qty: 1 },
        { shipmentLineId: 'a', qty: 1 },
      ],
      DIRECT,
    );
    expect(refusal).toEqual({ code: 'ORDER_EDIT_BLOCKED', message: '같은 줄을 두 번 골랐습니다' });
  });

  it('refuses a line that is not in the box', () => {
    const refusal = moveRefusal([line('a', 3)], ORDER, [{ shipmentLineId: 'zzz', qty: 1 }], DIRECT);
    expect(refusal?.code).toBe('ORDER_EDIT_TARGET_NOT_IN_ORDER');
  });

  it('refuses a line of another order or of no order', () => {
    const lines = [line('a', 3), line('b', 2, 'order-2'), line('c', 2, null)];
    for (const id of ['b', 'c']) {
      const refusal = moveRefusal(lines, ORDER, [{ shipmentLineId: id, qty: 1 }], DIRECT);
      expect(refusal?.code).toBe('ORDER_EDIT_TARGET_NOT_IN_ORDER');
    }
  });

  it('refuses moving more than the line holds', () => {
    const refusal = moveRefusal([line('a', 3), line('b', 1)], ORDER, [{ shipmentLineId: 'a', qty: 4 }], DIRECT);
    expect(refusal).toEqual({ code: 'ORDER_EDIT_BLOCKED', message: '3개보다 많이 옮길 수 없습니다' });
  });

  it('refuses a partial move of a supplier box', () => {
    const refusal = moveRefusal([line('a', 3), line('b', 1)], ORDER, [{ shipmentLineId: 'a', qty: 1 }], {
      supplierBox: true,
    });
    expect(refusal).toEqual({ code: 'ORDER_EDIT_BLOCKED', message: '입점사 상자는 줄째로만 나눌 수 있습니다' });
  });

  it('refuses moving everything and counts lines of other orders in the box total', () => {
    const all = moveRefusal([line('a', 3)], ORDER, [{ shipmentLineId: 'a', qty: 3 }], DIRECT);
    expect(all).toEqual({
      code: 'ORDER_EDIT_NOTHING_TO_CHANGE',
      message: '상자에 남는 것이 없습니다 — 나누지 않아도 됩니다',
    });
    const withForeign = moveRefusal(
      [line('a', 3), line('b', 1, 'order-2')],
      ORDER,
      [{ shipmentLineId: 'a', qty: 3 }],
      DIRECT,
    );
    expect(withForeign).toBeNull();
  });

  it('accepts a partial move that leaves stock in the box', () => {
    expect(moveRefusal([line('a', 3)], ORDER, [{ shipmentLineId: 'a', qty: 2 }], DIRECT)).toBeNull();
  });
});
