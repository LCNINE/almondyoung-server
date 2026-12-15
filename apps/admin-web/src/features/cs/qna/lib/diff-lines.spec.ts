import { diffLines } from './diff-lines';

describe('diffLines', () => {
  it('앞 버전이 없으면 전부 그대로다', () => {
    expect(diffLines(null, 'a\nb')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'same', text: 'b' },
    ]);
  });

  it('바뀐 줄은 지운 줄 다음에 추가한 줄이 온다', () => {
    expect(diffLines('인사\n일정 미정\n감사', '인사\n넷째 주 입고\n감사')).toEqual([
      { kind: 'same', text: '인사' },
      { kind: 'del', text: '일정 미정' },
      { kind: 'add', text: '넷째 주 입고' },
      { kind: 'same', text: '감사' },
    ]);
  });

  it('줄을 끼워 넣으면 그 줄만 추가다', () => {
    expect(diffLines('a\nc', 'a\nb\nc')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'add', text: 'b' },
      { kind: 'same', text: 'c' },
    ]);
  });

  it('빈 줄이 반복돼도 엉뚱한 줄을 지우지 않는다', () => {
    expect(diffLines('a\n\nb\n\nc', 'a\n\nb\n\nx\n\nc')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'same', text: '' },
      { kind: 'same', text: 'b' },
      { kind: 'same', text: '' },
      { kind: 'add', text: 'x' },
      { kind: 'add', text: '' },
      { kind: 'same', text: 'c' },
    ]);
  });
});
