import { LEDGER_ROW_LIMIT, LEDGER_TIMEOUT_SECONDS } from '../read-model/ledger-query.runner';
import { LEDGER_EXAMPLES } from './ledger-examples';
import { FRAME_NAMES, LEDGER_FUNCTIONS, LEDGER_KEYWORDS, MAX_EXPR } from './ledger-expr';

/**
 * AI 지시문의 재료 — 식에 쓸 수 있는 칸·낱말·함수, 한도, 예시.
 * 지시문은 캐시되는 접두사라 부를 때마다 바이트로 같아야 한다: 목록은 정렬해 내고, 날짜처럼 바뀌는 값은 넣지 않는다.
 * 목록은 검사기(ledger-expr.ts)의 것을 그대로 옮긴다 — 지시문과 검사가 갈리면 모델이 거절당할 식을 배운다.
 */
export type LedgerGrammar = {
  /** 뷰의 칸과 틀이 만드는 칸. FRAME_NAMES 와 같은 순서·같은 이름. */
  columns: { name: string; type: string; meaning: string }[];
  keywords: string[];
  functions: string[];
  limits: { exprChars: number; rows: number; timeoutSeconds: number };
  examples: { question: string; spec: Record<string, unknown> }[];
};

type FrameName = (typeof FRAME_NAMES)[number];

/** 형은 뷰 `ledger_lines_v`(schema.ts) 의 칼럼 형이다. `id`·`t`·`bin` 은 틀(ledger-sql.ts)이 만든다. */
const COLUMNS: Record<FrameName, { type: string; meaning: string }> = {
  customer_key: { type: 'text', meaning: '고객 키 — 고객 코드나 u: 를 붙인 회원 id' },
  order_key: { type: 'text', meaning: '주문 키 — 주문 수는 count(distinct order_key) 로 센다' },
  product_name: { type: 'text', meaning: '상품 이름 — 같은 물건이 이름만 다른 여러 상품으로 흩어져 있다' },
  channel: { type: 'text', meaning: "판매 경로 — 'market'·'legacy-mall'·'mall' 셋 중 하나" },
  ordered_on: { type: 'date', meaning: '주문일(date, 한국 날짜)' },
  qty: { type: 'integer', meaning: '줄 수량' },
  amount: { type: 'bigint', meaning: '줄 금액(상품 값). 배송비·할인 없음' },
  order_amount: { type: 'bigint', meaning: '그 주문 줄 금액의 합 — 같은 주문의 줄마다 같은 값이다' },
  first_in_order_product: {
    type: 'boolean',
    meaning: '그 주문에서 그 상품 이름의 첫 줄 — 주문 단위 값을 셀 때 이것으로 거른다',
  },
  is_match: { type: 'boolean', meaning: '상품 이름 패턴에 걸린 줄 — 패턴이 없으면 모든 줄이 참' },
  id: {
    type: 'text',
    meaning:
      '틀이 만드는 칸 — 고객 키(customer_key)와 같은 값. 고객으로 묶은 뒤의 식(per_period 의 창 partition by id, 파생·거르기·순위·정렬)에서 쓰고, 줄을 읽는 식에서는 customer_key 를 쓴다',
  },
  t: {
    type: 'date',
    meaning:
      '틀이 만드는 칸 — 기간별 값(per_period)의 기간 첫날. per_period 의 창(order by t)과 그 위의 고객별 값에서만 쓴다',
  },
  bin: {
    type: 'integer | text',
    meaning:
      '틀이 만드는 칸 — 묶음. bins 면 구간 번호(0부터), group_by 면 그 값의 글자. 거르기·순위 뒤에 생기므로 focus·measures·정렬에서만 쓴다',
  },
};

export function ledgerGrammar(): LedgerGrammar {
  return {
    columns: FRAME_NAMES.map((name) => ({ name, ...COLUMNS[name] })),
    keywords: [...LEDGER_KEYWORDS].sort(),
    functions: [...LEDGER_FUNCTIONS].sort(),
    limits: { exprChars: MAX_EXPR, rows: LEDGER_ROW_LIMIT, timeoutSeconds: LEDGER_TIMEOUT_SECONDS },
    examples: LEDGER_EXAMPLES.map(({ question, spec }) => ({ question, spec })),
  };
}
