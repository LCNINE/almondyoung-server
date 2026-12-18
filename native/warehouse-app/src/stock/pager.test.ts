import { describe, expect, it } from 'vitest';
import { pageButtons } from './pager';

const names = (current: number, last: number) =>
  pageButtons(current, last).map((b) => b.name);

describe('pageButtons', () => {
  it('첫 묶음은 1~30쪽과 다음·마지막을 보여 준다', () => {
    const list = names(1, 368);

    expect(list.slice(0, 2)).toEqual(['1', '2']);
    expect(list).toContain('30');
    expect(list).not.toContain('31');
    expect(list.slice(-2)).toEqual(['다음', '마지막']);
    expect(list).not.toContain('처음');
  });

  it('31쪽부터는 처음·이전이 붙는다', () => {
    const buttons = pageButtons(35, 368);

    expect(buttons.slice(0, 3).map((b) => b.name)).toEqual([
      '처음',
      '이전',
      '31',
    ]);
    expect(buttons[1].page).toBe(30);
    expect(buttons.find((b) => b.name === '다음')?.page).toBe(61);
    expect(buttons.find((b) => b.on)?.name).toBe('35');
  });

  it('마지막 묶음에는 다음·마지막이 없다', () => {
    const list = names(361, 368);

    expect(list.at(-1)).toBe('368');
    expect(list).not.toContain('다음');
  });

  it('한 쪽뿐이면 1 하나만 있다', () => {
    expect(names(1, 1)).toEqual(['1']);
  });
});
