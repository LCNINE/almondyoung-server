'use client';

import { useState, type ComponentProps } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { useDebounced } from '@/hooks/use-debounced';
import { cn } from '@/lib/utils/ui';
import { SKU_QUERY_LIMIT, toSkuQuery } from '../lib/find-skus';
import type { EditorRow } from '../model/editor-row';
import { pickSku } from '../model/match-sku';
import { SkuLine, SkuResults, useSkuResults } from './sku-results';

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

function NamedSkus({
  q,
  children,
}: { q: string } & Pick<ComponentProps<typeof SkuResults>, 'children'>) {
  return <SkuResults results={useSkuResults(q)}>{children}</SkuResults>;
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
        <NamedSkus q={q}>
          {(skus) => (
            <ul aria-label="찾은 재고" className="max-h-56 overflow-y-auto p-1">
              {skus.map((sku) => (
                <li key={sku.id}>
                  <button
                    type="button"
                    aria-pressed={sku.id === row.sku?.id}
                    className="flex w-full cursor-pointer items-center justify-between gap-3 rounded px-2 py-1.5 text-left text-sm hover:bg-gray-50 aria-pressed:font-semibold"
                    onClick={() => pick(pickSku(sku))}
                  >
                    <SkuLine sku={sku} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </NamedSkus>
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
