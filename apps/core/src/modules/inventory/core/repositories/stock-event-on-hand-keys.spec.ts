import { addsOnHand, onHandChangesOf, onHandKeysOf } from './stock-event-on-hand-keys';

const SKU = 'sku-1';
const W1 = 'wh-1';
const W2 = 'wh-2';

type Side = { warehouseId: string | null; state: 'ON_HAND' | 'IN_TRANSFER' | 'RETURNED' | 'DEFECTIVE' | null };
const none: Side = { warehouseId: null, state: null };

function event(from: Side, to: Side) {
  return {
    skuId: SKU,
    fromWarehouseId: from.warehouseId,
    fromState: from.state,
    toWarehouseId: to.warehouseId,
    toState: to.state,
  };
}

describe('onHandKeysOf — 그 이벤트로 창고의 ON_HAND 합이 바뀌는 (창고, SKU)', () => {
  it('onHandKeysOf: RECEIVE 는 도착 창고, 창고 간 이동은 두 창고, 같은 창고 MOVE 는 없음', () => {
    expect(onHandKeysOf(event(none, { warehouseId: W1, state: 'ON_HAND' }))).toEqual([{ warehouseId: W1, skuId: SKU }]);
    expect(onHandKeysOf(event({ warehouseId: W1, state: 'ON_HAND' }, { warehouseId: W2, state: 'ON_HAND' }))).toEqual([
      { warehouseId: W1, skuId: SKU },
      { warehouseId: W2, skuId: SKU },
    ]);
    expect(onHandKeysOf(event({ warehouseId: W1, state: 'ON_HAND' }, { warehouseId: W1, state: 'ON_HAND' }))).toEqual(
      [],
    );
  });

  it('ON_HAND 에서 빠지는 쪽만 센다 — 출고·폐기·이송 출발·불량 전환', () => {
    // SHIP·ADJUST_DOWN·SCRAP: ON_HAND → 없음
    expect(onHandKeysOf(event({ warehouseId: W1, state: 'ON_HAND' }, none))).toEqual([{ warehouseId: W1, skuId: SKU }]);
    // 창고 간 이송 출발: 같은 창고 안에서 ON_HAND → IN_TRANSFER
    expect(
      onHandKeysOf(event({ warehouseId: W1, state: 'ON_HAND' }, { warehouseId: W1, state: 'IN_TRANSFER' })),
    ).toEqual([{ warehouseId: W1, skuId: SKU }]);
    // 같은 위치에서 불량으로
    expect(onHandKeysOf(event({ warehouseId: W1, state: 'ON_HAND' }, { warehouseId: W1, state: 'DEFECTIVE' }))).toEqual(
      [{ warehouseId: W1, skuId: SKU }],
    );
  });

  it('ON_HAND 가 아닌 쪽은 세지 않는다 — 이송 도착은 도착 창고만, 반품 입고·불합격은 없음', () => {
    expect(
      onHandKeysOf(event({ warehouseId: W1, state: 'IN_TRANSFER' }, { warehouseId: W2, state: 'ON_HAND' })),
    ).toEqual([{ warehouseId: W2, skuId: SKU }]);
    expect(onHandKeysOf(event(none, { warehouseId: W1, state: 'RETURNED' }))).toEqual([]);
    expect(
      onHandKeysOf(event({ warehouseId: W1, state: 'RETURNED' }, { warehouseId: W1, state: 'DEFECTIVE' })),
    ).toEqual([]);
    // 반품 검수 합격: RETURNED → ON_HAND
    expect(onHandKeysOf(event({ warehouseId: W1, state: 'RETURNED' }, { warehouseId: W1, state: 'ON_HAND' }))).toEqual([
      { warehouseId: W1, skuId: SKU },
    ]);
  });

  it('창고가 비어 있는 쪽은 세지 않는다', () => {
    expect(onHandKeysOf(event({ warehouseId: null, state: 'ON_HAND' }, none))).toEqual([]);
  });
});

describe('onHandChangesOf — 그 키의 ON_HAND 합이 얼마나 바뀌는가 (상자를 먼저 잠글 어림)', () => {
  const withQty = (from: Side, to: Side, quantity: number) => ({ ...event(from, to), quantity });

  it('빠지는 쪽은 −수량, 들어오는 쪽은 +수량, 같은 창고 안 이동은 없음', () => {
    expect(onHandChangesOf(withQty({ warehouseId: W1, state: 'ON_HAND' }, none, 3))).toEqual([
      { warehouseId: W1, skuId: SKU, delta: -3 },
    ]);
    expect(onHandChangesOf(withQty(none, { warehouseId: W1, state: 'ON_HAND' }, 2))).toEqual([
      { warehouseId: W1, skuId: SKU, delta: 2 },
    ]);
    expect(
      onHandChangesOf(withQty({ warehouseId: W1, state: 'ON_HAND' }, { warehouseId: W2, state: 'ON_HAND' }, 4)),
    ).toEqual([
      { warehouseId: W1, skuId: SKU, delta: -4 },
      { warehouseId: W2, skuId: SKU, delta: 4 },
    ]);
    expect(
      onHandChangesOf(withQty({ warehouseId: W1, state: 'ON_HAND' }, { warehouseId: W1, state: 'ON_HAND' }, 4)),
    ).toEqual([]);
  });

  it('키는 onHandKeysOf 와 같다 — ON_HAND 가 아닌 쪽·창고 없는 쪽은 세지 않는다', () => {
    const cases = [
      withQty({ warehouseId: W1, state: 'IN_TRANSFER' }, { warehouseId: W2, state: 'ON_HAND' }, 1),
      withQty(none, { warehouseId: W1, state: 'RETURNED' }, 1),
      withQty({ warehouseId: null, state: 'ON_HAND' }, none, 1),
      withQty({ warehouseId: W1, state: 'ON_HAND' }, { warehouseId: W1, state: 'DEFECTIVE' }, 1),
    ];
    for (const sides of cases) {
      expect(onHandChangesOf(sides).map(({ warehouseId, skuId }) => ({ warehouseId, skuId }))).toEqual(
        onHandKeysOf(sides),
      );
    }
  });
});

describe('addsOnHand — 판매 가능 수량 재계산에 재고가 들어왔다고 알릴 이벤트', () => {
  const onHand = (warehouseId: string): Side => ({ warehouseId, state: 'ON_HAND' });
  const moved = (from: Side, to: Side) => addsOnHand({ ...event(from, to), quantity: 3 });

  it('입고, 조정 증가, 반품 재입고, 다른 창고에서 옮겨 옴은 들어온 것이다', () => {
    expect(moved(none, onHand(W1))).toBe(true);
    expect(moved({ warehouseId: W1, state: 'RETURNED' }, onHand(W1))).toBe(true);
    expect(moved(onHand(W1), onHand(W2))).toBe(true);
  });

  it('출고, 폐기, 조정 감소, 같은 창고 안 자리 옮김, ON_HAND 가 아닌 곳으로 들어온 것은 아니다', () => {
    expect(moved(onHand(W1), none)).toBe(false);
    expect(moved(onHand(W1), { warehouseId: W1, state: 'DEFECTIVE' })).toBe(false);
    expect(moved(onHand(W1), onHand(W1))).toBe(false);
    expect(moved(none, { warehouseId: W1, state: 'IN_TRANSFER' })).toBe(false);
  });
});
