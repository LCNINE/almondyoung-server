import { BadRequestError } from '@app/shared';

/**
 * 명세의 식(SQL 조각) 검사 — «허용한 것만» 통과시킨다.
 *
 * 금지 낱말 목록으로는 못 막는다: 유니코드 이스케이프 식별자(`U&"p!0067_sleep"`)로 어떤 이름이든 쓸 수 있고,
 * 짝 안 맞는 따옴표·괄호로 틀의 문장을 문자열로 삼켜 칸을 벗어날 수 있다. 그래서 조각을 토막 내어 읽는다.
 *
 * - 문자열은 작은따옴표 하나뿐이고(`''` 는 따옴표 글자) 조각 안에서 닫혀야 한다. 앞머리(`E'…'`, `U&'…'`)는 받지 않는다.
 * - 큰따옴표·세미콜론·역슬래시·달러·주석·점 붙은 이름은 없다.
 * - 괄호·대괄호는 조각 안에서 짝이 맞아야 한다(닫는 괄호로 칸을 벗어날 수 없다).
 * - 값 하나를 여러 벌 담는 길이 없다: 글자 이어 붙이기(`||`), 묶음 값(`(a, b)`·`row(…)`), 값을 담은 배열.
 *   단마다 겹치면 몇 배씩 커지는데, 값 하나의 크기는 시간 제한도 견적도 막지 못한다.
 * - 이름은 셋 중 하나여야 한다: 허용한 낱말, 허용한 함수(바로 뒤에 `(`), 그 명세가 정의한 이름이나 뷰의 칸.
 *   `select`·`table`·`values` 가 허용 낱말에 없으므로 하위 쿼리를 쓸 길이 없고, 다른 표·시스템 함수의 이름도 통과하지 못한다.
 *
 * 이것은 보조선이다. 본 방어선은 뷰 하나만 읽는 전용 계정이다 — 다만 그 계정도 시스템 카탈로그는 읽고
 * 세션 설정·권한이 필요 없는 함수는 부를 수 있으므로, 이 검사가 그 틈을 막는다.
 */
export const MAX_EXPR = 2000;

/** 뷰 `ledger_lines_v` 의 칸과 틀이 만드는 칸. */
export const FRAME_NAMES = [
  'customer_key',
  'order_key',
  'product_name',
  'channel',
  'ordered_on',
  'qty',
  'amount',
  'order_amount',
  'first_in_order_product',
  'is_match',
  'id',
  't',
  'bin',
] as const;

/** 식에 쓸 수 있는 낱말. 지시문(ledger-grammar.ts)도 이 목록을 그대로 싣는다. */
export const LEDGER_KEYWORDS: ReadonlySet<string> = new Set([
  // 논리·비교
  'and', 'or', 'not', 'is', 'null', 'true', 'false', 'in', 'between', 'like', 'ilike', 'distinct', 'from', 'any', 'all', 'some', 'array',
  // case
  'case', 'when', 'then', 'else', 'end',
  // 집계·창
  'filter', 'where', 'over', 'partition', 'by', 'order', 'asc', 'desc', 'nulls', 'first', 'last', 'rows', 'range', 'groups',
  'preceding', 'following', 'unbounded', 'current', 'row', 'within', 'group',
  // 형·날짜
  'as', 'interval', 'date', 'timestamp', 'int', 'integer', 'bigint', 'numeric', 'decimal', 'text', 'boolean', 'float', 'double', 'precision',
  'year', 'quarter', 'month', 'week', 'day', 'dow', 'isodow', 'doy', 'epoch', 'current_date',
  // trim(both … from …)
  'both', 'leading', 'trailing', 'for',
]);

/**
 * 결과가 입력보다 커지지 않는 함수만 둔다. 메모리를 부풀리는 것(repeat·lpad·replace·array_agg·string_agg),
 * 줄을 만들어 내는 것(generate_series·unnest), 서버·표 정보를 주는 것은 넣지 않는다. 지시문(ledger-grammar.ts)도 이 목록을 그대로 싣는다.
 */
export const LEDGER_FUNCTIONS: ReadonlySet<string> = new Set([
  // 집계
  'sum', 'count', 'min', 'max', 'avg', 'bool_and', 'bool_or', 'every', 'percentile_cont', 'percentile_disc', 'mode',
  'stddev', 'stddev_pop', 'stddev_samp', 'variance', 'var_pop', 'var_samp',
  // 창
  'row_number', 'rank', 'dense_rank', 'ntile', 'lag', 'lead', 'first_value', 'last_value', 'nth_value', 'cume_dist', 'percent_rank',
  // 값
  'coalesce', 'nullif', 'greatest', 'least', 'cast',
  // 수
  'abs', 'round', 'ceil', 'ceiling', 'floor', 'trunc', 'sign', 'mod', 'div', 'power', 'sqrt', 'ln', 'log', 'exp', 'width_bucket',
  // 날짜
  'extract', 'date_trunc', 'date_part', 'to_char', 'age', 'make_date',
  // 글자
  'length', 'char_length', 'lower', 'upper', 'trim', 'btrim', 'ltrim', 'rtrim', 'left', 'right', 'substring', 'substr',
  'position', 'strpos', 'split_part', 'starts_with',
]);

