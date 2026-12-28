'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { EditorDraft } from '../model/editor-draft';
import { applySeed } from '../model/start-seed';
import type { SaveState } from './save-queue';
import { takeSeed } from './seed-store';

const NO_PICKS: ReadonlyMap<string, string> = new Map();

export function useEditorSeed(
  versionId: string,
  isBlocked: boolean,
  state: SaveState,
  arePicksLinked: (skuIdByRowKey: ReadonlyMap<string, string>) => boolean,
  edit: (change: (draft: EditorDraft) => EditorDraft) => void
) {
  const nameRef = useRef<HTMLInputElement>(null);
  const [isSeeded, setIsSeeded] = useState(false);
  const [picks, setPicks] = useState(NO_PICKS);

  useLayoutEffect(() => {
    const seed = isBlocked ? null : takeSeed(versionId);

    if (!seed) {
      return;
    }

    const seeded = new Map<string, string>();

    edit((draft) => {
      const next = applySeed(draft, seed);
      next.rows.forEach(({ key, sku }) => sku && seeded.set(key, sku.id));

      return next;
    });
    setIsSeeded(true);

    if (seed.skus.length > 0) {
      setPicks(seeded);
      toast(
        seed.name ? '이제 가격을 써 주세요.' : '이제 상품명과 가격을 써 주세요.'
      );
    }
  }, [versionId, isBlocked, edit]);

  useEffect(() => {
    if (picks.size === 0 || state !== 'saved') {
      return;
    }

    setPicks(NO_PICKS);

    if (arePicksLinked(picks)) {
      toast('고른 재고를 연결했어요.');
    }
  }, [picks, state, arePicksLinked]);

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
