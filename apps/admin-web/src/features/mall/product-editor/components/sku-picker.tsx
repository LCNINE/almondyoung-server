'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { useDebounced } from '@/hooks/use-debounced';
import { useSkuList } from '@/lib/services/inventory';
import type { SkuResponseDto } from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import { skuSearchIgnored } from '../../../inventory/skus/lib/sku-search';
import {
  SKU_QUERY_LIMIT,
  SkuSearchUnsupported,
  explainSkuError,
  toSkuQuery,
} from '../lib/find-skus';
import type { EditorRow } from '../model/editor-row';

const SHOWN = 20;

export type SkuPickerActions = {
  linkSku: (key: string, sku: EditorRow['sku']) => void;
  createSku: (key: string) => void;
  readProductName: () => string;
};

type Props = {
  id: string;
  row: EditorRow;
  name: string;
  canCreate: boolean;
  actions: SkuPickerActions;
};

function describeStock({ stockType, currentStock }: SkuResponseDto): string {
  if (stockType === 'infinite') {
    return '수량을 세지 않아요';
  }

  if (stockType === 'drop_shipped') {
    return '입점사가 보내요';
  }

  return typeof currentStock === 'number'
    ? `지금 ${currentStock.toLocaleString('ko-KR')}개`
    : '';
}

function SkuResults({
  q,
  currentId,
  onPick,
}: {
  q: string;
  currentId: string | undefined;
  onPick: (sku: SkuResponseDto) => void;
}) {
  const { data, error, isLoading } = useSkuList({ q, limit: SHOWN, offset: 0 });
  const problem =
    error ?? (skuSearchIgnored(q, data) ? new SkuSearchUnsupported() : null);

  if (problem) {
    return (
      <p role="alert" className="p-3 text-sm text-destructive">
        {explainSkuError(problem)}
      </p>
    );
  }

  if (isLoading || !data) {
    return (
      <p role="status" className="p-3 text-sm text-gray-500">
        재고를 찾고 있어요.
      </p>
    );
  }

  if (data.items.length === 0) {
    return (
      <p role="status" className="p-3 text-sm text-gray-500">
        맞는 재고가 없어요. 이름을 짧게 써 보세요.
      </p>
    );
  }

  return (
    <>
      <ul aria-label="찾은 재고" className="max-h-56 overflow-y-auto p-1">
        {data.items.map((sku) => (
          <li key={sku.id}>
            <button
              type="button"
              aria-pressed={sku.id === currentId}
              className="flex w-full cursor-pointer items-center justify-between gap-3 rounded px-2 py-1.5 text-left text-sm hover:bg-gray-50 aria-pressed:font-semibold"
              onClick={() => onPick(sku)}
            >
              <span className="min-w-0 break-words">
                {sku.name}
                <span className="block text-xs font-normal text-gray-500">
                  {sku.code}
                </span>
              </span>
              <span className="shrink-0 text-xs font-normal text-gray-500">
                {describeStock(sku)}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {data.total > data.items.length && (
        <p className="px-3 pb-2 text-xs text-gray-500">
          {data.total}개 중 {data.items.length}개만 보여요. 이름을 더 써 주세요.
        </p>
      )}
    </>
  );
}

function PickerBody({
  row,
  name,
  canCreate,
  actions,
  onClose,
}: Omit<Props, 'id'> & { onClose: () => void }) {
  const [text, setText] = useState('');
  const q = toSkuQuery(useDebounced(text, 300) || actions.readProductName());

  function pick(sku: EditorRow['sku']) {
    actions.linkSku(row.key, sku);
    onClose();
  }

  return (
    <>
      <div className="flex flex-col gap-2 border-b p-3">
        <p className="text-sm font-semibold">{name}에 연결할 재고</p>
        <Input
          autoFocus
          aria-label="재고 이름이나 코드로 찾기"
          placeholder="재고 이름이나 코드로 찾기"
          autoComplete="off"
          maxLength={SKU_QUERY_LIMIT}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </div>
      {q ? (
        <SkuResults
          q={q}
          currentId={row.sku?.id}
          onPick={(sku) => pick({ id: sku.id, name: sku.name })}
        />
      ) : (
        <p className="p-3 text-sm text-gray-500">찾을 이름을 써 주세요.</p>
      )}
      {(canCreate || row.sku) && (
        <div className="flex gap-2 border-t p-3">
          {canCreate && !row.sku && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                onClose();
                actions.createSku(row.key);
              }}
            >
              새 재고로 만들기
            </Button>
          )}
          {row.sku && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => pick(null)}
            >
              연결 끊기
            </Button>
          )}
        </div>
      )}
    </>
  );
}

export function SkuPicker({ id, ...props }: Props) {
  const { row, name } = props;
  const { sku, quantityPerSale } = row;
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          aria-label={`${name} 재고 ${sku ? '바꾸기' : '고르기'}`}
          className={cn(
            'block w-full cursor-pointer rounded-md border px-2 py-1.5 text-left hover:border-gray-400 hover:bg-white',
            sku
              ? 'border-transparent'
              : 'border-dashed border-gray-400 font-semibold'
          )}
        >
          {sku ? sku.name || '이름 없는 재고' : '재고 고르기'}
          {sku && quantityPerSale > 1 && (
            <span className="block text-xs text-gray-500">
              1개 팔리면 {quantityPerSale}개 빠져요
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(430px,90vw)] p-0">
        <PickerBody {...props} onClose={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}
