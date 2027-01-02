'use client';

import { Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils/ui';
import type { RemainingItem, RemainingKey } from '../model/remaining';
import { RequiredMark } from './editor-card';

const COUNTED: RemainingKey[] = ['price', 'stock'];

type Props = {
  items: RemainingItem[];
  onGo: (key: RemainingKey) => void;
  onRecheck: () => void;
};

function titleOf(left: number, unknown: number): string {
  if (left > 0) {
    return `${left}가지 남았어요`;
  }

  return unknown > 0 ? '확인하지 못한 곳이 있어요' : '모두 채웠어요';
}

export function RemainingList({ items, onGo, onRecheck }: Props) {
  const left = items.filter((item) => item.missing > 0).length;
  const unknown = items.filter((item) => item.unknown);

  return (
    <nav
      aria-label="남은 일"
      className="shadow-card sticky top-(--editor-top) rounded-lg bg-white p-4"
    >
      <p className="text-sm font-bold" aria-live="polite">
        {titleOf(left, unknown.length)}
      </p>
      <ul className="mt-3 flex flex-col gap-1">
        {items.map((item) => (
          <li key={item.key}>
            <button
              type="button"
              className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-gray-50"
              onClick={() => onGo(item.key)}
            >
              {item.missing > 0 || item.unknown ? (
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
              {item.unknown && (
                <span className="ml-auto text-xs text-gray-500">
                  확인 못 함
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
      {unknown.length > 0 && (
        <div className="mt-3 flex flex-col items-start gap-2 border-t pt-3 text-xs text-gray-700">
          <p>
            {unknown.map((item) => item.label).join(', ')}
            {' 정보를 읽지 못했어요. 볼 권한이 없을 수 있어요.'}
          </p>
          <Button type="button" size="sm" variant="outline" onClick={onRecheck}>
            다시 확인하기
          </Button>
        </div>
      )}
      <p className="mt-3 text-xs text-gray-500">* 표시는 꼭 채워야 해요.</p>
    </nav>
  );
}
