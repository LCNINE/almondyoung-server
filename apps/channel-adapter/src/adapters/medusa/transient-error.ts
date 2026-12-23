/**
 * Medusa 가 잠깐 못 받는 상태인지 판정한다. 배포·재기동 공백처럼 저절로 풀리는 실패라
 * 워커가 장기 스케줄로 재시도한다.
 *
 * 문자열이 아니라 status 로 고른다 — SDK 가 문구를 바꾸면 조용히 안 걸린다.
 * status 는 `medusa.client.ts` 의 rethrow 가 `cause` 로 넘긴 원본 FetchError 에 있다.
 */

const TRANSIENT_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

/** adapter 가 Medusa 보다 먼저 배포돼 라우트가 아직 없는 404. `medusa.client.ts` 가 단다. */
export const MEDUSA_ROUTE_MISSING = 'MEDUSA_ROUTE_MISSING';

/** 성공 상태인데 본문이 끊겨 결과를 못 읽었다(재기동). 다시 보내도 안전한 요청에만 단다. */
export const MEDUSA_INCOMPLETE_RESPONSE = 'MEDUSA_INCOMPLETE_RESPONSE';

/** 같은 상품을 다른 요청이 바꾸는 중이라 Medusa 가 잠금을 기다리다 409 를 줬다. */
export const MEDUSA_LOCK_BUSY = 'MEDUSA_LOCK_BUSY';

/** 연결이 맺히지도 못한 경우 — status 가 없다. */
const TRANSIENT_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  'ENOTFOUND',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  MEDUSA_ROUTE_MISSING,
  MEDUSA_INCOMPLETE_RESPONSE,
  MEDUSA_LOCK_BUSY,
]);

/** 깊이 제한이 순환 cause 를 끊는다. */
function* causeChain(error: unknown, maxDepth = 5): Generator<Record<string, unknown>> {
  let current = error;
  for (let depth = 0; depth < maxDepth; depth += 1) {
    if (typeof current !== 'object' || current === null) return;
    yield current as Record<string, unknown>;
    current = (current as { cause?: unknown }).cause;
  }
}

export function isTransientMedusaError(error: unknown): boolean {
  for (const node of causeChain(error)) {
    const status = node.status ?? node.statusCode;
    if (typeof status === 'number' && TRANSIENT_STATUSES.has(status)) return true;

    const code = node.code;
    if (typeof code === 'string' && TRANSIENT_CODES.has(code)) return true;
  }
  return false;
}

export function isMedusaNotFound(error: unknown): boolean {
  for (const node of causeChain(error)) {
    if ((node.status ?? node.statusCode) === 404) {
      return node.code !== MEDUSA_ROUTE_MISSING;
    }
  }

  return false;
}
