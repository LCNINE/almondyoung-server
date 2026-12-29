'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { LIST_SMALL } from '@/components/common/list-styles';

export function DetailButton({
  name,
  label = name ? `${name} 상세` : undefined,
  returning,
  className = LIST_SMALL,
  children = '상세',
  onReturned,
  onOpen,
}: {
  name?: string | null;
  label?: string;
  returning: boolean;
  className?: string;
  children?: ReactNode;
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
      className={className}
      aria-label={label}
      onClick={onOpen}
    >
      {children}
    </button>
  );
}
