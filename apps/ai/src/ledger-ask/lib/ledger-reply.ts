/**
 * 모델의 답 글에서 JSON 객체 하나를 읽는다.
 *
 * 구조화 출력으로 묶지 않으므로 모델이 앞뒤에 글이나 코드 울타리를 붙일 수 있다 — 그래서 글 전체가
 * JSON 이 아니면 첫 `{` 부터 마지막 `}` 까지를 읽는다. 명세의 모양 검사는 analytics 의 일이라
 * 여기서는 «객체인가» 와 «못 담음인가» 만 가른다. 못 읽은 답도 틀린 시도로 기록되므로 던지지 않는다.
 */
export type LedgerReply =
  | { kind: 'spec'; spec: Record<string, unknown> }
  | { kind: 'cannot'; reason: string }
  | { kind: 'unreadable' };

const UNREADABLE: LedgerReply = { kind: 'unreadable' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** JSON 이 아니면 undefined. JSON 의 null 과 구별하려고 감싸서 돌려준다. */
function tryJson(text: string): { value: unknown } | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return { value };
  } catch {
    return undefined;
  }
}

export function parseLedgerReply(text: string): LedgerReply {
  const trimmed = text.trim();
  // 글 전체가 JSON 이면 그것이 답이다 — 배열·글자·수 같은 «객체 아닌 JSON» 이 안쪽 객체로 읽히지 않게 먼저 본다.
  let parsed = tryJson(trimmed);
  if (parsed === undefined) {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start < 0 || end < start) return UNREADABLE;
    parsed = tryJson(trimmed.slice(start, end + 1));
  }
  if (parsed === undefined || !isRecord(parsed.value)) return UNREADABLE;

  const reply = parsed.value;
  if ('cannot' in reply) {
    const reason = reply.cannot;
    if (typeof reason !== 'string' || reason.trim().length === 0) return UNREADABLE;
    return { kind: 'cannot', reason: reason.trim() };
  }
  return { kind: 'spec', spec: reply };
}
