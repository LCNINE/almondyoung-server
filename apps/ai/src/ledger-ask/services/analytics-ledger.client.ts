import { UpstreamUnavailableError } from '@app/shared';
import { Injectable } from '@nestjs/common';
import { urlEnv } from '../../platform/env';
import type { LedgerGrammar } from '../lib/ledger-grammar';
import { analyticsStatusError } from './ledger-ask.errors';

/**
 * 함수로 둔다 — 모듈 상수로 두면 ConfigModule 이 envFilePath 를 읽기 전에 평가된다(compose.ts 와 같은 까닭).
 * analytics 는 전역 접두사도 응답 감싸기도 없다(apps/analytics/src/main.ts) — 경로는 `/ledger/...`, 본문은 그대로다.
 */
const analyticsUrl = () => urlEnv('ANALYTICS_SERVICE_URL', 'http://localhost:3040');

/** analytics 를 기다리는 한도. 넘기면 닿지 못한 것과 같은 502 다. */
export const ANALYTICS_READ_TIMEOUT_MS = 10_000;
/** 기록은 시험 실행(문장 시간 제한 10초)에 줄 서기까지 기다리므로 더 길다. */
export const ANALYTICS_RECORD_TIMEOUT_MS = 20_000;

/*
 * analytics 의 모양을 다시 적는다(정본: apps/analytics/src/features/ledger-query 의 ledger-question.manager.ts·
 * read-model/ledger-question.repository.ts·api/ledger-query.dto.ts). ai 는 analytics 코드를 import 하지 않는다.
 */
export type LedgerQuestionStatus = 'ok' | 'invalid' | 'cannot';

/** `POST /ledger/queries` 의 본문. 명세(spec)·못 담는 이유(cannot) 중 하나만, 둘 다 없으면 «읽지 못함» 으로 적힌다. */
export type LedgerRecordBody = {
  question: string;
  spec?: Record<string, unknown>;
  cannot?: string;
  model?: string;
  retryOf?: string;
};

/** `POST /ledger/queries` 의 답(201). 통과(ok)면 detail 이 없다. */
export type LedgerQuestionOutcome = { id: string; status: LedgerQuestionStatus; detail?: string };

/** `GET /ledger/queries/:id` 의 답. 부른 사람의 것만 읽힌다 — 남의 것·없는 것은 404. */
export type LedgerQuestionDetail = {
  id: string;
  question: string;
  status: LedgerQuestionStatus;
  spec: Record<string, unknown> | null;
  detail: string | null;
};

/** 서비스가 기대는 면. 스펙이 가짜를 넣을 수 있게 클래스 대신 이 모양으로 받는다. */
export type AnalyticsLedger = Pick<AnalyticsLedgerClient, 'grammar' | 'record' | 'detail'>;

/**
 * analytics 의 고객 장부 경로. 인증은 부른 사람의 쿠키/토큰을 그대로 싣는다 — 서비스 계정을 두면
 * `analytics.ledger.read` 가 없는 사람도 ai 를 거쳐 장부를 읽게 된다. 질문 기록도 그 사람 이름으로 적힌다.
 */
@Injectable()
export class AnalyticsLedgerClient {
  /**
   * 질문마다 읽는다(기억하지 않는다). 돈이 드는 모델 호출 전에 analytics 의 권한 검사·테넌트 문·살아 있음을
   * 이 사람 토큰으로 먼저 확인하려는 것이다 — 재료 자체는 늘 같아 지시문 캐시는 그대로 맞는다.
   */
  async grammar(authHeaders: Record<string, string>): Promise<LedgerGrammar> {
    return this.call<LedgerGrammar>('/ledger/grammar', { headers: authHeaders }, ANALYTICS_READ_TIMEOUT_MS);
  }

  /** 명세를 시험으로 돌려 판정하고 기록한다. 시험 실행의 429·503·500 은 기록 없이 그 상태로 온다. */
  async record(authHeaders: Record<string, string>, body: LedgerRecordBody): Promise<LedgerQuestionOutcome> {
    return this.call<LedgerQuestionOutcome>(
      '/ledger/queries',
      { method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
      ANALYTICS_RECORD_TIMEOUT_MS,
    );
  }

  async detail(authHeaders: Record<string, string>, id: string): Promise<LedgerQuestionDetail> {
    return this.call<LedgerQuestionDetail>(
      `/ledger/queries/${encodeURIComponent(id)}`,
      { headers: authHeaders },
      ANALYTICS_READ_TIMEOUT_MS,
    );
  }

  private async call<T>(path: string, init: RequestInit, timeoutMs: number): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${analyticsUrl()}${path}`, { ...init, cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      console.error('[ai/ledger-ask] analytics 에 닿지 못함', { path, error: String(error).slice(0, 300) });
      throw new UpstreamUnavailableError('고객 장부 서비스에 닿지 못했습니다.');
    }

    if (!response.ok) {
      throw analyticsStatusError(response.status, await errorMessageOf(response));
    }
    // 같은 저장소의 analytics 계약(위 정본)을 믿는다 — 모양 검사는 그쪽 DTO·필터가 이미 한다.
    return (await response.json()) as T;
  }
}

/** analytics 전역 예외 필터의 본문은 `{ success, error, code, message }` 다(libs/shared/src/filters/http-exception.filter.ts). */
async function errorMessageOf(response: Response): Promise<string> {
  const fallback = `고객 장부 서비스가 답하지 않았습니다. (${response.status})`;
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return fallback;
  }
  if (
    typeof body === 'object' &&
    body !== null &&
    'message' in body &&
    typeof body.message === 'string' &&
    body.message
  ) {
    return body.message;
  }
  return fallback;
}
