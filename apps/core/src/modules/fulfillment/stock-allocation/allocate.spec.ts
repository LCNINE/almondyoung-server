import { allocate, DemandLine } from './allocate';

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

describe('allocate — 재고 배정 순수 함수', () => {
  it('순위가 같으면 먼저 발견한 주문부터, 모자라면 부분 배정한다', () => {
    const result = allocate(4, [
      line({ lineId: 'b', qty: 3, discoveredAt: new Date('2026-01-02T00:00:00Z') }),
      line({ lineId: 'a', qty: 3, discoveredAt: new Date('2026-01-01T00:00:00Z') }),
    ]);
    expect(Object.fromEntries(result)).toEqual({ a: 3, b: 1 });
  });

  it('우선 → 보통 → 후순위 순이고 보류는 재고가 남아도 0 이다', () => {
    const at = (d: string) => new Date(`2026-01-${d}T00:00:00Z`);
    const result = allocate(10, [
      line({ lineId: 'hold', qty: 2, tier: 'hold', discoveredAt: at('01') }),
      line({ lineId: 'low', qty: 2, tier: 'low', discoveredAt: at('01') }),
      line({ lineId: 'normal', qty: 2, tier: 'normal', discoveredAt: at('02') }),
      line({ lineId: 'priority', qty: 2, tier: 'priority', discoveredAt: at('03') }),
    ]);
    expect(Object.fromEntries(result)).toEqual({ priority: 2, normal: 2, low: 2, hold: 0 });
  });

  it('재고가 모자라면 후순위가 먼저 잃는다', () => {
    const result = allocate(3, [
      line({ lineId: 'low', qty: 2, tier: 'low' }),
      line({ lineId: 'normal', qty: 2, tier: 'normal', discoveredAt: new Date('2026-01-09T00:00:00Z') }),
    ]);
    expect(Object.fromEntries(result)).toEqual({ normal: 2, low: 1 });
  });

  it('엄격하다 — 늦게 온 우선 줄이 먼저 온 보통 줄의 몫을 가져간다', () => {
    const result = allocate(2, [
      line({ lineId: 'early-normal', qty: 2, discoveredAt: new Date('2026-01-01T00:00:00Z') }),
      line({ lineId: 'late-priority', qty: 2, tier: 'priority', discoveredAt: new Date('2026-01-05T00:00:00Z') }),
    ]);
    expect(Object.fromEntries(result)).toEqual({ 'late-priority': 2, 'early-normal': 0 });
  });

  it('셀메이트에 넘긴 줄은 순위와 상관없이 맨 앞이고 그 안에서는 발견 순이다', () => {
    const result = allocate(3, [
      line({ lineId: 'priority', qty: 2, tier: 'priority' }),
      line({
        lineId: 'handed-low',
        qty: 2,
        tier: 'low',
        handedOver: true,
        discoveredAt: new Date('2026-02-01T00:00:00Z'),
      }),
      line({
        lineId: 'handed-hold',
        qty: 1,
        tier: 'hold',
        handedOver: true,
        discoveredAt: new Date('2026-01-01T00:00:00Z'),
      }),
    ]);
    expect(Object.fromEntries(result)).toEqual({ 'handed-hold': 1, 'handed-low': 2, priority: 0 });
  });

  it('같은 항목의 줄은 fillOrder 가 작은 쪽이 먼저 받는다', () => {
    const result = allocate(3, [
      line({ lineId: 'a-second', fulfillmentOrderItemId: 'foi', qty: 2, fillOrder: 1 }),
      line({ lineId: 'z-first', fulfillmentOrderItemId: 'foi', qty: 3, fillOrder: 0 }),
    ]);
    expect(Object.fromEntries(result)).toEqual({ 'z-first': 3, 'a-second': 0 });
  });

  it('나눌 재고가 음수여도 던지지 않고 전부 0 이다', () => {
    expect(Object.fromEntries(allocate(-5, [line({ lineId: 'a', qty: 2 })]))).toEqual({ a: 0 });
  });

  it('입력 순서가 달라도 결과가 같다(모든 키가 같으면 줄 id 순)', () => {
    const lines = ['c', 'a', 'b'].map((lineId) => line({ lineId, fulfillmentOrderItemId: 'same' }));
    expect(Object.fromEntries(allocate(2, lines))).toEqual({ a: 1, b: 1, c: 0 });
    expect(Object.fromEntries(allocate(2, [...lines].reverse()))).toEqual({ a: 1, b: 1, c: 0 });
  });

  it('입력 배열을 바꾸지 않는다', () => {
    const lines = [line({ lineId: 'b' }), line({ lineId: 'a' })];
    allocate(1, lines);
    expect(lines.map((l) => l.lineId)).toEqual(['b', 'a']);
  });
});
