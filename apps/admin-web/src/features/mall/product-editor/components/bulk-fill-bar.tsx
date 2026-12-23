'use client';

import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { SaleMode } from '../model/editor-row';
import { readPrice } from '../model/money';
import type { FillValues } from '../model/row-edits';
import type { PriceAccess, StockAccess } from '../model/table-access';
import { SaleModeSelect } from './sale-mode-select';

type Props = {
  selectedCount: number;
  targetCount: number;
  scopeText: string;
  hiddenText: string;
  priceAccess: PriceAccess;
  stockAccess: StockAccess;
  onFill: (values: FillValues) => void;
  onClear: () => void;
  photoAction: ReactNode;
  children?: ReactNode;
};

function MoneyField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        value={value}
        inputMode="numeric"
        placeholder="원"
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

function FillForm({
  targetCount,
  canPrice,
  canStock,
  onFill,
  onClose,
}: {
  targetCount: number;
  canPrice: boolean;
  canStock: boolean;
  onFill: (values: FillValues) => void;
  onClose: () => void;
}) {
  const modeId = useId();
  const [price, setPrice] = useState('');
  const [membershipPrice, setMembershipPrice] = useState('');
  const [saleMode, setSaleMode] = useState<SaleMode | undefined>();
  const [error, setError] = useState<string | null>(null);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    event.stopPropagation();
    const base = readPrice(price);
    const membership = readPrice(membershipPrice);

    if (!base.ok) {
      setError(base.reason);

      return;
    }

    if (!membership.ok) {
      setError(membership.reason);

      return;
    }

    if (base.value === null && membership.value === null && !saleMode) {
      setError('넣을 값을 하나는 써 주세요.');

      return;
    }

    onFill({
      ...(base.value !== null && { price: base.value }),
      ...(membership.value !== null && { membershipPrice: membership.value }),
      ...(saleMode && { saleMode }),
    });
    onClose();
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
      {canPrice && (
        <div className="grid grid-cols-2 gap-4">
          <MoneyField label="판매가" value={price} onChange={setPrice} />
          <MoneyField
            label="멤버십가"
            value={membershipPrice}
            onChange={setMembershipPrice}
          />
        </div>
      )}
      {canStock && (
        <div className="flex flex-col gap-2">
          <Label htmlFor={modeId}>판매 방식</Label>
          <SaleModeSelect
            id={modeId}
            value={saleMode ?? ''}
            emptyLabel="바꾸지 않기"
            onChange={setSaleMode}
          />
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          취소
        </Button>
        <Button type="submit">{targetCount}개에 넣기</Button>
      </DialogFooter>
    </form>
  );
}

export function BulkFillBar({
  selectedCount,
  targetCount,
  scopeText,
  hiddenText,
  priceAccess,
  stockAccess,
  onFill,
  onClear,
  photoAction,
  children,
}: Props) {
  const [open, setOpen] = useState(false);
  const canPrice = priceAccess === 'edit';
  const canStock = stockAccess === 'edit';
  const title = canPrice ? '가격·판매 방식 넣기' : '판매 방식 넣기';

  const canFill = canPrice || canStock;
  const isSelecting = selectedCount > 0;

  if (!canFill && !photoAction) {
    return null;
  }

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-md bg-gray-100 px-3.5 py-2.5">
      <p className="text-sm font-bold" aria-live="polite">
        {isSelecting ? `${selectedCount}개 선택함` : '한 번에 채우기'}
      </p>
      {canFill && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={targetCount === 0}
          onClick={() => setOpen(true)}
        >
          {canStock ? title : '가격 넣기'}
        </Button>
      )}
      {isSelecting && (
        <Button type="button" size="sm" variant="ghost" onClick={onClear}>
          선택 풀기
        </Button>
      )}
      {!isSelecting && photoAction}
      {children}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>한 번에 넣기</DialogTitle>
            <DialogDescription>
              {scopeText}에 같은 값을 넣어요. 비워 둔 칸은 바뀌지 않아요.
              {hiddenText}
            </DialogDescription>
          </DialogHeader>
          <FillForm
            targetCount={targetCount}
            canPrice={canPrice}
            canStock={canStock}
            onFill={onFill}
            onClose={() => setOpen(false)}
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}
