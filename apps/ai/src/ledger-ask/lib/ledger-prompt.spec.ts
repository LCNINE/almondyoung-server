import type { LedgerGrammar } from './ledger-grammar';
import { buildLedgerSystemPrompt, buildLedgerUserTurn } from './ledger-prompt';

/** 지어낸 재료 — 실제 모양(칸·낱말·함수·한도·예시)만 따른다. */
function grammar(): LedgerGrammar {
  return {
    columns: [
      { name: 'customer_key', type: 'text', meaning: '고객 키 (시험용 뜻)' },
      { name: 'order_key', type: 'text', meaning: '주문 키 (시험용 뜻)' },
      { name: 'amount', type: 'bigint', meaning: '줄 금액 (시험용 뜻)' },
      { name: 'ordered_on', type: 'date', meaning: '주문일 (시험용 뜻)' },
      { name: 'is_match', type: 'boolean', meaning: '패턴에 걸린 줄 (시험용 뜻)' },
      { name: 'id', type: 'text', meaning: '틀이 만드는 고객 키 (시험용 뜻)' },
      { name: 'bin', type: 'integer | text', meaning: '틀이 만드는 묶음 (시험용 뜻)' },
    ],
    keywords: ['and', 'desc', 'filter', 'interval', 'over', 'where'],
    functions: ['coalesce', 'count', 'nullif', 'round', 'row_number', 'sum'],
    limits: { exprChars: 1234, rows: 77, timeoutSeconds: 9 },
    examples: [
      {
        question: '시험 질문 하나 — 누적 구간별 고객 수',
        spec: {
          entity: 'customer',
          values: [{ name: 'total', expr: 'sum(amount)' }],
          bins: { on: 'total', edges: [1000, 5000] },
          shape: 'bars',
        },
      },
      {
        question: '시험 질문 둘 — 최근 석 달 주문 없는 고객',
        spec: {
          entity: 'customer',
          values: [
            {
              name: 'recent',
              expr: "coalesce(sum(amount) filter (where ordered_on > {today} - interval '3 months'), 0)",
            },
          ],
          filter: 'recent = 0',
          shape: 'grid',
        },
      },
    ],
  };
}

/** 명세 스키마(analytics ledger-spec.ts)의 칸 이름 — 지시문이 글자까지 같은 이름을 가르쳐야 한다. */
const SPEC_FIELDS = [
  'title',
  'reading',
  'caveats',
  'entity',
  'product_pattern',
  'product_exclude',
  'lines_where',
  'per_period',
  'unit',
  'windows',
  'values',
  'derived',
  'filter',
  'rank',
  'rank_filter',
  'bins',
  'on',
  'edges',
  'group_by',
  'measures',
  'label',
  'money',
  'focus',
  'shape',
  'trend',
  'grid',
  'sort',
  'columns',
  'match_only',
];