const IDENT_START = /[A-Za-z_]/;
const IDENT_PART = /[A-Za-z0-9_]/;
const DIGIT = /[0-9]/;
const SPACE = /\s/;
/** 연산자·구두점으로 받는 글자. 여기 없는 글자(`;` `"` `\` `$` `@` `#` `?` `` ` `` 등)는 거절된다. */
const PUNCT = new Set(['+', '-', '*', '/', '%', '^', '<', '>', '=', '!', '~', '&', ':']);
/** 함수 말고 괄호 안에 쉼표 목록을 받는 낱말. 그 밖의 `(a, b)` 는 묶음 값이다. */
const LIST_KEYWORDS = new Set(['in', 'over', 'group', 'numeric', 'decimal']);

type Bracket = { close: ')' | ']'; list: boolean };

function fail(where: string, reason: string): never {
  throw new BadRequestError(`명세의 ${where}: ${reason}`);
}

/** `list` 는 칸 자체가 쉼표 목록인 자리(정렬)에서만 켠다 — 나머지 칸은 틀이 괄호로 감싸므로 쉼표가 묶음 값이 된다. */
export function assertSafeExpr(expr: string, where: string, names: ReadonlySet<string>, options: { list?: boolean } = {}): void {
  if (expr.trim().length === 0) fail(where, '식이 비었습니다');
  if (expr.length > MAX_EXPR) fail(where, `식이 너무 깁니다 (${MAX_EXPR}자까지)`);

  const open: Bracket[] = [];
  /** 바로 앞의 낱말이 쉼표 목록을 받는가 — 다음 여는 괄호가 쓴다. */
  let takesList = false;
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];

    if (SPACE.test(ch)) {
      i += 1;
    } else if (ch === "'") {
      // 문자열: 닫는 따옴표까지. 안의 글자는 보지 않는다('' 는 따옴표 글자).
      let j = i + 1;
      for (;;) {
        if (j >= expr.length) fail(where, '따옴표가 닫히지 않았습니다');
        if (expr[j] === "'" && expr[j + 1] === "'") j += 2;
        else if (expr[j] === "'") break;
        else j += 1;
      }
      i = j + 1;
    } else if (ch === '{') {
      if (!expr.startsWith('{today}', i)) fail(where, '모르는 자리표시입니다 ({today} 만 씁니다)');
      i += '{today}'.length;
    } else if (DIGIT.test(ch)) {
      // 수: 123 또는 123.45
      while (i < expr.length && DIGIT.test(expr[i])) i += 1;
      if (expr[i] === '.' && DIGIT.test(expr[i + 1] ?? '')) {
        i += 1;
        while (i < expr.length && DIGIT.test(expr[i])) i += 1;
      }
      if (i < expr.length && IDENT_START.test(expr[i])) fail(where, '수 뒤에 글자가 붙었습니다');
    } else if (IDENT_START.test(ch)) {
      let j = i;
      while (j < expr.length && IDENT_PART.test(expr[j])) j += 1;
      const word = expr.slice(i, j).toLowerCase();
      // 문자열 앞머리(E'…', U&'…', B'…')와 따옴표 붙은 식별자의 앞머리를 막는다.
      if (expr[j] === "'" || expr[j] === '"' || expr[j] === '&') fail(where, `글자 앞머리가 붙은 따옴표는 쓸 수 없습니다 (${word})`);
      let k = j;
      while (k < expr.length && SPACE.test(expr[k])) k += 1;
      const called = expr[k] === '(';
      if (open.at(-1)?.close === ']') fail(where, '배열에는 글자와 수만 담을 수 있습니다');
      takesList = called && (LIST_KEYWORDS.has(word) || LEDGER_FUNCTIONS.has(word));
      if (LEDGER_KEYWORDS.has(word)) {
        if (called && word === 'row') fail(where, '묶음 값은 쓸 수 없습니다');
      } else if (called) {
        if (!LEDGER_FUNCTIONS.has(word)) fail(where, `쓸 수 없는 함수입니다: ${word}`);
      } else if (!names.has(word)) {
        fail(where, `모르는 이름입니다: ${word} — 뷰의 칸과 이 명세가 정의한 이름만 씁니다`);
      }
      i = j;
    } else if (ch === '(') {
      if (open.at(-1)?.close === ']') fail(where, '배열에는 글자와 수만 담을 수 있습니다');
      open.push({ close: ')', list: takesList });
      takesList = false;
      i += 1;
    } else if (ch === '[') {
      open.push({ close: ']', list: true });
      i += 1;
    } else if (ch === ')' || ch === ']') {
      if (open.pop()?.close !== ch) fail(where, '괄호의 짝이 맞지 않습니다');
      i += 1;
    } else if (ch === '-' && expr[i + 1] === '-') {
      fail(where, '주석은 쓸 수 없습니다');
    } else if (ch === '/' && expr[i + 1] === '*') {
      fail(where, '주석은 쓸 수 없습니다');
    } else if (ch === ',') {
      if (!(open.at(-1)?.list ?? options.list ?? false)) fail(where, '묶음 값은 쓸 수 없습니다');
      i += 1;
    } else if (ch === '|') {
      fail(where, '글자를 이어 붙일 수 없습니다');
    } else if (ch === ':') {
      if (expr[i + 1] !== ':') fail(where, '쌍점은 형 변환(::)에만 씁니다');
      i += 2;
    } else if (PUNCT.has(ch)) {
      i += 1;
    } else if (ch === '.') {
      fail(where, '점 붙은 이름은 쓸 수 없습니다');
    } else {
      fail(where, `쓸 수 없는 글자입니다: ${ch}`);
    }
  }
  if (open.length > 0) fail(where, '괄호가 닫히지 않았습니다');
}
