'use client';

import { Check } from 'lucide-react';
import { cn } from '@/lib/utils/ui';
import type { RemainingItem, RemainingKey } from '../model/remaining';
import { RequiredMark } from './editor-card';

const COUNTED: RemainingKey[] = ['price', 'stock'];

type Props = {
  items: RemainingItem[];
  onGo: (key: RemainingKey) => void;
};

export function RemainingList({ items, onGo }: Props) {
  const left = items.filter((item) => item.missing > 0).length;

  return (
    <nav
      aria-label="남은 일"
      className="shadow-card sticky top-24 rounded-lg bg-white p-4"
    >
      <p className="text-sm font-bold" aria-live="polite">
        {left > 0 ? `${left}가지 남았어요` : '모두 채웠어요'}
      </p>
      <ul className="mt-3 flex flex-col gap-1">
        {items.map((item) => (
          <li key={item.key}>
            <button
              type="button"
              className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-gray-50"
              onClick={() => onGo(item.key)}
            >
              {item.missing > 0 ? (
                <span
                  aria-hidden
                  className="size-4 shrink-0 rounded-full border border-gray-300"
                />
              ) : (
                <Check
                  aria-label="채움"
                  className="size-4 shrink-0 text-[#1c84c6]"
                />
              )}
              <span>
                {item.label}
                {item.required && <RequiredMark />}
              </span>
              {item.missing > 0 && (
                <span
                  className={cn(
                    'ml-auto text-xs text-gray-500',
                    !COUNTED.includes(item.key) && 'sr-only'
                  )}
                >
                  {COUNTED.includes(item.key)
                    ? `${item.missing}개 남음`
                    : '비어 있음'}
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-gray-500">* 표시는 꼭 채워야 해요.</p>
    </nav>
  );
}
