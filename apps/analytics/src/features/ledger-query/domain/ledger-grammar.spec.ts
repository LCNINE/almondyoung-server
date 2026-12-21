import { LEDGER_EXAMPLES } from './ledger-examples';
import { FRAME_NAMES, LEDGER_FUNCTIONS, LEDGER_KEYWORDS, MAX_EXPR } from './ledger-expr';
import { ledgerGrammar } from './ledger-grammar';

const sorted = (items: readonly string[]) => [...items].sort();

describe('ledgerGrammar — AI 지시문의 재료', () => {
  it('칸 이름이 FRAME_NAMES 와 순서까지 같다', () => {
    expect(ledgerGrammar().columns.map((column) => column.name)).toEqual([...FRAME_NAMES]);
  });

  it('모든 칸에 형과 뜻이 있다', () => {
    for (const column of ledgerGrammar().columns) {
      expect(column.type.trim()).not.toBe('');
      expect(column.meaning.trim()).not.toBe('');
    }
  });

  it('낱말·함수 목록은 정렬돼 있고 검사기의 목록과 내용·크기가 같다', () => {
    const { keywords, functions } = ledgerGrammar();
    expect(keywords).toEqual(sorted(keywords));
    expect(functions).toEqual(sorted(functions));
    expect(new Set(keywords)).toEqual(LEDGER_KEYWORDS);
    expect(new Set(functions)).toEqual(LEDGER_FUNCTIONS);
    expect(keywords).toHaveLength(LEDGER_KEYWORDS.size);
    expect(functions).toHaveLength(LEDGER_FUNCTIONS.size);
  });

  it('예시는 LEDGER_EXAMPLES 와 같은 수이고 id 칸이 없다', () => {
    const { examples } = ledgerGrammar();
    expect(examples).toHaveLength(LEDGER_EXAMPLES.length);
    for (const example of examples) expect(example).not.toHaveProperty('id');
  });

  it('두 번 불러도 바이트로 같다 — 지시문이 캐시되는 접두사다', () => {
    expect(JSON.stringify(ledgerGrammar())).toBe(JSON.stringify(ledgerGrammar()));
  });

  it('식 길이 한도는 검사기의 한도다', () => {
    expect(ledgerGrammar().limits.exprChars).toBe(MAX_EXPR);
  });
});
