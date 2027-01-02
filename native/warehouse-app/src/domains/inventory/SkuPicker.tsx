import { useId, useState } from 'react';
import { Button } from '../../core/design/Button';
import {
  remembered,
  useRememberedState,
  type Remembered,
} from '../../core/design/rememberedState';
import { SkuInfoSheet, SkuThumbnail } from './SkuInfoSheet';
import { useSkuSearch } from './useSkuSearch';
import type { SkuSearchItem } from './types';

export type SelectedSku = Pick<
  SkuSearchItem,
  'id' | 'code' | 'name' | 'optionKey'
>;
export interface SkuPickerMemory {
  term: Remembered<string>;
  search: Remembered<string>;
  offset: Remembered<number>;
}

export function skuPickerMemory(): SkuPickerMemory {
  return {
    term: remembered(''),
    search: remembered(''),
    offset: remembered(0),
  };
}

export function SkuPicker({
  disabled,
  onSelect,
  memory,
}: {
  disabled?: boolean;
  onSelect: (sku: SelectedSku) => void;
  /** 주면 화면을 떠났다 돌아와도 검색어와 결과 쪽수를 이어 간다. */
  memory?: SkuPickerMemory;
}) {
  const id = useId();
  const [term, setTerm] = useRememberedState(memory?.term, '');
  const [search, setSearch] = useRememberedState(memory?.search, '');
  const [offset, setOffset] = useRememberedState(memory?.offset, 0);
  const [viewing, setViewing] = useState<SkuSearchItem | null>(null);
  const result = useSkuSearch({
    search,
    limit: 20,
    offset,
    sortBy: 'code',
    sortOrder: 'asc',
  });
  const blocked =
    disabled ||
    !search ||
    term.trim() !== search ||
    result.isFetching ||
    result.isPlaceholderData ||
    result.isError;

  return (
    <section className="space-y-2 rounded-xl border border-[#e4e4e7] bg-white p-4">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (disabled) return;
          setOffset(0);
          setSearch(term.trim());
        }}
      >
        <label htmlFor={id} className="sr-only">
          상품명·코드 검색
        </label>
        <input
          id={id}
          disabled={disabled}
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          placeholder="상품명·코드 검색"
          className="min-w-0 flex-1 rounded-lg border border-[#e4e4e7] bg-white px-3 py-2.5 text-sm text-[#27272a]"
        />
        <Button type="submit" disabled={disabled || !term.trim()}>
          검색
        </Button>
      </form>
      {result.isFetching && <p role="status">상품을 찾고 있어요.</p>}
      {result.isError && (
        <div role="alert">
          상품을 확인하지 못했어요.{' '}
          <Button
            type="button"
            disabled={disabled}
            onClick={() => void result.refetch()}
          >
            다시 확인
          </Button>
        </div>
      )}
      {!blocked && result.data?.total === 0 && <p>검색 결과가 없어요.</p>}
      <ul className="space-y-1">
        {result.data?.items.map((sku) => (
          <li
            key={sku.id}
            className={
              disabled
                ? 'flex items-center justify-between gap-2 border-b border-[#e4e4e7] py-2'
                : 'flex cursor-pointer items-center justify-between gap-2 border-b border-[#e4e4e7] px-1 py-2 hover:bg-[#eff6ff]'
            }
            onClick={() => {
              if (!disabled) {
                setViewing(sku);
              }
            }}
          >
            <button
              type="button"
              disabled={disabled}
              aria-label={`${sku.name} 상품 정보`}
              className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:cursor-default"
            >
              <SkuThumbnail
                fileIds={sku.imageFileIds}
                className="size-12 flex-none"
              />
              <span className="min-w-0">
                {sku.name}
                <span className="block text-xs text-[#71717a]">
                  {sku.code}
                  {sku.optionKey ? ` · ${sku.optionKey}` : ''}
                </span>
              </span>
            </button>
            <span
              className="flex-none"
              onClick={(event) => event.stopPropagation()}
            >
              <Button
                type="button"
                aria-label={`${sku.name} 선택`}
                disabled={!!blocked}
                onClick={() => onSelect(sku)}
              >
                선택
              </Button>
            </span>
          </li>
        ))}
      </ul>
      {search && (result.data?.total ?? 0) > 20 && (
        <div className="flex gap-2">
          <Button
            type="button"
            disabled={!!blocked || offset === 0}
            onClick={() => setOffset((v) => Math.max(0, v - 20))}
          >
            이전
          </Button>
          <Button
            type="button"
            disabled={!!blocked || offset + 20 >= (result.data?.total ?? 0)}
            onClick={() => setOffset((v) => v + 20)}
          >
            다음
          </Button>
        </div>
      )}
      {viewing && (
        <SkuInfoSheet
          sku={viewing}
          canSelect={!blocked}
          onSelect={() => {
            onSelect(viewing);
            setViewing(null);
          }}
          onClose={() => setViewing(null)}
        />
      )}
    </section>
  );
}
