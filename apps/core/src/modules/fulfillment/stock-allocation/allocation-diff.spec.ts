import type { DemandLine } from './allocate';
import { AllocationDrift, diffAllocation, summarizeDrift } from './allocation-diff';
import type { AllocationInput } from './allocation-inputs.reader';

function line(overrides: Partial<DemandLine> & { lineId: string }): DemandLine {
  return {
    shipmentId: `box-${overrides.lineId}`,
    fulfillmentOrderItemId: `foi-${overrides.lineId}`,
    qty: 1,
    tier: 'normal',
    handedOver: false,
    discoveredAt: new Date('2026-01-01T00:00:00Z'),
    fillOrder: 0,
    ...overrides,
  };
}

function input(freeQty: number, lines: DemandLine[]): AllocationInput {
  return { warehouseId: 'wh', skuId: 'sku', onHand: freeQty, pinnedQty: 0, freeQty, lines, strays: [] };
}

function drift(key: string, shipmentId: string, currentQty: number, targetQty: number): AllocationDrift {
  return { warehouseId: 'wh', skuId: key, lineId: `${key}-${shipmentId}`, shipmentId, currentQty, targetQty };
}

describe('diffAllocation', () => {
  it('목표와 같은 줄은 내지 않고, 예약이 없는 줄의 지금 값은 0 이다', () => {
    const drifts = diffAllocation(
      input(3, [
        line({ lineId: 'a', qty: 2, discoveredAt: new Date('2026-01-01T00:00:00Z') }),
        line({ lineId: 'b', qty: 2, discoveredAt: new Date('2026-01-02T00:00:00Z') }),
      ]),
      new Map([['a', 2]]),
    );

    expect(drifts).toEqual([
      { warehouseId: 'wh', skuId: 'sku', lineId: 'b', shipmentId: 'box-b', currentQty: 0, targetQty: 1 },
    ]);
  });

  it('잃는 줄과 얻는 줄을 모두 줄 id 순으로 낸다', () => {
    const drifts = diffAllocation(
      input(2, [
        line({ lineId: 'b', qty: 2, discoveredAt: new Date('2026-01-01T00:00:00Z') }),
        line({ lineId: 'a', qty: 2, tier: 'priority', discoveredAt: new Date('2026-01-05T00:00:00Z') }),
      ]),
      new Map([['b', 2]]),
    );

    expect(drifts.map(({ lineId, currentQty, targetQty }) => ({ lineId, currentQty, targetQty }))).toEqual([
      { lineId: 'a', currentQty: 0, targetQty: 2 },
      { lineId: 'b', currentQty: 2, targetQty: 0 },
    ]);
  });

  it('나눌 재고가 음수면 예약을 쥔 줄이 전부 잃는 것으로 낸다', () => {
    const drifts = diffAllocation(input(-1, [line({ lineId: 'a', qty: 2 })]), new Map([['a', 2]]));

    expect(drifts).toMatchObject([{ lineId: 'a', currentQty: 2, targetQty: 0 }]);
  });
});

describe('summarizeDrift', () => {
  it('상자 단위로 세고 키당 상자 수의 최댓값을 준다', () => {
    const summary = summarizeDrift(9, [
      drift('k1', 's1', 2, 0),
      drift('k1', 's2', 0, 1),
      drift('k1', 's3', 0, 1),
      drift('k2', 's1', 1, 0),
      drift('k2', 's4', 0, 1),
    ]);

    expect(summary).toMatchObject({
      checkedKeys: 9,
      driftedKeys: 2,
      driftedLines: 5,
      shipmentsLosing: 1,
      shipmentsGaining: 3,
      maxShipmentsPerKey: 3,
      qtyLosing: 3,
      qtyGaining: 3,
      gainOnlyKeys: 0,
    });
    expect(summary.sample).toHaveLength(5);
  });

  it('잃는 줄 없이 얻기만 하는 키를 따로 센다 — 순서가 바뀐 것이 아니라 아직 안 잡힌 것이다', () => {
    const summary = summarizeDrift(2, [
      drift('k1', 's1', 0, 2),
      drift('k1', 's2', 1, 3),
      drift('k2', 's3', 2, 0),
      drift('k2', 's4', 0, 2),
    ]);

    expect(summary).toMatchObject({ driftedKeys: 2, gainOnlyKeys: 1, qtyGaining: 6, qtyLosing: 2 });
  });

  it('표본은 앞 20건만 싣는다', () => {
    const drifts = Array.from({ length: 25 }, (_, index) => drift('k', `s${index}`, 0, 1));

    expect(summarizeDrift(1, drifts).sample).toEqual(drifts.slice(0, 20));
  });

  it('떠돌이 예약 수를 그대로 싣는다', () => {
    expect(summarizeDrift(1, [], 3)).toMatchObject({ driftedLines: 0, strayReservations: 3 });
  });

  it('차이가 없으면 전부 0 이고 sample 은 빈 배열이다', () => {
    expect(summarizeDrift(7, [])).toEqual({
      checkedKeys: 7,
      driftedKeys: 0,
      driftedLines: 0,
      shipmentsLosing: 0,
      shipmentsGaining: 0,
      maxShipmentsPerKey: 0,
      qtyLosing: 0,
      qtyGaining: 0,
      gainOnlyKeys: 0,
      strayReservations: 0,
      sample: [],
    });
  });
});
