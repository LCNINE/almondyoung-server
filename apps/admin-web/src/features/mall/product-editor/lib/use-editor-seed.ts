'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { EditorDraft } from '../model/editor-draft';
import { applySeed } from '../model/start-seed';
import { takeSeed } from './seed-store';

export function useEditorSeed(
  versionId: string,
  edit: (change: (draft: EditorDraft) => EditorDraft) => void
) {
  const nameRef = useRef<HTMLInputElement>(null);
  const [isSeeded, setIsSeeded] = useState(false);

  useLayoutEffect(() => {
    const seed = takeSeed(versionId);

    if (!seed) {
      return;
    }

    edit((draft) => applySeed(draft, seed));
    setIsSeeded(true);

    if (seed.skus.length > 0) {
      toast(
        seed.name
          ? '재고를 연결해 두었어요. 이제 가격을 써 주세요.'
          : '재고를 연결해 두었어요. 이제 상품명과 가격을 써 주세요.'
      );
    }
  }, [versionId, edit]);

  useEffect(() => {
    const field = nameRef.current;

    if (!isSeeded || !field) {
      return;
    }

    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }, [isSeeded]);

  return nameRef;
}
