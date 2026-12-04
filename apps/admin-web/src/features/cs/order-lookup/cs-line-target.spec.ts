import { csLineTarget } from './cs-line-target';

describe('CS 상품 줄 deep-link', () => {
  const lines = [
    { id: 'line-a', variantId: 'same-variant' },
    { id: 'line-b', variantId: 'same-variant' },
    { id: 'line-c', variantId: 'other-variant' },
  ];

  it('같은 상품이 두 줄이어도 정확한 판매주문 라인 ID 한 줄만 고른다', () => {
    expect(csLineTarget(lines, 'line-b')).toEqual({
      kind: 'line',
      lineId: 'line-b',
    });
  });

  it('라인 힌트가 없으면 주문 전체를 보여 주고, 다른 주문·옛 응답·중복 ID는 고르지 않는다', () => {
    expect(csLineTarget(lines, null)).toEqual({ kind: 'order' });
    expect(csLineTarget(lines, 'other-order-line')).toEqual({
      kind: 'unmatched',
    });
    expect(csLineTarget([{ variantId: 'same-variant' }], 'line-b')).toEqual({
      kind: 'unmatched',
    });
    expect(
      csLineTarget([{ id: 'line-b' }, { id: 'line-b' }], 'line-b')
    ).toEqual({
      kind: 'unmatched',
    });
  });
});
