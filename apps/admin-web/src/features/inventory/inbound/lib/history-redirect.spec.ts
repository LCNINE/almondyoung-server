import { historyRedirect } from './history-redirect';

describe('옛 입고 이력 주소', () => {
  it('입고 이력 탭이 아니면 옮기지 않는다', () => {
    expect(historyRedirect({})).toBeNull();
    expect(historyRedirect({ tab: 'pending', receiptId: 'r-1' })).toBeNull();
  });

  it('창고·입고·줄을 이어 입출고 목록으로 보낸다', () => {
    expect(
      historyRedirect({
        tab: 'history',
        warehouseId: 'w-1',
        receiptId: 'r-1',
        lineId: 'l-1',
      })
    ).toBe('/inventory/status/events?warehouseId=w-1&receiptId=r-1&lineId=l-1');
  });

  it('다른 값은 버린다', () => {
    expect(historyRedirect({ tab: 'history', page: '3', status: 'all' })).toBe(
      '/inventory/status/events'
    );
    expect(
      historyRedirect({
        tab: ['history', 'pending'],
        warehouseId: ['w-1', 'w-2'],
        receiptId: '',
        lineId: undefined,
      })
    ).toBe('/inventory/status/events?warehouseId=w-1');
  });
});
