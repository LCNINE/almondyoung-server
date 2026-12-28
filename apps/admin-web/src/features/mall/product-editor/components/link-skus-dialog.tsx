'use client';

import { BlockedNote } from '@/components/auth/blocked-note';
import { usePermissionReadOnly } from '@/components/auth/permission-read-only-context';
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
import {
  matchRows,
  type NamedSku,
  type RowMatch,
  type RowScope,
} from '../model/match-sku';
import { LinkConfirm } from './link-confirm';
import { StockLookup } from './stock-lookup';

type Props = {
  scope: RowScope;
  productName: string;
  groups: ProductOptionGroupFormRow[];
  rows: EditorRow[];
  onLink: (skus: ReadonlyMap<string, NamedSku>) => void;
  onClose: () => void;
};

function LinkList({
  rows,
  match: { single, unclear, none },
  stale,
  onLink,
  onClose,
}: Pick<Props, 'rows' | 'onLink' | 'onClose'> & {
  match: RowMatch;
  stale: boolean;
}) {
  const notes = (
    <>
      {unclear.length > 0 && (
        <p>
          {unclear.length}개는 어느 재고인지 하나로 정할 수 없어요. 표에서 직접
          골라 주세요.
        </p>
      )}
      {none.length > 0 && <p>{none.length}개는 이름이 같은 재고가 없어요.</p>}
    </>
  );

  if (single.size === 0) {
    return (
      <div className="flex flex-col gap-3 text-sm">
        <p>이름이 같은 재고가 하나뿐인 옵션이 없어요.</p>
        {notes}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            닫기
          </Button>
        </DialogFooter>
      </div>
    );
  }

  return (
    <LinkConfirm
      rows={rows}
      skus={single}
      backLabel="취소"
      disabled={stale}
      onBack={onClose}
      onLink={(skus) => {
        onLink(skus);
        onClose();
      }}
    >
      {notes}
    </LinkConfirm>
  );
}

export function LinkSkusDialog({
  scope,
  productName,
  groups,
  rows,
  onLink,
  onClose,
}: Props) {
  const blockedReason = usePermissionReadOnly();

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>이름이 같은 재고를 연결할까요?</DialogTitle>
          <DialogDescription>
            {scope.text}에서 찾아요. 연결하면 팔린 만큼 창고 재고가 줄어요.
          </DialogDescription>
        </DialogHeader>
        <BlockedNote reason={blockedReason} />
        <StockLookup productName={productName}>
          {(skus, stale) => (
            <LinkList
              rows={rows}
              match={matchRows(
                { productName, groups, rows, scope: scope.keys },
                skus
              )}
              stale={stale || blockedReason !== null}
              onLink={onLink}
              onClose={onClose}
            />
          )}
        </StockLookup>
      </DialogContent>
    </Dialog>
  );
}
