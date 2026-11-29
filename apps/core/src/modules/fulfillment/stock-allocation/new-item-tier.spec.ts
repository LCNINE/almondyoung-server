import { tierForNewItem } from './new-item-tier';

describe('나중에 생긴 항목의 순위', () => {
  it('살아 있는 항목이 없으면 보통이다', () => {
    expect(tierForNewItem({ siblings: [] })).toBe('normal');
  });

  it('살아 있는 항목이 모두 같은 순위면 그 순위다 — 보류한 주문에 더한 항목은 보류다', () => {
    expect(tierForNewItem({ siblings: ['hold', 'hold'] })).toBe('hold');
  });

  it('순위가 섞여 있으면 보통이다', () => {
    expect(tierForNewItem({ siblings: ['hold', 'normal'] })).toBe('normal');
  });

  it('기존 항목을 대신해 생겼으면 그 항목의 순위를 물려받는다', () => {
    expect(tierForNewItem({ replaces: 'low', siblings: ['priority'] })).toBe('low');
  });
});
