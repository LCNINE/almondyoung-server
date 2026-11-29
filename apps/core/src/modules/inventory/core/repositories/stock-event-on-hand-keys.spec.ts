import { onHandKeysOf } from './stock-event-on-hand-keys';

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
