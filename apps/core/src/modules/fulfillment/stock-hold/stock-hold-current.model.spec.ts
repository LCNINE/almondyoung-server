import { allocate, type DemandLine } from '../stock-allocation/allocate';
import { isAllocationExcluded } from './stock-hold-current.reader';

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
