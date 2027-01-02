import { readFileSync } from 'node:fs';
import postcss, { type AtRule, type Container, type Document } from 'postcss';
import { expect, it } from 'vitest';

const css = postcss.parse(
  readFileSync(`${process.cwd()}/src/stock/stock.css`, 'utf8')
);

function atRulesOf(selector: string): string[] {
  const names: string[] = [];

  css.walkRules((rule) => {
    if (!rule.selector.includes(selector)) return;

    let up: Container | Document | undefined = rule.parent;

    while (up && up.type !== 'root') {
      if (up.type === 'atrule') names.push((up as AtRule).name);
      up = up.parent as Container | Document | undefined;
    }
  });

  return names;
}

it.each([
  '.ioin',
  '.iofoot',
  '.shelfcell',
  '.shelfhint',
  '.shelflist',
  '.qmark',
  '.shelfhelp',
  '.whead',
  '.putrow',
  '.putside',
  '.shelfbtn',
  '.shelfnew',
  '.shelflog',
  '.swapbox',
  '.swapcombo',
])('%s 는 레이어 안에 있고 움직임 규칙에 갇혀 있지 않다', (selector) => {
  const names = atRulesOf(selector);

  expect(names).toContain('layer');
  expect(names).not.toContain('keyframes');
});

it('움직임 규칙에는 퍼센트 단계만 있다', () => {
  css.walkAtRules('keyframes', (at) => {
    at.walkRules((rule) => {
      expect(rule.selector).toMatch(/^(from|to|[\d.]+%)$/);
    });
  });
});
