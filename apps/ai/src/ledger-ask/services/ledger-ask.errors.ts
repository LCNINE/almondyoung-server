import { HttpException, HttpStatus } from '@nestjs/common';

/*
 * @app/shared 의 도메인 예외에 없는 상태만 여기서 만든다(422, 그리고 analytics 가 준 상태를 그대로 넘기기).
 * 서비스가 Nest HTTP 타입을 import 하지 않게 한 곳에 모았다. 전역 필터가 HttpException 의 `message` 를 응답에 싣는다.
 */

/** 모델이 질문을 거절했다(stop_reason 'refusal'). 명세 탓이 아니므로 기록하지 않는다. */
export function refusedByModel(): HttpException {
  return new HttpException({ message: 'AI 가 이 질문을 처리하지 않았습니다' }, HttpStatus.UNPROCESSABLE_ENTITY);
}

/** analytics 가 준 4xx·5xx 를 상태와 문구 그대로 — 화면의 문구 고르기가 429·503 을 이미 안다. */
export function analyticsStatusError(status: number, message: string): HttpException {
  return new HttpException({ message }, status);
}
