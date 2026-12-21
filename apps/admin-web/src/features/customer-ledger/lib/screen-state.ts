import { isCustomError } from '@/lib/api/customError';
import type { LedgerRun } from '@/lib/services/analytics/ledger';
import type { AskOutcome } from './ask-flow';

/** 계산기가 꺼져 있을 때 서버가 주는 문구(ledger-query.runner.ts). 다른 503(서버가 막 떴을 때 등)과 이것으로 가른다. */
const SERVER_OFF = '고객 장부 질의가 켜져 있지 않습니다';

function serverText(error: unknown): unknown {
  const body: unknown = isCustomError(error) ? error.response : undefined;
  return typeof body === 'object' && body !== null && 'message' in body
    ? body.message
    : undefined;
}

/** 오류를 화면의 한 줄로. null 이면 띄우지 않는다. */
export function screenMessage(error: unknown): string | null {
  const status = isCustomError(error) ? error.statusCode : null;
  // 403 은 공용 권한 안내가 처리한다.
  if (status === 403) return null;
  if (status === 400 && isCustomError(error)) return error.message;
  // 422·502 는 글로 물을 때(ai 앱)만 난다.
  if (status === 422) return 'AI 가 이 질문을 처리하지 않았습니다';
  if (status === 429)
    return '다른 질문을 계산하고 있습니다. 잠시 뒤 다시 눌러 주세요';
  if (status === 502) return '질문을 읽지 못했습니다. 잠시 뒤 다시 물어 주세요';
  if (status === 503 && serverText(error) === SERVER_OFF)
    return '고객 장부 질의가 꺼져 있습니다';
  return '답을 가져오지 못했습니다';
}

/**
 * 지금 그릴 답. 새 답이 없으면(받는 중이거나 오류) 같은 질문의 앞 답을 남긴다.
 * 질문이 바뀌었으면 남기지 않는다 — 새 질문 아래 앞 질문의 숫자가 보이면 틀린 답이다.
 */
export function shownRun(
  last: LedgerRun | null,
  current: LedgerRun | null,
  specId: string
): LedgerRun | null {
  if (current?.specId === specId) return current;
  if (last?.specId === specId) return last;
  return null;
}

/** 질문 글의 한도 — ai 앱이 받는 것과 같다(ledger-ask.dto.ts). */
export const LEDGER_QUESTION_MAX = 500;

/** 물을 수 있는 글인가. 앞뒤 공백은 서버도 지운다. */
export function canAsk(text: string): boolean {
  const length = text.trim().length;
  return length >= 1 && length <= LEDGER_QUESTION_MAX;
}

/**
 * 글로 물은 결과 중 입력 칸 둘레에 띄울 한 줄. 담을 수 없는 질문은 안내(회색)이지 오류가 아니다.
 * 명세로 옮기지 못한 건 서버의 상세(검증 오류)를 보이지 않는다 — 직원이 고칠 수 있는 건 질문뿐이다.
 * `retry` 는 [다시] 를 보일지다. 두 번 묻고도 틀린 질문(failed)은 같은 글을 다시 보내면 모델을 두 번 더 부를 뿐이라 숨긴다.
 */
export function askNotice({
  outcome,
  error,
}: {
  outcome: AskOutcome | undefined;
  error: unknown;
}): { tone: 'info' | 'error'; text: string; retry: boolean } | null {
  if (error) {
    const text = screenMessage(error);
    return text ? { tone: 'error', text, retry: true } : null;
  }
  if (outcome?.kind === 'cannot')
    return { tone: 'info', text: outcome.reason, retry: false };
  if (outcome?.kind === 'failed')
    return {
      tone: 'error',
      text: '질문을 명세로 옮기지 못했습니다. 다르게 물어 주세요',
      retry: false,
    };
  return null;
}

/**
 * 계산 쪽에 띄울 오류 줄 하나. 질문 계산(run)의 오류가 먼저다 — 예시 목록의 오류가 그것을 가리면 답이 왜 안 나오는지
 * 안 보이고 [다시] 가 엉뚱한 것을 다시 부른다. 예시 오류는 계산 오류가 없을 때만 띄운다. `which` 로 [다시] 가 부를 것을 고른다.
 * 오류가 없는 쪽은 null 을 넘긴다.
 */
export function computeError({
  run,
  examples,
}: {
  run: unknown;
  examples: unknown;
}): { which: 'run' | 'examples'; text: string } | null {
  const runText = run ? screenMessage(run) : null;
  if (runText) return { which: 'run', text: runText };
  const examplesText = examples ? screenMessage(examples) : null;
  return examplesText ? { which: 'examples', text: examplesText } : null;
}
