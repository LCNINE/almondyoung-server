'use client';

import { useState } from 'react';
import { cn } from '@/lib/utils/ui';
import {
  RETURN_BUCKETS,
  RETURN_PERIODS,
  type ReturnListConditions,
} from '../../return-list-conditions';
import { FormLine } from '../form-line';
import { CONTROL } from '../screen-styles';

export function SearchForm({
  applied,
  attentionCount,
  onSearch,
}: {
  applied: ReturnListConditions;
  attentionCount: number;
  onSearch: (conditions: ReturnListConditions) => void;
}) {
  const [draft, setDraft] = useState(applied);
  const [shown, setShown] = useState(applied);

  if (JSON.stringify(shown) !== JSON.stringify(applied)) {
    setShown(applied);
    setDraft(applied);
  }

  const change = (next: Partial<ReturnListConditions>) =>
    setDraft({ ...draft, ...next });

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSearch({ ...draft, q: draft.q.trim() });
      }}
    >
      <div className="border-t-2 border-t-[#066d9b]">
        <FormLine label="요청일">
          <span
            role="radiogroup"
            aria-label="요청일"
            className="flex flex-wrap gap-x-2.5 gap-y-1"
          >
            {RETURN_PERIODS.map(({ value, label }) => (
              <label key={value} className="inline-flex items-center gap-1">
                <input
                  type="radio"
                  name="return-period"
                  className="size-3.5 accent-[#0b6ff0]"
                  checked={draft.period === value}
                  onChange={() => change({ period: value })}
                />
                {label}
              </label>
            ))}
          </span>
        </FormLine>
        <FormLine label="구분">
          <select
            aria-label="종류"
            className={CONTROL}
            value={draft.kind}
            onChange={({ target }) =>
              change({
                kind:
                  target.value === 'return' || target.value === 'exchange'
                    ? target.value
                    : '',
              })
            }
          >
            <option value="">종류 전체</option>
            <option value="return">반품</option>
            <option value="exchange">교환</option>
          </select>
          <select
            aria-label="상태"
            className={CONTROL}
            value={draft.bucket}
            onChange={({ target }) => {
              const picked = RETURN_BUCKETS.find(
                ({ value }) => value === target.value
              );

              if (picked) {
                change({ bucket: picked.value });
              }
            }}
          >
            {RETURN_BUCKETS.map(({ value, label }) => (
              <option key={value} value={value}>
                {value === 'attention' && attentionCount > 0
                  ? `${label}(${attentionCount})`
                  : label}
              </option>
            ))}
          </select>
        </FormLine>
        <FormLine label="검색">
          <input
            aria-label="검색어"
            className={cn(CONTROL, 'w-[400px] max-w-full')}
            maxLength={64}
            placeholder="주문번호, 고객명, 회수 송장번호"
            value={draft.q}
            onChange={({ target }) => change({ q: target.value })}
          />
        </FormLine>
      </div>
      <p className="mt-4 mb-2.5 text-center">
        <button
          type="submit"
          className="h-[34px] rounded-[3px] bg-[#0a4b93] px-5 text-[15px] text-white"
        >
          검색
        </button>
      </p>
    </form>
  );
}
