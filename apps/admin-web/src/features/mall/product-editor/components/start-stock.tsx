'use client';

import { Fragment, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { useDebounced } from '@/hooks/use-debounced';
import { usePermissionCheck } from '@/hooks/use-permission';
import { useReplaceVersionPricingRules } from '@/lib/services/products/mutations';
import type { SkuResponseDto } from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import {
  SKU_QUERY_LIMIT,
  explainSkuError,
  readSkusByName,
  toSkuQuery,
} from '../lib/find-skus';
import type { StartDraft } from '../lib/use-start-draft';
import type { NamedSku } from '../model/match-sku';
import { readStockSeed, splitStockName } from '../model/start-seed';
import { groupStock, isOptionOf } from '../model/stock-groups';
import { EditorCard } from './editor-card';
import { SkuLine, SkuResults, useSkuResults } from './sku-results';

const PICK_ALL_LIMIT = 500;
const PICKING_ALL = '';
const BLUE_CHECK =
  'data-[state=checked]:border-[#1c84c6] data-[state=checked]:bg-[#1c84c6] data-[state=indeterminate]:border-[#1c84c6] data-[state=indeterminate]:bg-[#1c84c6]';

export type StockPick = NamedSku & { code: string };

type Props = {
  start: StartDraft;
  picks: StockPick[];
  onPicksChange: (change: (picks: StockPick[]) => StockPick[]) => void;
  onWriteName: (name: string) => void;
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

export function StartStock({
  start,
  picks,
  onPicksChange,
  onWriteName,
}: Props) {
  const [text, setText] = useState('');
  const [picking, setPicking] = useState<string | null>(null);
  const isPicking = picking !== null;
  const bulkPick = useRef(0);
  const { error } = start.creating;
  const { blockedReason } = usePermissionCheck();
  const optionsReason =
    picks.length > 1 ? blockedReason(useReplaceVersionPricingRules) : null;
  const q = toSkuQuery(useDebounced(text, 300));
  const results = useSkuResults(
    q,
    q ? { sortBy: 'code', sortOrder: 'asc' } : { unlinked: true },
    { refetchOnMount: 'always' }
  );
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
    setPicking(null);
  }

  function drop(isGone: (sku: StockPick) => boolean) {
    dropBulkPick();
    onPicksChange((current) => current.filter((sku) => !isGone(sku)));
  }

  async function pickMany(
    target: string,
    name: string,
    isWanted: (sku: StockPick) => boolean
  ) {
    const turn = bulkPick.current + 1;
    bulkPick.current = turn;
    setPicking(target);

    try {
      const found = (await readSkusByName(name, !q)).filter(isWanted);

      if (turn !== bulkPick.current) {
        return;
      }

      if (found.length > PICK_ALL_LIMIT) {
        toast.error(
          `재고가 ${PICK_ALL_LIMIT}개를 넘어서 한 번에 고를 수 없어요.`
        );
      } else {
        onPicksChange((current) => addPicks(current, found));
      }

      setPicking(null);
    } catch (cause) {
      if (turn === bulkPick.current) {
        toast.error(explainSkuError(cause));
        setPicking(null);
      }
    }
  }

  function confirm() {
    if (seed && picks.length > 0 && !optionsReason) {
      start.confirm(seed);
    }
  }

  function renderSku(sku: SkuResponseDto, option?: string) {
    return (
      <li key={sku.id}>
        <label
          className={cn(
            'flex cursor-pointer items-center gap-3 px-3 py-2.5 text-sm hover:bg-gray-50',
            option && 'pl-10'
          )}
        >
          <Checkbox
            className={BLUE_CHECK}
            checked={pickedIds.has(sku.id)}
            onCheckedChange={(checked) =>
              checked === true
                ? onPicksChange((current) => addPicks(current, [sku]))
                : drop(({ id }) => id === sku.id)
            }
          />
          <SkuLine sku={option ? { ...sku, name: option } : sku} />
        </label>
      </li>
    );
  }

  function renderGroup(product: string, skus: SkuResponseDto[]) {
    const pickedCount = skus.filter((sku) => pickedIds.has(sku.id)).length;
    const isAllPicked = pickedCount === skus.length;

    return (
      <Fragment key={`group-${skus[0].id}`}>
        <li>
          <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 text-sm hover:bg-gray-50">
            <Checkbox
              className={BLUE_CHECK}
              disabled={isPicking}
              checked={isAllPicked || (pickedCount > 0 && 'indeterminate')}
              onCheckedChange={() =>
                isAllPicked
                  ? drop((sku) => isOptionOf(product, sku))
                  : void pickMany(product, product, (sku) =>
                      isOptionOf(product, sku)
                    )
              }
            />
            <span className="min-w-0 flex-1 font-semibold break-words">
              {product}
              <span className="block text-xs font-normal text-gray-500">
                {picking === product
                  ? '옵션을 모두 고르고 있어요'
                  : '옵션 모두 고르기'}
              </span>
            </span>
          </label>
        </li>
        {skus.map((sku) => renderSku(sku, splitStockName(sku.name)?.option))}
      </Fragment>
    );
  }

  return (
    <EditorCard title="창고에서 어떤 상품을 팔까요?">
      <fieldset
        disabled={isBusy}
        className="flex min-w-0 flex-col gap-3 disabled:opacity-60"
      >
        <Input
          autoFocus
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
        {!q && (
          <div className="text-sm">
            <p className="font-bold">아직 상품으로 안 만든 재고</p>
            <p className="text-xs text-gray-500">
              최근에 창고에 등록한 순서예요. 다른 재고는 위에서 찾아요.
            </p>
          </div>
        )}
        <div className="rounded-md border">
          <SkuResults
            results={results}
            emptyText="아직 상품으로 안 만든 재고가 없어요. 위에서 찾아 주세요."
            emptyAction={
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onWriteName(q)}
              >
                이 이름으로 새로 쓰기
              </Button>
            }
          >
            {(skus, total) => (
              <>
                {q && total > 1 && total <= PICK_ALL_LIMIT && (
                  <div className="border-b p-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isPicking || toSkuQuery(text) !== q}
                      onClick={() => void pickMany(PICKING_ALL, q, () => true)}
                    >
                      {picking === PICKING_ALL && <Spinner size="sm" />}
                      찾은 {total}개 모두 고르기
                    </Button>
                  </div>
                )}
                <ul
                  aria-label="찾은 재고"
                  className="max-h-[416px] divide-y overflow-y-auto"
                >
                  {groupStock(skus).map((group) =>
                    group.product
                      ? renderGroup(group.product, group.skus)
                      : group.skus.map((sku) => renderSku(sku))
                  )}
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
                    onClick={() => drop(({ id }) => id === sku.id)}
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
        <div className="flex flex-wrap items-center justify-end gap-3">
          {seed && picks.length > 0 && !optionsReason && (
            <p className="text-sm text-gray-600">
              {picks.length > 1
                ? `옵션 ${picks.length}개짜리 상품 1개를 만들어요.`
                : '옵션 없는 상품 1개를 만들어요.'}
            </p>
          )}
          <Button
            type="button"
            className="self-end"
            disabled={
              !seed ||
              picks.length === 0 ||
              optionsReason !== null ||
              isStale ||
              isPicking ||
              isBusy
            }
            onClick={confirm}
          >
            {isBusy && <Spinner size="sm" />}
            상품 만들기
          </Button>
        </div>
      </fieldset>
    </EditorCard>
  );
}
