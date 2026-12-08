import { buildRescueOrder } from './query-rescue';

const corrections: Record<string, string> = { 테잎: '테이프', 굴루: '글루', 노먼드굴루: '노몬드글루' };
const spell = { suggest: jest.fn((word: string) => corrections[word] ?? null) };
const [qwerty, typo] = buildRescueOrder(spell);

describe('buildRescueOrder', () => {
  it('순서는 영타 → 오타 교정', () => {
    expect(buildRescueOrder(spell).map((rescuer) => rescuer.name)).toEqual(['qwerty', 'spell']);
  });

  it('영타는 찾은 것으로 세고 오타 교정은 세지 않는다', () => {
    expect([qwerty.countsAsFound, typo.countsAsFound]).toEqual([true, false]);
  });
});

describe('영타', () => {
  it('xpdlvm → 테이프', () => {
    expect(qwerty.propose('xpdlvm')).toEqual(['테이프']);
  });

  it('진짜 영문(Perma)은 제안하지 않는다', () => {
    expect(qwerty.propose('Perma')).toEqual([]);
  });

  it('이미 한글이면 제안하지 않는다', () => {
    expect(qwerty.propose('테이프')).toEqual([]);
  });

  it('조합할 수 없는 영문(elationpassport)도 예외 없이 빈 제안', () => {
    expect(qwerty.propose('elationpassport')).toEqual([]);
  });
});

describe('오타 교정', () => {
  it('검색어 전체를 고친다', () => {
    expect(typo.propose('테잎')).toEqual(['테이프']);
  });

  it('낱말 단위 — 맞는 낱말은 두고 틀린 낱말만 고친다', () => {
    expect(typo.propose('노몬드 굴루')).toEqual(['노몬드 글루']);
  });

  it('전체 교정이 먼저, 낱말 단위가 다음', () => {
    const both = { suggest: jest.fn((word: string) => ({ '가 나': '가나다', 나: '너' })[word] ?? null) };
    expect(buildRescueOrder(both)[1].propose('가 나')).toEqual(['가나다', '가 너']);
  });

  it('고칠 게 없으면 빈 배열', () => {
    expect(typo.propose('노몬드')).toEqual([]);
  });

  it('같은 제안을 두 번 싣지 않는다', () => {
    const same = { suggest: jest.fn(() => '테이프') };
    expect(buildRescueOrder(same)[1].propose('테잎')).toEqual(['테이프']);
  });

  it('빈 검색어는 빈 배열', () => {
    expect(typo.propose('  ')).toEqual([]);
  });
});
