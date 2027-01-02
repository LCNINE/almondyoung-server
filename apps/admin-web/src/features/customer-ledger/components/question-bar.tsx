'use client';

import type { LedgerExample } from '@/lib/api/domains/analytics/ledger';
import { cn } from '@/lib/utils/ui';

export function QuestionBar({
  examples,
  selectedId,
  onSelect,
}: {
  examples: LedgerExample[];
  selectedId: string | null;
  onSelect: (example: LedgerExample) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {examples.map((example) => {
        const selected = example.id === selectedId;
        return (
          <button
            key={example.id}
            type="button"
            title={example.question}
            aria-pressed={selected}
            onClick={() => onSelect(example)}
            className={cn(
              'cursor-pointer rounded-full border px-3 py-1.5 text-sm transition-colors',
              selected
                ? 'border-orange-500 bg-orange-50 font-medium text-orange-700'
                : 'border-gray-300 bg-white text-gray-700 hover:border-gray-400'
            )}
          >
            {example.spec.title ?? example.question}
          </button>
        );
      })}
    </div>
  );
}
