import { preparationText } from './preparation-condition';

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
});
