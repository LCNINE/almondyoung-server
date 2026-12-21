/**
 * 고객 장부 지시문의 재료 — analytics 의 `GET /ledger/grammar` 가 내주는 모양 그대로다
 * (정본: apps/analytics/src/features/ledger-query/domain/ledger-grammar.ts).
 *
 * ai 는 다른 서비스를 HTTP 로만 부르므로 analytics 코드를 import 하지 않고 모양만 다시 적는다.
 * 목록(칸·낱말·함수)은 analytics 의 식 검사기가 정본이다 — 여기에 값을 적어 두면 검사기와 갈린다.
 */
export type LedgerGrammar = {
  /** 뷰의 칸과 틀이 만드는 칸(`id`·`t`·`bin`). 순서는 analytics 가 정한다. */
  columns: { name: string; type: string; meaning: string }[];
  /** 식에 쓸 수 있는 낱말. */
  keywords: string[];
  /** 식에 쓸 수 있는 함수. */
  functions: string[];
  /** 식 한 칸의 글자 수, 격자에 그리는 줄 수, 쿼리 시간 제한(초). */
  limits: { exprChars: number; rows: number; timeoutSeconds: number };
  /** 손으로 쓴 질문과 명세의 짝. */
  examples: { question: string; spec: Record<string, unknown> }[];
};
