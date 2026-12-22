'use client';

import Image from 'next/image';
import { memo, useId, useState, type ClipboardEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { TableCell, TableRow } from '@/components/ui/table';
import { resolvePublicFileUrl } from '@/lib/utils/file-url';
import { cn } from '@/lib/utils/ui';
import type { EditorRow, SaleMode } from '../model/editor-row';
import { MONEY_HINT, readMoney, type PriceField } from '../model/money';
import { labelOfSaleMode } from '../model/sale-mode-labels';
import type { PriceAccess, StockAccess } from '../model/table-access';
import { CheckField } from './check-field';
import { SaleModeSelect } from './sale-mode-select';
import { StockCell } from './stock-cell';

const COLUMN_COUNT = 7;

const PRICE_LABELS: Record<PriceField, string> = {
  price: '판매가',
  membershipPrice: '멤버십가',
};

export type RowActions = {
  edit: (key: string, change: Partial<EditorRow>) => void;
  changeSaleMode: (key: string, saleMode: SaleMode) => void;
  paste: (key: string, field: PriceField, text: string) => boolean;
  focusBelow: (key: string, field: PriceField) => void;
  select: (key: string, selected: boolean) => void;
  toggle: (key: string) => void;
  openPricing: () => void;
};

type Props = {
  row: EditorRow;
  photoId: string | null;
  selected: boolean;
  open: boolean;
  priceAccess: PriceAccess;
  stockAccess: StockAccess;
  countsStock: boolean;
  readOnly: boolean;
  actions: RowActions;
};

export function cellId(field: PriceField | 'stock', key: string): string {
  return `editor-${field}-${key}`;
}

function Refusal({ children }: { children: string }) {
  return (
    <p role="alert" className="mt-1 text-xs whitespace-normal text-destructive">
      {children}
    </p>
  );
}

function PriceInput({
  row,
  name,
  field,
  actions,
}: Pick<Props, 'row' | 'actions'> & { name: string; field: PriceField }) {
  const [text, setText] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  const value = row[field];

  function write(next: string) {
    const money = readMoney(next);
    setRefused(!money.ok);

    if (money.ok) {
      setText(next);
      actions.edit(row.key, { [field]: money.value });
    }
  }

  function handlePaste(event: ClipboardEvent<HTMLInputElement>) {
    const pasted = event.clipboardData.getData('text');

    if (!/[\t\r\n]/.test(pasted.replace(/\r?\n$/, ''))) {
      return;
    }

    event.preventDefault();

    if (actions.paste(row.key, field, pasted)) {
      setText(null);
      setRefused(false);
    }
  }

  return (
    <>
      <Input
        id={cellId(field, row.key)}
        value={text ?? value?.toLocaleString('ko-KR') ?? ''}
        inputMode="numeric"
        placeholder="원"
        autoComplete="off"
        aria-label={`${name} ${PRICE_LABELS[field]}`}
        aria-invalid={refused}
        className="bg-white text-right"
        onChange={(event) => write(event.target.value)}
        onBlur={() => {
          setText(null);
          setRefused(false);
        }}
        onPaste={handlePaste}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            actions.focusBelow(row.key, field);
          }
        }}
      />
      {refused && <Refusal>{MONEY_HINT}</Refusal>}
    </>
  );
}

function PriceCell({
  access,
  ...props
}: Pick<Props, 'row' | 'actions'> & {
  access: PriceAccess;
  name: string;
  field: PriceField;
}) {
  const value = props.row[props.field];

  if (access === 'edit') {
    return <PriceInput {...props} />;
  }

  if (access === 'unknown') {
    return <p className="text-right text-gray-500">확인 못 함</p>;
  }

  return (
    <p className={cn('text-right', value === null && 'text-gray-500')}>
      {value === null ? '없음' : `${value.toLocaleString('ko-KR')}원`}
    </p>
  );
}

function QuantityField({
  row,
  access,
  countsStock,
  actions,
}: Pick<Props, 'row' | 'countsStock' | 'actions'> & { access: StockAccess }) {
  const id = useId();
  const [text, setText] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);

  function write(next: string) {
    const accepted = /^(?:[1-9]\d*)?$/.test(next.trim());
    setRefused(!accepted);

    if (!accepted) {
      return;
    }

    setText(next);

    if (next.trim()) {
      actions.edit(row.key, { quantityPerSale: Number(next) });
    }
  }

  function explain(): string {
    if (row.bundle) {
      return '묶음은 여기서 고칠 수 없어요.';
    }

    if (!row.sku) {
      return '재고를 연결하면 정할 수 있어요.';
    }

    return `${row.quantityPerSale}개`;
  }

  if (!countsStock || access === 'unknown') {
    return null;
  }

  if (access === 'read' || row.bundle || !row.sku) {
    return (
      <div className="flex flex-col gap-2">
        <span className="text-sm leading-none font-medium">
          1개 팔리면 빠지는 재고
        </span>
        <p className="text-gray-500">{explain()}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>1개 팔리면 빠지는 재고</Label>
      <Input
        id={id}
        value={text ?? row.quantityPerSale}
        inputMode="numeric"
        className="bg-white"
        onChange={(event) => write(event.target.value)}
        onBlur={() => {
          setText(null);
          setRefused(false);
        }}
      />
      {refused && <Refusal>1 이상의 정수만 넣어 주세요.</Refusal>}
    </div>
  );
}

