import { allocate, type DemandLine } from '../stock-allocation/allocate';
import { isAllocationExcluded, toStockHoldCurrentOrder } from './stock-hold-current.reader';

const older = new Date('2026-01-01T00:00:00Z');
const newer = new Date('2026-01-02T00:00:00Z');

function line(id: string, tier: DemandLine['tier'], discoveredAt: Date): DemandLine {
  return {
    lineId: id,
    shipmentId: `shipment-${id}`,
    fulfillmentOrderItemId: `item-${id}`,
    qty: 1,
    tier,
    handedOver: false,
    discoveredAt,
    fillOrder: 0,
  };
}

describe('#1542를 현행 배정 모델로 이식할 때의 순번', () => {
  it('제외 전 우선 등급과 발견 시각을 복원하면 원래 우선 순번으로 돌아온다', () => {
    const target = line('target', 'priority', newer);
    const competitor = line('competitor', 'normal', older);

    expect(allocate(1, [target, competitor]).get(target.lineId)).toBe(1);
    expect(allocate(1, [{ ...target, tier: 'hold' }, competitor]).get(target.lineId)).toBe(0);
    expect(allocate(1, [{ ...target, tier: 'priority' }, competitor]).get(target.lineId)).toBe(1);
  });

  it('보통 등급을 복원하면 새 신청 시각이 아니라 원래 발견 시각으로 비교한다', () => {
    const target = line('target', 'normal', older);
    const competitor = line('competitor', 'normal', newer);

    expect(allocate(1, [{ ...target, tier: 'hold' }, competitor]).get(target.lineId)).toBe(0);
    expect(allocate(1, [target, competitor]).get(target.lineId)).toBe(1);
    expect(isAllocationExcluded(null)).toBe(false);
    expect(isAllocationExcluded('normal')).toBe(true);
    expect(isAllocationExcluded('hold')).toBe(true);
  });
});

describe('현재 보류 시각 응답', () => {
  const until = '2099-03-01T15:00:00.000Z';
  const setAt = '2026-12-02T00:00:00.000Z';

  it.each([
    ['Date', new Date(until), new Date(setAt)],
    ['문자열', until, setAt],
  ])('%s 입력을 같은 ISO 시각으로 내보낸다', (_, activeUntil, holdSetAt) => {
    expect(toStockHoldCurrentOrder({ id: 'order-1', activeUntil, holdSetAt })).toEqual({
      id: 'order-1',
      holdUntil: until,
      holdReason: null,
      holdSetAt: setAt,
    });
  });

  it('활성 보류가 없으면 시각을 모두 null로 내보낸다', () => {
    expect(toStockHoldCurrentOrder({ id: 'order-1', activeUntil: null, holdSetAt: setAt })).toEqual({
      id: 'order-1',
      holdUntil: null,
      holdReason: null,
      holdSetAt: null,
    });
  });
});
