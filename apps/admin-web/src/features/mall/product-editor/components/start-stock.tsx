'use client';

import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { useDebounced } from '@/hooks/use-debounced';
import { usePermissionCheck } from '@/hooks/use-permission';
import { useReplaceVersionPricingRules } from '@/lib/services/products/mutations';
import {
  SKU_QUERY_LIMIT,
  explainSkuError,
  readSkusByName,
  toSkuQuery,
} from '../lib/find-skus';
import type { StartDraft } from '../lib/use-start-draft';
import type { NamedSku } from '../model/match-sku';
import { readStockSeed } from '../model/start-seed';
import { EditorCard } from './editor-card';
import { SkuLine, SkuResults, useSkuResults } from './sku-results';

const PICK_ALL_LIMIT = 500;

export type StockPick = NamedSku & { code: string };

type Props = {
  start: StartDraft;
  picks: StockPick[];
  onPicksChange: (change: (picks: StockPick[]) => StockPick[]) => void;
};

function addPicks(picks: StockPick[], added: StockPick[]): StockPick[] {
  const ids = new Set(picks.map((sku) => sku.id));

  return [
    ...picks,
    ...added
      .filter((sku) => !ids.has(sku.id))
      .map(({ id, name, code }) => ({ id, name, code })),
  ];
}

export function StartStock({ start, picks, onPicksChange }: Props) {
  const [text, setText] = useState('');
  const [isPickingAll, setIsPickingAll] = useState(false);
  const bulkPick = useRef(0);
  const { error } = start.creating;
  const { blockedReason } = usePermissionCheck();
  const optionsReason =
    picks.length > 1 ? blockedReason(useReplaceVersionPricingRules) : null;
  const q = toSkuQuery(useDebounced(text, 300));
  const results = useSkuResults(q, q !== '');
  const isStale = !results.data || results.problem !== null;
  const pickedIds = new Set(picks.map((sku) => sku.id));
  const { seed, repeated } = readStockSeed(
    picks.map(({ id, name }) => ({ id, name }))
  );
  const isBusy = start.isLocked;

  useEffect(
    () => () => {
      bulkPick.current += 1;
    },
    []
  );

  function dropBulkPick() {
    bulkPick.current += 1;
    setIsPickingAll(false);
  }

  function drop(id: string) {
    dropBulkPick();
    onPicksChange((current) => current.filter((sku) => sku.id !== id));
  }

  async function pickAll() {
    const turn = bulkPick.current + 1;
    bulkPick.current = turn;
    setIsPickingAll(true);

    try {
      const found = await readSkusByName(q);

      if (turn === bulkPick.current) {
        onPicksChange((current) => addPicks(current, found));
        setIsPickingAll(false);
      }
    } catch (cause) {
      if (turn === bulkPick.current) {
        toast.error(explainSkuError(cause));
        setIsPickingAll(false);
      }
    }
  }

  function confirm() {
    if (seed && picks.length > 0 && !optionsReason) {
      start.confirm(seed);
    }
  }

  return (
    <EditorCard title="재고에서 고르기">
      <p className="-mt-3 text-sm text-gray-500">
        창고에 있는 상품이면 재고부터 고르세요. 옵션과 재고 연결이 한 번에
        끝나요.
      </p>
      <fieldset
        disabled={isBusy}
        className="flex min-w-0 flex-col gap-3 disabled:opacity-60"
      >
        <Input
          aria-label="재고 이름이나 코드로 찾기"
          placeholder="재고 이름이나 코드로 찾기"
          autoComplete="off"
          maxLength={SKU_QUERY_LIMIT}
          value={text}
          onChange={(event) => {
            dropBulkPick();
            setText(event.target.value);
          }}
        />
        <div className="rounded-md border">
          <SkuResults results={results}>
            {(skus, total) => (
              <>
                {q && total > 1 && total <= PICK_ALL_LIMIT && (
                  <div className="border-b p-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isPickingAll || toSkuQuery(text) !== q}
                      onClick={() => void pickAll()}
                    >
                      {isPickingAll && <Spinner size="sm" />}
                      찾은 {total}개 모두 고르기
                    </Button>
                  </div>
                )}
                <ul
                  aria-label="찾은 재고"
                  className="max-h-[416px] divide-y overflow-y-auto"
                >
                  {skus.map((sku) => (
                    <li key={sku.id}>
                      <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 text-sm hover:bg-gray-50">
                        <Checkbox
                          className="data-[state=checked]:border-[#1c84c6] data-[state=checked]:bg-[#1c84c6]"
                          checked={pickedIds.has(sku.id)}
                          onCheckedChange={(checked) =>
                            checked === true
                              ? onPicksChange((current) =>
                                  addPicks(current, [sku])
                                )
                              : drop(sku.id)
                          }
                        />
                        <SkuLine sku={sku} />
                      </label>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </SkuResults>
        </div>
        {picks.length > 0 && (
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-3">
              <p aria-live="polite" className="text-sm font-semibold">
                고른 재고 {picks.length}개
              </p>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  dropBulkPick();
                  onPicksChange(() => []);
                }}
              >
                모두 빼기
              </Button>
            </div>
            <ul
              aria-label="고른 재고"
              className="max-h-40 divide-y overflow-y-auto rounded-md border"
            >
              {picks.map((sku) => (
                <li
                  key={sku.id}
                  className="flex items-center justify-between gap-3 py-1 pr-1 pl-3 text-sm"
                >
                  <span className="min-w-0 break-words">
                    {sku.name}
                    <span className="block text-xs text-gray-500">
                      {sku.code}
                    </span>
                  </span>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-8"
                    aria-label={`${sku.name} (${sku.code}) 빼기`}
                    onClick={() => drop(sku.id)}
                  >
                    <X />
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {repeated.length > 0 && (
          <p role="alert" className="text-sm break-words text-destructive">
            이름이 같은 재고가 있어요. 하나만 남겨 주세요: {repeated.join(', ')}
          </p>
        )}
        {optionsReason && (
          <p role="note" className="text-sm text-gray-600">
            재고를 여러 개 고르면 옵션이 생겨서 가격도 고칠 수 있어야 해요.
            하나만 고르면 만들 수 있어요. {optionsReason}
          </p>
        )}
        {error && (
          <div role="alert" className="text-sm">
            <p className="text-destructive">{error}</p>
            <p>고른 재고는 그대로 있어요.</p>
          </div>
        )}
        <Button
          type="button"
          className="self-end"
          disabled={
            !seed ||
            picks.length === 0 ||
            optionsReason !== null ||
            isStale ||
            isPickingAll ||
            isBusy
          }
          onClick={confirm}
        >
          {isBusy && <Spinner size="sm" />}
          {picks.length > 0
            ? `${picks.length}개로 상품 만들기`
            : '재고를 골라 주세요'}
        </Button>
      </fieldset>
    </EditorCard>
  );
}
