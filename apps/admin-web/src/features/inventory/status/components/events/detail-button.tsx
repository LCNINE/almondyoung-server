'use client';

import { useEffect, useRef } from 'react';
import { LIST_SMALL } from '@/components/common/list-styles';

export function DetailButton({
  name,
  returning,
  onReturned,
  onOpen,
}: {
  name: string | null;
  returning: boolean;
  onReturned: () => void;
  onOpen: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!returning) return;

    if (document.activeElement?.contains(ref.current)) ref.current?.focus();

    onReturned();
  }, [returning, onReturned]);

  return (
    <button
      ref={ref}
      type="button"
      className={LIST_SMALL}
      aria-label={name ? `${name} 상세` : undefined}
      onClick={onOpen}
    >
      상세
    </button>
  );
}