describe('buildLedgerSystemPrompt', () => {
  it('같은 재료로 두 번 만들면 글자까지 같다', () => {
    expect(buildLedgerSystemPrompt(grammar())).toBe(buildLedgerSystemPrompt(grammar()));
  });

  it('HTTP 로 오간 재료(JSON 왕복)로 만들어도 같다', () => {
    const roundTripped = JSON.parse(JSON.stringify(grammar())) as LedgerGrammar; // 시험용: 방금 만든 값의 왕복이라 모양이 같다
    expect(buildLedgerSystemPrompt(roundTripped)).toBe(buildLedgerSystemPrompt(grammar()));
  });

  it('낱말·함수 목록이 어떤 순서로 와도 같은 글이다', () => {
    const shuffled = grammar();
    shuffled.keywords.reverse();
    shuffled.functions.reverse();
    expect(buildLedgerSystemPrompt(shuffled)).toBe(buildLedgerSystemPrompt(grammar()));
  });

  it('재료의 칸 이름·형·뜻, 낱말, 함수, 한도가 글에 있다', () => {
    const g = grammar();
    const prompt = buildLedgerSystemPrompt(g);
    for (const column of g.columns) {
      expect(prompt).toContain(column.name);
      expect(prompt).toContain(column.type);
      expect(prompt).toContain(column.meaning);
    }
    for (const keyword of g.keywords) expect(prompt).toContain(keyword);
    for (const fn of g.functions) expect(prompt).toContain(fn);
    expect(prompt).toContain('1234');
    expect(prompt).toContain('77');
  });

  it('예시의 질문과 명세(JSON)가 짝으로 글에 있다', () => {
    const g = grammar();
    const prompt = buildLedgerSystemPrompt(g);
    for (const example of g.examples) {
      const at = prompt.indexOf(example.question);
      expect(at).toBeGreaterThan(-1);
      expect(prompt.indexOf(JSON.stringify(example.spec), at)).toBeGreaterThan(at);
    }
  });

  it('재료가 바뀌면 글이 따라 바뀐다 — 목록을 손으로 적지 않는다', () => {
    const g = grammar();
    g.functions.push('made_up_fn');
    g.columns.push({ name: 'made_up_col', type: 'text', meaning: '지어낸 칸' });
    const prompt = buildLedgerSystemPrompt(g);
    expect(prompt).toContain('made_up_fn');
    expect(prompt).toContain('made_up_col');
    expect(buildLedgerSystemPrompt(grammar())).not.toContain('made_up_fn');
  });

  it('명세의 칸 이름을 전부 가르친다', () => {
    const prompt = buildLedgerSystemPrompt(grammar());
    for (const field of SPEC_FIELDS) expect(prompt).toContain('`' + field);
  });

  /** 묶기 단계의 설명 — 틀(ledger-sql.ts)의 `f` 는 고객 행(f1) 위에서 bin 을 만든다. */
  function binningStep(prompt: string): string {
    const start = prompt.indexOf('5. **묶기**');
    const end = prompt.indexOf('6. **세기**');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return prompt.slice(start, end);
  }

  it('묶기 칸은 고객 행의 이름만 쓰고, 줄의 칸은 고객별 값으로 먼저 만든다고 가르친다', () => {
    const step = binningStep(buildLedgerSystemPrompt(grammar()));
    expect(step).toContain('`on` 과 `group_by` 는 고객별 값·`derived`·`rank`·`id` 를 쓴다');
    // 이 식은 analytics 의 assertSafeExpr 를 지난다(task-B1-report 「Fix round 1」).
    expect(step).toContain('mode() within group (order by channel)');
    // 옛 문장은 앞 단계의 이름이 모두 남는다고 읽혀 `group_by: "channel"` 같은 실행 오류를 낳았다.
    expect(buildLedgerSystemPrompt(grammar())).not.toContain('앞 단계까지 만들어진 이름');
  });

  it('bins 의 on 이 null 이면 마지막 묶음에 들어간다는 것과 그 처방을 가르친다', () => {
    const step = binningStep(buildLedgerSystemPrompt(grammar()));
    expect(step).toContain('`on` 이 null 이면');
    expect(step).toContain('마지막 묶음');
    expect(step).toContain('`coalesce(…, 0)`');
  });

  it('화면이 늘 붙이는 조심할 점 다섯을 적지 말라고 한다 — admin-web 의 LEDGER_STANDING_CAVEATS 와 같은 주제', () => {
    const prompt = buildLedgerSystemPrompt(grammar());
    const start = prompt.indexOf('다음 다섯은 화면이 모든 답에 늘 붙이므로 적지 않는다');
    expect(start).toBeGreaterThan(-1);
    const line = prompt.slice(start, prompt.indexOf('\n', start));
    for (const topic of ['취소·반품이 빠지지 않은 것', '수집한 날', '안심번호', '광고 수신 동의', '자사몰의 부분 취소·반품']) {
      expect(line).toContain(topic);
    }
  });

  it('답의 꼴(명세 하나 또는 cannot)과 오늘 자리표시를 가르친다', () => {
    const prompt = buildLedgerSystemPrompt(grammar());
    expect(prompt).toContain('{"cannot": "');
    expect(prompt).toContain('{today}');
  });

  it('글에 날짜 모양이 없다 — 오늘 날짜는 사용자 턴에만 간다', () => {
    expect(buildLedgerSystemPrompt(grammar())).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });
});

describe('buildLedgerUserTurn', () => {
  it('질문과 오늘 날짜를 담는다', () => {
    const turn = buildLedgerUserTurn({ question: '누적 100만원 넘는 고객은 몇 명?', today: '2026-12-21' });
    expect(turn).toContain('누적 100만원 넘는 고객은 몇 명?');
    expect(turn).toContain('오늘: 2026-12-21');
  });

  it('앞 시도가 없으면 거절 이야기가 없다', () => {
    const turn = buildLedgerUserTurn({ question: '질문', today: '2026-12-21' });
    expect(turn).not.toContain('거절');
  });

  it('앞 시도가 있으면 앞 명세 JSON 과 오류 문구를 담고 고쳐 쓰라고 한다', () => {
    const spec = { entity: 'customer', values: [{ name: 'total', expr: 'sum(amount)' }], shape: 'nope' };
    const turn = buildLedgerUserTurn({
      question: '질문',
      today: '2026-12-21',
      previous: { spec, detail: '명세의 shape: Invalid option' },
    });
    expect(turn).toContain(JSON.stringify(spec, null, 2));
    expect(turn).toContain('명세의 shape: Invalid option');
    expect(turn).toContain('거절');
    expect(turn).toContain('고친 명세');
    expect(turn.indexOf('질문')).toBeLessThan(turn.indexOf('거절'));
  });

  it('앞 명세가 null 이면 앞 답을 JSON 으로 읽지 못했다고 적는다', () => {
    const turn = buildLedgerUserTurn({
      question: '질문',
      today: '2026-12-21',
      previous: { spec: null, detail: '답을 명세로 읽지 못했습니다' },
    });
    expect(turn).toContain('JSON 으로 읽지 못했다');
    expect(turn).toContain('답을 명세로 읽지 못했습니다');
    expect(turn).not.toContain('null');
  });
});