function RowDetails({
  row,
  stockAccess,
  countsStock,
  readOnly,
  actions,
}: Pick<
  Props,
  'row' | 'stockAccess' | 'countsStock' | 'readOnly' | 'actions'
>) {
  const dateId = useId();
  const dateLabel = row.saleMode === 'comingSoon' ? '출시일' : '재입고 예정일';

  return (
    <div className="grid items-start gap-4 whitespace-normal sm:grid-cols-3">
      <QuantityField
        row={row}
        access={stockAccess}
        countsStock={countsStock}
        actions={actions}
      />

      {stockAccess === 'edit' && (
        <div className="flex flex-col gap-2">
          <Label htmlFor={dateId}>{dateLabel}</Label>
          <Input
            id={dateId}
            type="date"
            value={row.date ?? ''}
            className="bg-white"
            onChange={(event) =>
              actions.edit(row.key, { date: event.target.value || null })
            }
          />
        </div>
      )}

      {stockAccess === 'read' && (
        <div className="flex flex-col gap-2">
          <span className="text-sm leading-none font-medium">{dateLabel}</span>
          <p className="text-gray-500">{row.date ?? '없음'}</p>
          {row.discontinuing && <p>단종 예정</p>}
        </div>
      )}

      {stockAccess === 'unknown' && (
        <p className="text-gray-500">재고와 판매 방식을 읽지 못했어요.</p>
      )}

      <div className="flex flex-col items-start gap-3">
        {stockAccess === 'edit' && (
          <CheckField
            label="단종 예정 표시"
            checked={row.discontinuing}
            onChange={(discontinuing) =>
              actions.edit(row.key, { discontinuing })
            }
          />
        )}
        {!readOnly && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => actions.edit(row.key, { active: !row.active })}
          >
            {row.active ? '이 옵션 판매 안 함' : '다시 판매하기'}
          </Button>
        )}
      </div>
    </div>
  );
}

function SaleModeCell({
  row,
  name,
  access,
  actions,
}: Pick<Props, 'row' | 'actions'> & { name: string; access: StockAccess }) {
  if (access === 'unknown') {
    return <span className="text-gray-500">확인 못 함</span>;
  }

  if (access === 'read') {
    return <span>{labelOfSaleMode(row.saleMode)}</span>;
  }

  return (
    <SaleModeSelect
      value={row.saleMode}
      aria-label={`${name} 판매 방식`}
      onChange={(saleMode) =>
        saleMode && actions.changeSaleMode(row.key, saleMode)
      }
    />
  );
}

export const OptionRow = memo(function OptionRow({
  row,
  photoId,
  selected,
  open,
  priceAccess,
  stockAccess,
  countsStock,
  readOnly,
  actions,
}: Props) {
  const name = row.label || '옵션 없음';
  const photoUrl = photoId ? resolvePublicFileUrl(photoId) : null;
  const dim = !row.active && 'opacity-45';

  return (
    <>
      <TableRow data-state={selected ? 'selected' : undefined}>
        <TableCell>
          <Checkbox
            aria-label={`${name} 선택`}
            className="data-[state=checked]:border-[#1c84c6] data-[state=checked]:bg-[#1c84c6]"
            checked={selected}
            onCheckedChange={(next) => actions.select(row.key, next === true)}
          />
        </TableCell>
        <TableCell className={cn('whitespace-normal', dim)}>
          <div className="flex items-center gap-2.5">
            {photoUrl && (
              <Image
                src={photoUrl}
                alt=""
                width={40}
                height={40}
                className="size-10 shrink-0 rounded-md border object-cover"
                unoptimized
              />
            )}
            <div className="min-w-0 break-words">
              <p className="font-semibold">{name}</p>
              {!row.active && <p className="text-gray-500">판매 안 함</p>}
            </div>
          </div>
        </TableCell>

        {priceAccess === 'rules' ? (
          <TableCell colSpan={2} className={cn(dim)}>
            <Button
              type="button"
              variant="outline"
              className="w-full"
              aria-label={`${name} 가격 규칙에서 고치기`}
              onClick={actions.openPricing}
            >
              가격 규칙에서 고치기
            </Button>
          </TableCell>
        ) : (
          <>
            <TableCell className={cn(dim)}>
              <PriceCell
                row={row}
                name={name}
                field="price"
                access={priceAccess}
                actions={actions}
              />
            </TableCell>
            <TableCell className={cn(dim)}>
              <PriceCell
                row={row}
                name={name}
                field="membershipPrice"
                access={priceAccess}
                actions={actions}
              />
            </TableCell>
          </>
        )}

        <TableCell className={cn('whitespace-normal', dim)}>
          <div
            id={cellId('stock', row.key)}
            tabIndex={-1}
            className="rounded-md focus:outline-2 focus:outline-[#1c84c6]"
          >
            <StockCell
              row={row}
              access={stockAccess}
              countsStock={countsStock}
            />
          </div>
        </TableCell>
        <TableCell className={cn(dim)}>
          <SaleModeCell
            row={row}
            name={name}
            access={stockAccess}
            actions={actions}
          />
        </TableCell>
        <TableCell>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-expanded={open}
            aria-label={`${name} ${open ? '접기' : '더보기'}`}
            onClick={() => actions.toggle(row.key)}
          >
            {open ? '접기' : '더보기'}
          </Button>
        </TableCell>
      </TableRow>

      {open && (
        <TableRow className="bg-gray-50 hover:bg-gray-50">
          <TableCell />
          <TableCell colSpan={COLUMN_COUNT - 1} className="py-3">
            <RowDetails
              row={row}
              stockAccess={stockAccess}
              countsStock={countsStock}
              readOnly={readOnly}
              actions={actions}
            />
          </TableCell>
        </TableRow>
      )}
    </>
  );
});
