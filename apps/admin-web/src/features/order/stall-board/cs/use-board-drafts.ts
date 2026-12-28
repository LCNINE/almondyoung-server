import { useCallback, useEffect, useRef, useState } from 'react';
import { clearSafeContactDrafts } from '@/features/cs/order-lookup/contact-draft-recovery';
import { markCsDraftSignedOut } from '@/features/cs/order-lookup/cs-draft-owner';
import { emptyCsDraft, type CsDrafts, type SetCsDraft } from './cs-drafts';

/**
 * 정체 보드에서 주문마다 적던 글. 주문이나 단계를 옮겨 다녀도 남고, 담당자가 바뀌면 비운다.
 * 바꾼 결과를 바로 알아야 늦은 응답이 새 글을 지우지 않으므로, 값은 ref 가 들고 state 는 다시 그리기만 맡는다.
 */
export function useBoardDrafts(userId: string | undefined): {
  drafts: CsDrafts;
  setDraft: SetCsDraft;
} {
  const drafts = useRef<CsDrafts>({});
  const owner = useRef<string | undefined>(undefined);
  const generation = useRef(0);
  const [, redraw] = useState(0);

  if (owner.current && owner.current !== userId) {
    drafts.current = {};
    generation.current += 1;
  }
  owner.current = userId;
  const current = generation.current;

  const setDraft = useCallback<SetCsDraft>(
    (id, change) => {
      // 앞 담당자의 화면이 붙잡고 있던 함수다 — 늦은 응답을 새 담당자 글에 쓰지 않는다
      if (generation.current !== current) return;

      const before = drafts.current[id] ?? emptyCsDraft();
      const after = change(before);
      if (after === before) return;

      drafts.current = { ...drafts.current, [id]: after };
      redraw((count) => count + 1);
    },
    [current]
  );

  const lastUserId = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (lastUserId.current && !userId) markCsDraftSignedOut(lastUserId.current);
    lastUserId.current = userId;
    if (!userId) return;

    return () => clearSafeContactDrafts(userId);
  }, [userId]);

  return { drafts: drafts.current, setDraft };
}
