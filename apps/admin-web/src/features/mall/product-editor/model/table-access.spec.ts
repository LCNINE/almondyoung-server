import { loadedFixture } from '../lib/version.fixture';
import { readPriceAccess } from './table-access';

describe('readPriceAccess', () => {
  const { rules } = loadedFixture();
  const outside = rules && {
    ...rules,
    basePriceRules: rules.basePriceRules.map((rule) => ({
      ...rule,
      operationType: 'scale' as const,
    })),
  };

  it.each([
    ['표로 고칠 수 있으면 고친다', rules, false, 'edit'],
    ['막혔으면 보기만 한다', rules, true, 'read'],
    ['규칙이 있으면 규칙에서 고친다', outside, false, 'rules'],
    ['규칙이 있어도 막혔으면 보내지 않는다', outside, true, 'rulesRead'],
    ['읽지 못했으면 모른다', null, true, 'unknown'],
  ])('%s', (_name, input, blocked, expected) => {
    expect(readPriceAccess(input, blocked)).toBe(expected);
  });
});
