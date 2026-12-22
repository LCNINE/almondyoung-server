'use client';

import { ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { ProductOptionGroupFormRow } from '../../products-detail/components/options/product-options-model';
import type { EditorRow } from '../model/editor-row';
import { matchRows, type NamedSku, type RowMatch } from '../model/match-sku';
import { StockLookup } from './stock-lookup';

const SHOWN = 5;

type Props = {
  productName: string;
  groups: ProductOptionGroupFormRow[];
  rows: EditorRow[];
  onLink: (skus: ReadonlyMap<string, NamedSku>) => void;
  onClose: () => void;
};

function LinkList({
  rows,
  match,
  onLink,
  onClose,
}: Pick<Props, 'rows' | 'onLink' | 'onClose'> & { match: RowMatch }) {
  const { single, unclear, none } = match;
  const lines = rows.flatMap((row) => {
    const sku = single.get(row.key);

    return sku ? [{ key: row.key, label: row.label || '옵션 없음', sku }] : [];
  });

  return (
    <div className="flex flex-col gap-3 text-sm">
      {lines.length === 0 ? (
        <p>이름이 같은 재고가 하나뿐인 옵션이 없어요.</p>
      ) : (
        <div className="grid grid-cols-[minmax(0,2fr)_22px_minmax(0,3fr)] items-center gap-x-3 gap-y-2 rounded-md bg-gray-100 px-3.5 py-3">
          <span className="text-xs text-gray-500">옵션</span>
          <span />
          <span className="text-xs text-gray-500">창고 재고</span>
          {lines.slice(0, SHOWN).map(({ key, label, sku }) => (
            <div key={key} data-link className="contents font-semibold">
              <span className="break-words">{label}</span>
              <ArrowRight aria-hidden className="size-4 text-gray-600" />
              <span className="break-words">{sku.name}</span>
            </div>
          ))}
        </div>
      )}
      {lines.length > SHOWN && (
        <p className="text-gray-500">외 {lines.length - SHOWN}개</p>
      )}
      {unclear.length > 0 && (
        <p>
          {unclear.length}개는 어느 재고인지 하나로 정할 수 없어요. 표에서 직접
          골라 주세요.
        </p>
      )}
      {none.length > 0 && <p>{none.length}개는 이름이 같은 재고가 없어요.</p>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          {lines.length > 0 ? '취소' : '닫기'}
        </Button>
        {lines.length > 0 && (
          <Button
            type="button"
            onClick={() => {
              onLink(single);
              onClose();
            }}
          >
            {lines.length}개 연결하기
          </Button>
        )}
      </DialogFooter>
    </div>
  );
}

export function LinkSkusDialog({
  productName,
  groups,
  rows,
  onLink,
  onClose,
}: Props) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>이름이 같은 재고를 연결할까요?</DialogTitle>
          <DialogDescription>
            연결하면 팔린 만큼 창고 재고가 줄어요.
          </DialogDescription>
        </DialogHeader>
        <StockLookup productName={productName}>
          {(skus) => (
            <LinkList
              rows={rows}
              match={matchRows({ productName, groups, rows }, skus)}
              onLink={onLink}
              onClose={onClose}
            />
          )}
        </StockLookup>
      </DialogContent>
    </Dialog>
  );
}
