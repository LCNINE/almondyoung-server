import { client } from '@/lib/api/client';
import type { LedgerSpecView } from '@/lib/api/domains/analytics/ledger';

/**
 * 한 번의 시도가 받은 판정. `id` 는 analytics 의 질문 기록 id 다.
 * invalid 면 그 id 를 `retryOf` 로 보내 한 번 더 물을 수 있다(ask-flow.ts).
 */
export type LedgerAskResult =
  | { id: string; status: 'ok'; spec: LedgerSpecView }
  | { id: string; status: 'invalid'; detail: string }
  | { id: string; status: 'cannot'; detail: string };

/**
 * ai 앱 프록시(app/api/proxy/ai). fetch 가 아니라 공용 client 로 부른다 — 실패가 상태 코드와 서버 문구를 든
 * CustomError 로 와서 screenMessage 가 그대로 읽고, 403 이면 공용 권한 안내 이벤트가 난다.
 * 멱등 키 없는 POST 라 client 가 5xx 에 다시 보내지 않는다(다시 보내면 AI 를 한 번 더 부른다).
 */
const BASE = '/proxy/ai/ledger';

export const ledgerAskApi = {
  ask: async (question: string, retryOf?: string): Promise<LedgerAskResult> => {
    const response = await client.post<LedgerAskResult>(`${BASE}/ask`, {
      question,
      ...(retryOf === undefined ? {} : { retryOf }),
    });
    return response.data;
  },
};
