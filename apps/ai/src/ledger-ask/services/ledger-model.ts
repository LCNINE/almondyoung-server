import Anthropic from '@anthropic-ai/sdk';
import type {
  BetaContentBlock,
  BetaStopReason,
  BetaUsage,
  MessageCreateParamsNonStreaming,
} from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { TooManyRequestsError, UpstreamUnavailableError } from '@app/shared';
import { getAnthropicClient } from '../../product-description/services/anthropic';

/** Nest 주입 토큰. 스펙은 가짜를 넣는다 — 테스트가 진짜 API 를 부르지 않게. */
export const LEDGER_MODEL = Symbol('LEDGER_MODEL');

export type LedgerModelParams = MessageCreateParamsNonStreaming;
export type LedgerModelOptions = Anthropic.RequestOptions;

/** 응답에서 읽는 칸만. 진짜 BetaMessage 는 이 모양을 넉넉히 채운다. */
export type LedgerModelReply = {
  model: string;
  stop_reason: BetaStopReason | null;
  content: BetaContentBlock[];
  usage: Pick<BetaUsage, 'input_tokens' | 'output_tokens' | 'cache_read_input_tokens' | 'cache_creation_input_tokens'>;
};

export type LedgerModel = {
  create(params: LedgerModelParams, options: LedgerModelOptions): Promise<LedgerModelReply>;
};

/**
 * 진짜 클라이언트는 부를 때 꺼낸다 — 키가 없으면 getAnthropicClient 가 503 을 던지는데, 부팅 때 꺼내면
 * 키 없는 로컬에서 ai 앱이 통째로 안 뜬다.
 */
export const ledgerModelProvider = {
  provide: LEDGER_MODEL,
  useValue: {
    create: (params, options) => getAnthropicClient().beta.messages.create(params, options),
  } satisfies LedgerModel,
};

/**
 * Anthropic 쪽 실패만 상태로 옮긴다 — product-description 의 toAnthropicErrorResponse 와 같은 뜻(429 → 429, 그 밖 → 502).
 * 그 밖의 예외(키 없음 503 등)는 그대로 돌려준다.
 */
export function toLedgerModelError(error: unknown): unknown {
  if (error instanceof Anthropic.RateLimitError) {
    return new TooManyRequestsError('AI 요청이 몰려 있습니다. 잠시 후 다시 시도해주세요.');
  }
  if (error instanceof Anthropic.APIError) {
    // SDK 가 APIError.status 를 any 로 선언해 둬서 좁혀 준다. 값 자체는 HTTP 상태코드다(끊김·시간 초과는 undefined).
    const status = error.status as number | undefined;
    console.error('[ai/ledger-ask] Anthropic API 오류', {
      status,
      message: error.message.slice(0, 500),
      body: JSON.stringify(error.error ?? {}).slice(0, 1500),
    });
    return new UpstreamUnavailableError(`AI 호출에 실패했습니다. (${status ?? '연결'})`);
  }
  return error;
}
