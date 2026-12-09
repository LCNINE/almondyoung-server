import { checkCase, compareSnapshots, EvalRow } from './eval-search.lib';

function row(overrides: Partial<EvalRow> = {}): EvalRow {
  return {
    q: 'q',
    total: overrides.mainIds?.length ?? 0,
    keywordMatchCount: null,
    correctedQuery: null,
    resolution: null,
    mainIds: [],
    mainNames: [],
    similarIds: [],
    similarNames: [],
    tookMs: 10,
    ...overrides,
  };
}

describe('compareSnapshots', () => {
  it('이름에 검색어가 든 상품이 본 목록에서 빠지면 lostExact 로 잡는다', () => {
    const before = [row({ q: '테이프', mainIds: ['a', 'b'], mainNames: ['유키반 테이프', '테이블'] })];
    const after = [row({ q: '테이프', mainIds: [], mainNames: [] })];
    expect(compareSnapshots(before, after).lostExact).toEqual([{ q: '테이프', id: 'a', name: '유키반 테이프' }]);
  });

  it('바꾼 뒤 목록을 끝까지 받지 못한 검색어는 빠졌다고 단정하지 않는다', () => {
    const before = [row({ q: '키스', mainIds: ['a'], mainNames: ['키스더걸'] })];
    // 건수 563 인데 500 건까지만 받았다 — 'a' 가 501 번째 이후일 수 있다.
    const after = [row({ q: '키스', total: 563, mainIds: ['b'], mainNames: ['키스 핑크'] })];
    expect(compareSnapshots(before, after).lostExact).toEqual([]);
  });

  it('붙여 쓴 검색어는 공백을 지우고 이름과 견준다', () => {
    const before = [row({ q: '노몬드글루', mainIds: ['a'], mainNames: ['노몬드 글루 5g'] })];
    const after = [row({ q: '노몬드글루' })];
    expect(compareSnapshots(before, after).lostExact).toHaveLength(1);
  });

  it('결과가 있다가 0건이 된 검색어를 becameZero 로 잡는다 — 고쳐 찾은 것은 뺀다', () => {
    const before = [row({ q: 'x', total: 3 }), row({ q: 'y', total: 3 })];
    const after = [row({ q: 'x', total: 0 }), row({ q: 'y', total: 5, correctedQuery: 'z' })];
    expect(compareSnapshots(before, after).becameZero).toEqual(['x']);
  });

  it('건수 변화를 검색어마다 싣는다', () => {
    const result = compareSnapshots([row({ q: 'x', total: 131 })], [row({ q: 'x', total: 46 })]);
    expect(result.totals).toEqual([{ q: 'x', before: 131, after: 46 }]);
  });

  it('1.5배 넘게, 100ms 넘게 느려진 검색어만 slower 로 잡는다', () => {
    const before = [row({ q: 'a', tookMs: 100 }), row({ q: 'b', tookMs: 10 }), row({ q: 'c', tookMs: 400 })];
    const after = [row({ q: 'a', tookMs: 260 }), row({ q: 'b', tookMs: 60 }), row({ q: 'c', tookMs: 520 })];
    expect(compareSnapshots(before, after).slower).toEqual([{ q: 'a', beforeMs: 100, afterMs: 260 }]);
  });

  it('한쪽에만 있는 검색어는 건너뛴다', () => {
    expect(compareSnapshots([row({ q: 'x', total: 1 })], []).totals).toEqual([]);
  });
});

describe('checkCase', () => {
  it('must 가 본 목록 topN 안에 없으면 실패', () => {
    const result = checkCase({ q: 'q', must: ['a'], topN: 2 }, row({ mainIds: ['b', 'c', 'a'] }));
    expect(result.ok).toBe(false);
    expect(result.reasons).toHaveLength(1);
  });

  it('must 가 topN 안에 있으면 통과 — topN 기본값은 20', () => {
    const ids = Array.from({ length: 20 }, (_, i) => `p${i}`);
    expect(checkCase({ q: 'q', must: ['p19'] }, row({ mainIds: ids })).ok).toBe(true);
  });

  it('mustNotName 이 본 목록 이름에 있으면 실패', () => {
    expect(checkCase({ q: 'q', mustNotName: ['테이블'] }, row({ mainNames: ['네일 테이블'] })).ok).toBe(false);
  });

  it('mustNotName 은 비슷한 상품 구획은 보지 않는다', () => {
    expect(checkCase({ q: 'q', mustNotName: ['테이블'] }, row({ similarNames: ['네일 테이블'] })).ok).toBe(true);
  });

  it('minTotal 미만이면 실패', () => {
    const result = checkCase({ q: 'q', minTotal: 92 }, row({ total: 83 }));
    expect(result.ok).toBe(false);
    expect(result.reasons).toEqual(['건수 83 < 하한 92']);
  });

  it('minTotal 이상이면 통과', () => {
    expect(checkCase({ q: 'q', minTotal: 92 }, row({ total: 92 })).ok).toBe(true);
  });

  it('maxTotal 초과면 실패', () => {
    expect(checkCase({ q: 'q', maxTotal: 60 }, row({ total: 131 })).ok).toBe(false);
  });

  it('expectCorrected 가 다르면 실패', () => {
    expect(checkCase({ q: 'q', expectCorrected: '테이프' }, row({ correctedQuery: null })).ok).toBe(false);
    expect(checkCase({ q: 'q', expectCorrected: '테이프' }, row({ correctedQuery: '테이프' })).ok).toBe(true);
  });
});
