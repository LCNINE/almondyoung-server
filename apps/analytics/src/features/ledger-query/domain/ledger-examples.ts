/**
 * 화면에 단추로 보일 예시의 id. 지금은 비워 둔다 — 질문은 글로 묻는다.
 * 단추를 다시 보이려면 아래 `LEDGER_EXAMPLES` 의 id 를 여기에 적는다(적은 순서대로 보인다).
 */
export const LEDGER_SCREEN_EXAMPLE_IDS: readonly string[] = [];

/**
 * 손으로 쓴 예시 질문과 명세. 계산기 리허설(scripts/ops/customer-ledger/try-specs.ts)과 AI 지시문 본보기가 같이 쓴다.
 * 화면의 예시 단추는 이 가운데 `LEDGER_SCREEN_EXAMPLE_IDS` 에 적힌 것만 보인다. 틀의 칸(기간별 값·순위·묶기·상품 패턴)을 골고루 밟는다.
 * 상품은 이름 패턴으로만 가리킨다 — 같은 물건이 이름만 다른 여러 상품으로 흩어져 있다.
 */
export const LEDGER_EXAMPLES: readonly { id: string; question: string; spec: Record<string, unknown> }[] = [
  {
    id: 'gone-big',
    question: '100만원 이상 쓴 고객 중 최근 6개월 주문이 없는 고객은 몇 명, 몇 %?',
    spec: {
      title: '끊긴 큰 고객',
      reading: [
        ['대상', '고객'],
        ['조건', '누적 100만원 이상'],
        ['세기', '그중 최근 6개월 금액이 0 인 고객'],
      ],
      entity: 'customer',
      values: [
        { name: 'total', expr: 'sum(amount)', label: '누적' },
        { name: 'recent', expr: "coalesce(sum(amount) filter (where ordered_on > {today} - interval '6 months'), 0)", label: '최근 6개월' },
      ],
      filter: 'total >= 1000000',
      measures: [
        { name: 'gone', expr: 'count(*) filter (where recent = 0)', label: '끊긴 고객', unit: '명' },
        { name: 'pct', expr: 'round(100.0 * count(*) filter (where recent = 0) / nullif(count(*), 0), 1)', label: '100만원 이상 고객 중', unit: '%' },
        { name: 'base', expr: 'count(*)', label: '100만원 이상 고객', unit: '명' },
      ],
      focus: 'recent = 0',
      shape: 'number',
      grid: { sort: 'total desc', columns: [{ name: 'total', label: '누적', money: true }] },
    },
  },
  {
    id: 'first-year',
    question: '첫 주문 연도별로 고객이 몇 명이고 지금도 거래 중인 비율은?',
    spec: {
      title: '첫 주문 연도별 거래 중 비율',
      reading: [
        ['묶기', '첫 주문 연도'],
        ['거래 중', '마지막 주문이 90일 안'],
      ],
      entity: 'customer',
      values: [
        { name: 'first_on', expr: 'min(ordered_on)', label: '첫 주문' },
        { name: 'last_on', expr: 'max(ordered_on)', label: '마지막 주문' },
        { name: 'total', expr: 'sum(amount)', label: '누적' },
      ],
      group_by: "to_char(first_on, 'YYYY')",
      measures: [
        { name: 'n', expr: 'count(*)', label: '고객 수', unit: '명' },
        { name: 'active_pct', expr: 'round(100.0 * count(*) filter (where last_on >= {today} - 90) / count(*), 1)', label: '거래 중', unit: '%' },
      ],
      shape: 'bars',
      grid: { sort: 'total desc', columns: [{ name: 'total', label: '누적', money: true }, { name: 'last_on', label: '마지막 주문' }] },
    },
  },
  {
    id: 'total-bins',
    question: '누적 구매액 구간별 고객 수와 금액',
    spec: {
      title: '누적 구매액 구간',
      reading: [
        ['묶기', '누적 구매액 10만 · 50만 · 100만 · 500만원 경계'],
        ['세기', '구간별 고객 수와 금액 합'],
      ],
      entity: 'customer',
      values: [{ name: 'total', expr: 'sum(amount)', label: '누적' }],
      bins: { on: 'total', edges: [100000, 500000, 1000000, 5000000] },
      measures: [
        { name: 'n', expr: 'count(*)', label: '고객 수', unit: '명' },
        { name: 'amount', expr: 'sum(total)', label: '금액', money: true },
      ],
      shape: 'bars',
      grid: { sort: 'total desc', columns: [{ name: 'total', label: '누적', money: true }] },
    },
  },
  {
    id: 'top-50',
    question: '최근 1년 구매액 상위 50명',
    spec: {
      title: '최근 1년 상위 50명',
      reading: [
        ['값', '오늘({today})까지 1년 동안 쓴 금액'],
        ['순위', '그 금액이 큰 순으로 50명'],
      ],
      entity: 'customer',
      values: [{ name: 'year_total', expr: "coalesce(sum(amount) filter (where ordered_on > {today} - interval '1 year'), 0)", label: '최근 1년' }],
      filter: 'year_total > 0',
      rank: [{ name: 'rk', expr: 'row_number() over (order by year_total desc)' }],
      rank_filter: 'rk <= 50',
      measures: [{ name: 'amount', expr: 'sum(year_total)', label: '이들의 최근 1년 금액', money: true }],
      shape: 'grid',
      grid: { sort: 'year_total desc', columns: [{ name: 'year_total', label: '최근 1년', money: true }] },
    },
  },
  {
    id: 'tape-stopped',
    question: '테이프를 3번 이상 샀는데 최근 6개월 동안 테이프를 안 산 고객',
    spec: {
      title: '테이프를 끊은 고객',
      reading: [
        ['상품', '이름에 「테이프」가 든 줄'],
        ['조건', '테이프가 든 주문이 3번 이상'],
        ['끊음', '최근 6개월에 테이프 줄이 없음'],
      ],
      caveats: ['상품 이름에 「테이프」가 든 줄을 테이프로 본다'],
      entity: 'customer',
      product_pattern: '테이프',
      values: [
        { name: 'tape_orders', expr: 'count(distinct order_key) filter (where is_match)', label: '테이프 주문' },
        { name: 'tape_recent', expr: "count(*) filter (where is_match and ordered_on > {today} - interval '6 months')", label: '최근 6개월 테이프' },
        { name: 'total', expr: 'sum(amount)', label: '누적' },
      ],
      filter: 'tape_orders >= 3 and tape_recent = 0',
      measures: [{ name: 'n', expr: 'count(*)', label: '고객 수', unit: '명' }],
      shape: 'grid',
      grid: { sort: 'tape_orders desc', match_only: true, columns: [{ name: 'tape_orders', label: '테이프 주문' }, { name: 'total', label: '누적', money: true }] },
    },
  },
  {
    id: 'monthly-customers',
    question: '달마다 주문한 고객 수',
    spec: {
      title: '월별 주문 고객 수',
      reading: [['세기', '그 달에 주문이 한 번이라도 있는 고객 수']],
      entity: 'customer',
      values: [{ name: 'total', expr: 'sum(amount)', label: '누적' }],
      measures: [{ name: 'n', expr: 'count(*)', label: '고객 수', unit: '명' }],
      shape: 'trend',
      trend: { value: 'customers' },
      grid: { sort: 'total desc', columns: [{ name: 'total', label: '누적', money: true }] },
    },
  },
  {
    id: 'frequent-stopped',
    question: '평균 주문 간격이 30일 이하였는데 마지막 주문이 60일 넘은 고객',
    spec: {
      title: '자주 사다 멈춘 고객',
      reading: [
        ['평균 간격', '(마지막 주문일 − 첫 주문일) ÷ (주문 수 − 1)'],
        ['조건', '평균 간격 30일 이하, 마지막 주문이 60일보다 전'],
      ],
      caveats: ['주문이 한 번뿐인 고객은 간격을 셀 수 없어 빠진다'],
      entity: 'customer',
      values: [
        { name: 'orders', expr: 'count(distinct order_key)', label: '주문 수' },
        { name: 'first_on', expr: 'min(ordered_on)' },
        { name: 'last_on', expr: 'max(ordered_on)', label: '마지막 주문' },
        { name: 'total', expr: 'sum(amount)', label: '누적' },
      ],
      derived: [{ name: 'gap', expr: 'round((last_on - first_on)::numeric / nullif(orders - 1, 0), 1)', label: '평균 간격(일)' }],
      filter: "gap <= 30 and last_on < {today} - 60",
      measures: [{ name: 'n', expr: 'count(*)', label: '고객 수', unit: '명' }],
      shape: 'grid',
      grid: { sort: 'total desc', columns: [{ name: 'gap', label: '평균 간격(일)' }, { name: 'last_on', label: '마지막 주문' }, { name: 'total', label: '누적', money: true }] },
    },
  },
  {
    id: 'cooling',
    question: '가장 많이 산 석 달에 비해 최근 석 달이 절반 아래로 준 고객 (정점 석 달 100만원 이상)',
    spec: {
      title: '식어 가는 큰 고객',
      reading: [
        ['정점', '잇따른 석 달 금액이 가장 컸던 때'],
        ['조건', '정점 석 달이 100만원 이상이고, 최근 석 달이 그 절반 아래'],
      ],
      entity: 'customer',
      per_period: {
        unit: 'month',
        values: [{ name: 'amt', expr: 'sum(amount)' }],
        windows: [{ name: 'roll3', expr: "sum(amt) over (partition by id order by t range between interval '2 months' preceding and current row)" }],
      },
      values: [
        { name: 'peak3', expr: 'max(roll3)', label: '정점 석 달' },
        { name: 'recent3', expr: "coalesce(sum(amt) filter (where t > {today} - interval '3 months'), 0)", label: '최근 석 달' },
      ],
      derived: [{ name: 'cool', expr: 'round(100.0 * recent3 / nullif(peak3, 0))', label: '정점 대비 %' }],
      filter: 'peak3 >= 1000000 and cool < 50',
      measures: [{ name: 'n', expr: 'count(*)', label: '고객 수', unit: '명' }],
      shape: 'grid',
      grid: { sort: 'peak3 desc', columns: [{ name: 'cool', label: '정점 대비 %' }, { name: 'peak3', label: '정점 석 달', money: true }] },
    },
  },
];

/** 화면의 예시 단추 — `LEDGER_SCREEN_EXAMPLE_IDS` 에 적힌 순서대로. */
export function ledgerScreenExamples(ids: readonly string[] = LEDGER_SCREEN_EXAMPLE_IDS): typeof LEDGER_EXAMPLES {
  return ids.flatMap((id) => LEDGER_EXAMPLES.filter((example) => example.id === id));
}
