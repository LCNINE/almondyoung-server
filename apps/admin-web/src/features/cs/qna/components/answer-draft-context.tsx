'use client';

import { createContext, useContext, useState, type ReactNode } from 'react';

type AnswerDraft = {
  pending: string | null;
  load: (text: string) => void;
  clear: () => void;
};

const AnswerDraftContext = createContext<AnswerDraft | null>(null);

export function AnswerDraftProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<string | null>(null);

  return (
    <AnswerDraftContext.Provider
      value={{ pending, load: setPending, clear: () => setPending(null) }}
    >
      {children}
    </AnswerDraftContext.Provider>
  );
}

export function useAnswerDraft() {
  const draft = useContext(AnswerDraftContext);

  if (!draft) {
    throw new Error('useAnswerDraft 는 AnswerDraftProvider 안에서만 쓴다');
  }

  return draft;
}
