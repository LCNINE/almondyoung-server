import type { ContactOutcome } from '@/lib/api/domains/orders/order-cs.shape';

export interface ContactDraft {
  /** 이 글의 요청 id — 응답을 못 받아 다시 눌러도 한 번만 남는다 */
  requestId: string;
  outcome: ContactOutcome | null;
  body: string;
  followUpOn: string;
  outcomeUnknown?: boolean;
  sent?: {
    outcome: ContactOutcome;
    body: string;
    followUpOn: string | null;
  };
  keepRequestId?: boolean;
}
export function contactAttemptKey(draft: ContactDraft): string {
  return JSON.stringify([
    draft.requestId,
    draft.outcome,
    draft.body,
    draft.followUpOn,
  ]);
}
/** base 는 고치기 시작할 때 본 메모 */
export interface MemoDraft {
  text: string;
  base: string;
  outcomeUnknown?: boolean;
  sent?: string;
}
export interface CsDraft {
  contact: ContactDraft;
  memo: MemoDraft | null;
}
/** 주문마다 적던 글. 목록이 다시 읽히거나 단계를 옮겨 다녀도 남게 보드가 들고 있다. */
export type CsDrafts = Record<string, CsDraft>;
export type SetCsDraft = (
  salesOrderId: string,
  change: (draft: CsDraft) => CsDraft
) => void;

export const emptyContactDraft = (): ContactDraft => ({
  requestId: crypto.randomUUID(),
  outcome: null,
  body: '',
  followUpOn: '',
});
export const emptyCsDraft = (): CsDraft => ({
  contact: emptyContactDraft(),
  memo: null,
});

/** 보낼 때 본 글이 그대로일 때만 바꾼다. 그 사이 새로 썼으면 `current` 를 그대로 돌려준다. */
export function withContact(
  current: CsDraft,
  contact: ContactDraft,
  expectedRequestId?: string,
  expectedAttempt?: string
): CsDraft {
  if (expectedRequestId && current.contact.requestId !== expectedRequestId) {
    return current;
  }
  if (
    expectedAttempt &&
    contactAttemptKey(current.contact) !== expectedAttempt
  ) {
    return current;
  }

  return { ...current, contact };
}

export function withMemo(
  current: CsDraft,
  memo: MemoDraft | null,
  expected?: MemoDraft
): CsDraft {
  if (
    expected &&
    (current.memo?.text !== expected.text ||
      current.memo.base !== expected.base)
  ) {
    return current;
  }

  return { ...current, memo };
}
