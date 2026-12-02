import { copiesProblem, parseCopies } from './label-copies';

describe('parseCopies', () => {
  it.each([
    ['1', 1],
    [' 200 ', 200],
    ['0', null],
    ['201', null],
    ['1.5', null],
    ['', null],
    ['-1', null],
  ])('%p → %p', (value, expected) => {
    expect(parseCopies(value)).toBe(expected);
  });
});

describe('copiesProblem', () => {
  it('정상이면 null', () => {
    expect(copiesProblem(['200', '200', '100'])).toBeNull();
  });

  it('항목이 없으면 이유를 준다', () => {
    expect(copiesProblem([])).toBe('찍을 항목이 없어요');
  });

  it('범위 밖 장수가 하나라도 있으면 이유를 준다', () => {
    expect(copiesProblem(['1', '0'])).toContain('1~200');
  });

  it('합이 500 을 넘으면 지금 장수와 함께 이유를 준다', () => {
    expect(copiesProblem(['200', '200', '101'])).toBe('한 번에 500장까지 찍을 수 있어요 (지금 501장)');
  });
});
