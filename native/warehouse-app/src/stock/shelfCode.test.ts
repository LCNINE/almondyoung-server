import { describe, expect, it } from 'vitest';
import { parseShelfCode, shelfSearchTerm, withParticle } from './shelfCode';

describe('parseShelfCode', () => {
  it.each([
    ['z0211', 'Z-02-11'],
    ['z-2-11', 'Z-02-11'],
    ['Z-02-11', 'Z-02-11'],
    [' z-1-2 ', 'Z-01-02'],
    ['cc0401', 'CC-04-01'],
    ['a-01-105', 'A-01-105'],
    ['a01105', 'A-01-105'],
  ])('%s 는 %s 로 읽는다', (text, code) => {
    expect(parseShelfCode(text)).toBe(code);
  });

  it.each([
    '',
    'z',
    'z02',
    'z021',
    'Z-02-',
    'Z-00-01',
    'Z-01-00',
    'Z-01-005',
    'ABC-01-01',
    '8801234567890',
    'Z-01-가',
    'Z-01-1000',
  ])('%s 는 읽지 못한다', (text) => {
    expect(parseShelfCode(text)).toBeNull();
  });
});

describe('shelfSearchTerm', () => {
  it.each([
    ['z0211', 'Z-02-11'],
    ['z-1-2', 'Z-01-02'],
    ['z02', 'Z-02'],
    ['z2', 'Z-2'],
    ['z021', 'Z-02-1'],
    ['z-2-', 'Z-02-'],
    ['0211', '02-11'],
    ['z', 'Z'],
    ['Z-01-005', 'Z-01-005'],
  ])('%s 는 %s 로 찾는다', (text, term) => {
    expect(shelfSearchTerm(text)).toBe(term);
  });
});

describe('withParticle', () => {
  it.each([
    ['Z-01', '은', '는', 'Z-01은'],
    ['Z-02', '은', '는', 'Z-02는'],
    ['Z-10', '은', '는', 'Z-10은'],
    ['화이트', '을', '를', '화이트를'],
    ['블랙', '을', '를', '블랙을'],
    ['롯드 M', '을', '를', '롯드 M을'],
  ])('%s 에 맞는 조사를 붙인다', (word, closed, open, expected) => {
    expect(withParticle(word, closed, open)).toBe(expected);
  });
});
