import { LEDGER_EXAMPLES } from './ledger-examples';
import { parseLedgerSpec } from './ledger-spec';

describe('LEDGER_EXAMPLES', () => {
  it.each(LEDGER_EXAMPLES.map((example) => [example.id, example] as const))('%s 는 명세 검증을 통과한다', (_id, example) => {
    expect(() => parseLedgerSpec(example.spec)).not.toThrow();
  });

  it('id 는 겹치지 않고 영문 소문자·숫자·하이픈이다', () => {
    const ids = LEDGER_EXAMPLES.map((example) => example.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => /^[a-z0-9-]+$/.test(id))).toBe(true);
  });

  it('화면이 그릴 제목과 읽은 뜻이 있다', () => {
    for (const example of LEDGER_EXAMPLES) {
      const spec = parseLedgerSpec(example.spec);
      expect(spec.title).toBeTruthy();
      expect(spec.reading?.length).toBeGreaterThan(0);
    }
  });

  it('네 모양이 모두 예시에 있다', () => {
    const shapes = new Set(LEDGER_EXAMPLES.map((example) => parseLedgerSpec(example.spec).shape));
    expect([...shapes].sort()).toEqual(['bars', 'grid', 'number', 'trend']);
  });
});
