'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { EditorDraft } from '../model/editor-draft';
import { applySeed } from '../model/start-seed';
import type { SaveState } from './save-queue';
import { takeSeed } from './seed-store';

export function useEditorSeed(
  versionId: string,
  isBlocked: boolean,
  state: SaveState,
  areSkusLinked: (skuIds: string[]) => boolean,
  edit: (change: (draft: EditorDraft) => EditorDraft) => void
) {
  const nameRef = useRef<HTMLInputElement>(null);
  const [isSeeded, setIsSeeded] = useState(false);
  const [linking, setLinking] = useState<string[]>([]);

  useLayoutEffect(() => {
    const seed = isBlocked ? null : takeSeed(versionId);

    if (!seed) {
      return;
    }

    edit((draft) => applySeed(draft, seed));
    setIsSeeded(true);

    if (seed.skus.length > 0) {
      setLinking(seed.skus.map(({ id }) => id));
      toast(
        seed.name ? '이제 가격을 써 주세요.' : '이제 상품명과 가격을 써 주세요.'
      );
    }
  }, [versionId, isBlocked, edit]);

  useEffect(() => {
    if (linking.length > 0 && state === 'saved' && areSkusLinked(linking)) {
      setLinking([]);
      toast('고른 재고를 연결했어요.');
    }
  }, [linking, state, areSkusLinked]);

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
