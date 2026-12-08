import {
  type OrderHistoryPreparation,
  preparationQuery,
  preparationText,
} from './preparation-condition';

describe('송장 출력 조건 문구', () => {
  it.each([
    [{ row: 'ready', count: 1234 }, '완전출고 상자 1,234장'],
    [{ row: 'all', count: 3, kind: 'apart' }, '별도인쇄건 전체 상자 3장'],
    [{ row: 'needs_info' }, '정보 부족 상자'],
  ] as const)('%j → %s', (input, text) => {
    expect(
      preparationText({ warehouseId: 'w', channels: [], holders: [], ...input })
    ).toBe(text);
  });

  it('고른 상자만 볼 때는 고른 장수를 적는다', () => {
    expect(
      preparationText({
        warehouseId: 'w',
        row: 'partial',
        count: 20,
        channels: [],
        holders: [],
        shipmentIds: ['s1'],
      })
    ).toBe('부분출고 상자 중 고른 1장');
  });
});

describe('송장 출력 조건 검색값', () => {
  const base: OrderHistoryPreparation = {
    warehouseId: 'w',
    row: 'ready',
    channels: [],
    holders: [],
  };

  it('고른 상자가 있을 때만 상자 id 를 보낸다', () => {
    expect(
      preparationQuery({ ...base, shipmentIds: ['s1', 's2'] })
        .preparationShipmentIds
    ).toEqual(['s1', 's2']);
    expect(
      preparationQuery({ ...base, shipmentIds: [] }).preparationShipmentIds
    ).toBeUndefined();
    expect(preparationQuery(base).preparationShipmentIds).toBeUndefined();
  });
});
