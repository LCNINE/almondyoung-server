import { createLatestRequest } from './latest-request';

describe('createLatestRequest', () => {
  it('입력이 바뀐 뒤 도착한 옛 응답은 버린다', () => {
    const gate = createLatestRequest();
    const token = gate.begin();
    gate.invalidate();
    expect(gate.isCurrent(token)).toBe(false);
  });

  it('미리보기를 두 번 누르면 나중 요청만 받는다', () => {
    const gate = createLatestRequest();
    const first = gate.begin();
    const second = gate.begin();
    expect(gate.isCurrent(first)).toBe(false);
    expect(gate.isCurrent(second)).toBe(true);
  });
});
