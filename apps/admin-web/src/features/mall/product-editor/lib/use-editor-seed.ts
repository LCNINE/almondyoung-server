'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { EditorDraft } from '../model/editor-draft';
import { applySeed, isAsMade, type EditorSeed } from '../model/start-seed';
import type { LoadedVersion } from './save-plan';
import type { SaveState } from './save-queue';
import { takeSeed } from './seed-store';

const NO_PICKS: ReadonlyMap<string, string> = new Map();

function tellNotUsed({ name, skus }: EditorSeed) {
  toast.error(
    '다른 곳에서 먼저 고친 상품이라서 처음에 쓴 내용을 넣지 않았어요.',
    {
      description: [
        ...(name ? [`쓴 상품명: ${name}`] : []),
        ...(skus.length > 0
          ? [`고른 재고: ${skus.map((sku) => sku.name).join(', ')}`]
          : []),
      ].join('\n'),
      duration: Infinity,
      closeButton: true,
    }
  );
}

export function useEditorSeed(
  versionId: string,
  isBlocked: boolean,
  state: SaveState,
  getRules: () => LoadedVersion['rules'],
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
    let isUsed = false;

    edit((draft) => {
      if (!isAsMade(draft, getRules())) {
        return draft;
      }

      isUsed = true;
      const next = applySeed(draft, seed);
      next.rows.forEach(({ key, sku }) => sku && seeded.set(key, sku.id));

      return next;
    });

    if (!isUsed) {
      tellNotUsed(seed);

      return;
    }

    setIsSeeded(true);

    if (seed.skus.length > 0) {
      setPicks(seeded);
      toast(
        seed.name ? '이제 가격을 써 주세요.' : '이제 상품명과 가격을 써 주세요.'
      );
    }
  }, [versionId, isBlocked, getRules, edit]);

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
