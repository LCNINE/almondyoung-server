import { copiesProblem, parseCopies } from './label-copies';

describe('parseCopies', () => {
  it.each([
    ['1', 1],
    [' 200 ', 200],
    ['300', 300],
    ['0', null],
    ['1.5', null],
    ['', null],
    ['-1', null],
  ])('%p → %p', (value, expected) => {
    expect(parseCopies(value)).toBe(expected);
  });
});

describe('copiesProblem', () => {
  it('입력 형식이 맞으면 null — 상한은 core 가 판정한다', () => {
    expect(copiesProblem(['200', '200', '101'])).toBeNull();
  });

  it('항목이 없으면 이유를 준다', () => {
    expect(copiesProblem([])).toBe('찍을 항목이 없어요');
  });

  it('양의 정수가 아닌 장수가 하나라도 있으면 이유를 준다', () => {
    expect(copiesProblem(['1', '0'])).toBe('장수는 1 이상의 정수로 넣어 주세요');
  });
});
