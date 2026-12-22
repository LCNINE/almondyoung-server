import { ValidateBy } from 'class-validator';

/*
 * 질문 글에 든 전화번호 모양. 쌍둥이: apps/analytics/src/features/ledger-query/api/phone-shape.ts — 두 앱은 서로 import 하지 않으므로
 * 한쪽을 고치면 다른 쪽도 같이 고친다. 모델을 부르기 전에 여기서 막는다(analytics 도 기록 전에 다시 막는다).
 *
 * 장부는 고객을 코드로만 다룬다 — 전화번호가 질문 기록(ledger_queries.question)에 쌓이거나 모델에 가면 안 된다.
 * 앞뒤가 숫자가 아닌 자리만 본다. 금액·건수·날짜(1000000, 100만원, 2026-12-21, 2026-01, 3개월, 90일, 010)는 걸리지 않는다.
 */
const PHONE_SHAPES: readonly RegExp[] = [
  // 휴대폰: 010-1234-5678, 010 1234 5678, 010.123.4567, 01012345678
  /(?<!\d)01[016789][-.\s]?\d{3,4}[-.\s]?\d{4}(?!\d)/,
  // 지역·대표·안심번호는 구분자가 있을 때만: 02-123-4567, 031-123-4567, 070-1234-5678, 0507-1234-5678
  /(?<!\d)0\d{1,3}[-.\s]\d{3,4}[-.\s]\d{4}(?!\d)/,
  // 국가번호: +82 10-1234-5678, +82-2-123-4567, +821012345678
  /\+\s?82[-.\s]?0?\d{1,3}[-.\s]?\d{3,4}[-.\s]?\d{4}(?!\d)/,
];

export const PHONE_REFUSAL = '질문에 전화번호를 넣을 수 없습니다. 고객은 코드로만 다룹니다';

export function hasPhoneShape(text: string): boolean {
  return PHONE_SHAPES.some((shape) => shape.test(text));
}

/** 글자에 전화번호 모양이 있으면 400. 글자가 아니면 다른 검사(IsString)에 맡긴다. */
export function NoPhoneShape(): PropertyDecorator {
  return ValidateBy({
    name: 'noPhoneShape',
    validator: {
      validate: (value: unknown) => typeof value !== 'string' || !hasPhoneShape(value),
      defaultMessage: () => PHONE_REFUSAL,
    },
  });
}
