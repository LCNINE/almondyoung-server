import { BadRequestError } from '@app/shared';
import { Inject, Injectable } from '@nestjs/common';
import { kstToday } from '../lib/kst-today';
import { buildLedgerSystemPrompt, buildLedgerUserTurn } from '../lib/ledger-prompt';
import { parseLedgerReply, type LedgerReply } from '../lib/ledger-reply';
import {
  AnalyticsLedgerClient,
  type AnalyticsLedger,
  type LedgerQuestionOutcome,
  type LedgerRecordBody,
} from './analytics-ledger.client';
import { refusedByModel } from './ledger-ask.errors';
import { LEDGER_MODEL, toLedgerModelError, type LedgerModel, type LedgerModelReply } from './ledger-model';

export type LedgerAskInput = { question: string; retryOf?: string };

/** 부른 사람의 헤더(analytics 에 그대로 싣는다)와 브라우저가 끊으면 Anthropic 호출을 멈출 신호. */
export type LedgerAskContext = { authHeaders: Record<string, string>; signal?: AbortSignal };

export type LedgerAskResult =
  | { id: string; status: 'ok'; spec: Record<string, unknown> }
  | { id: string; status: 'invalid'; detail: string }
  | { id: string; status: 'cannot'; detail: string };

const DEFAULT_MODEL = 'claude-opus-5-5';
/** analytics 의 질문 기록이 받는 못 담는 이유의 길이(LedgerRecordBodyDto.cannot) — 넘기면 기록이 400 이다. */
const CANNOT_LIMIT = 400;

/**
 * 고객 장부 질문 → 명세, 한 번의 시도. Claude 를 한 번 부르고 답을 analytics 에 보내 시험 실행·기록한다.
 * 판정(통과·틀림·못 담음)과 기록은 analytics 의 일이다 — ai 는 아무것도 저장하지 않는다.
 * 다시 묻기는 화면이 틀린 시도의 id 를 `retryOf` 로 보내 이 경로를 한 번 더 부르는 것이다.
 */
@Injectable()
export class LedgerAskService {
  constructor(
    @Inject(AnalyticsLedgerClient) private readonly analytics: AnalyticsLedger,
    @Inject(LEDGER_MODEL) private readonly model: LedgerModel,
  ) {}

  async ask(input: LedgerAskInput, ctx: LedgerAskContext): Promise<LedgerAskResult> {
    const previous = input.retryOf ? await this.previousAttempt(input.retryOf, ctx) : undefined;
    // 문법은 매번 analytics 에서 읽는다 — 모델을 부르기 전에 analytics 가 이 사람을 받는지 먼저 확인된다.
    const system = buildLedgerSystemPrompt(await this.analytics.grammar(ctx.authHeaders));
    const userTurn = buildLedgerUserTurn({ question: input.question, today: kstToday(new Date()), previous });

    const message = await this.callModel(system, userTurn, ctx.signal);
    logUsage(message);
    // 거절은 명세 탓이 아니므로 틀린 시도로 적지 않는다.
    if (message.stop_reason === 'refusal') throw refusedByModel();

    // 'max_tokens' 로 끊긴 답도 그대로 읽는다 — 대개 못 읽어 틀린 시도로 적히고, 화면이 다시 묻기를 권한다.
    const reply = parseLedgerReply(textOf(message));
    const outcome = await this.analytics.record(ctx.authHeaders, {
      question: input.question,
      ...replyFields(reply),
      model: message.model,
      ...(input.retryOf ? { retryOf: input.retryOf } : {}),
    });
    return resultOf(outcome, reply);
  }

  /**
   * 앞 시도에서는 명세와 검사기 문구만 가져온다. 앞 시도의 질문은 쓰지 않는다 — 이번 요청이 보낸 질문이 기록에 남을 질문이다.
   * 통과·못 담음은 고칠 것이 없으므로 다시 묻지 않는다.
   */
  private async previousAttempt(retryOf: string, ctx: LedgerAskContext): Promise<{ spec: unknown; detail: string }> {
    const earlier = await this.analytics.detail(ctx.authHeaders, retryOf);
    if (earlier.status !== 'invalid') throw new BadRequestError('다시 물을 수 있는 것은 틀린 시도뿐입니다');
    return { spec: earlier.spec, detail: earlier.detail ?? '' };
  }

  private async callModel(
    system: string,
    userTurn: string,
    signal: AbortSignal | undefined,
  ): Promise<LedgerModelReply> {
    try {
      return await this.model.create(
        {
          model: process.env.LEDGER_AI_MODEL || DEFAULT_MODEL,
          max_tokens: 8000,
          // 고른 모델의 안전 분류기가 거절하면 서버가 대체 모델로 답한다(바쁨·과부하는 대체하지 않고 평소처럼 오류다)
          // — 그래서 기록의 model 은 응답에서 읽는다. 대체를 지원하지 않는 모델을 고르면 모든 요청이 400 → 502 다.
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          output_config: { effort: 'medium' },
          // thinking·temperature 는 보내지 않는다 — 이 모델은 thinking 이 늘 켜져 있고 샘플링 값은 400 이다.
          // 지시문은 재료가 같으면 바이트까지 같아 캐시되는 접두사다. 날짜·질문은 사용자 턴에만 둔다.
          system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content: userTurn }],
        },
        // 어드민 프록시의 60초 벽 안에서 끝내야 한다. 재시도는 화면의 다시 묻기가 한다.
        { signal, timeout: 40_000, maxRetries: 0 },
      );
    } catch (error) {
      throw toLedgerModelError(error);
    }
  }
}

function textOf(message: LedgerModelReply): string {
  return message.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
}

function replyFields(reply: LedgerReply): Pick<LedgerRecordBody, 'spec' | 'cannot'> {
  if (reply.kind === 'spec') return { spec: reply.spec };
  if (reply.kind === 'cannot') return { cannot: reply.reason.slice(0, CANNOT_LIMIT) };
  // 둘 다 없으면 analytics 가 «읽지 못함» 으로 적는다.
  return {};
}

function resultOf(outcome: LedgerQuestionOutcome, reply: LedgerReply): LedgerAskResult {
  if (outcome.status === 'ok') {
    if (reply.kind !== 'spec') throw new Error(`명세 없는 답이 통과로 적혔습니다: ${outcome.id}`);
    return { id: outcome.id, status: 'ok', spec: reply.spec };
  }
  return { id: outcome.id, status: outcome.status, detail: outcome.detail ?? '' };
}

/** 단가는 적지 않는다 — 대체 모델로 답하면 모델마다 값이 달라 product-description 의 고정 단가로는 틀린다. */
function logUsage(message: LedgerModelReply): void {
  console.info('[ai/ledger-ask] usage', {
    stage: 'ask',
    model: message.model,
    inputTokens: message.usage.input_tokens,
    outputTokens: message.usage.output_tokens,
    cacheReadTokens: message.usage.cache_read_input_tokens ?? 0,
    cacheCreationTokens: message.usage.cache_creation_input_tokens ?? 0,
  });
}
