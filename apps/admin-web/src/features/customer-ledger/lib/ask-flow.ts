import type { LedgerAskResult } from '@/lib/api/domains/ai/ledger-ask';
import type { LedgerExample } from '@/lib/api/domains/analytics/ledger';

/** 글로 물은 결과. ok 의 항목은 예시와 같은 모양이라 화면이 같은 길로 답을 그린다. */
export type AskOutcome =
  | { kind: 'ok'; item: LedgerExample }
  | { kind: 'cannot'; reason: string }
  | { kind: 'failed'; detail: string };

/**
 * 한 번 묻고, 명세가 틀렸으면 그 시도의 id 를 `retryOf` 로 한 번만 더 묻는다. 그래도 틀리면 실패다.
 * 세 번째는 묻지 않는다 — AI 를 부를 때마다 돈이 들고, 두 번 틀린 질문은 세 번째도 틀리기 쉽다.
 * `ask` 가 던지면 그대로 던진다(훅의 error 가 된다).
 */
export async function askLedger(
  ask: (question: string, retryOf?: string) => Promise<LedgerAskResult>,
  question: string
): Promise<AskOutcome> {
  let result = await ask(question);
  if (result.status === 'invalid') result = await ask(question, result.id);

  switch (result.status) {
    case 'ok':
      return {
        kind: 'ok',
        item: { id: result.id, question, spec: result.spec },
      };
    case 'cannot':
      return { kind: 'cannot', reason: result.detail };
    case 'invalid':
      return { kind: 'failed', detail: result.detail };
  }
}
