'use client';

import Image from 'next/image';
import {
  memo,
  useId,
  useState,
  type ClipboardEvent,
  type ComponentProps,
} from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { TableCell, TableRow } from '@/components/ui/table';
import { resolvePublicFileUrl } from '@/lib/utils/file-url';
import { cn } from '@/lib/utils/ui';
import { compareStock, describeSaleMode, toWon } from '../model/editor-diff';
import type { EditorRow, SaleMode } from '../model/editor-row';
import {
  canTypeMoney,
  isUnfinishedMoney,
  readPrice,
  type PriceField,
} from '../model/money';
import { labelOfSaleMode } from '../model/sale-mode-labels';
import type { PriceAccess, StockAccess } from '../model/table-access';
import { cellId } from './cell-id';
import { CheckField } from './check-field';
import { CheckedInput, Refusal } from './checked-input';
import { OldValue } from './old-value';
import { SaleModeSelect } from './sale-mode-select';
import { StockCell, type StockActions } from './stock-cell';

export const COLUMN_COUNT = 7;

const PRICE_LABELS: Record<PriceField, string> = {
  price: '판매가',
  membershipPrice: '멤버십가',
};

export type RowActions = StockActions & {
  edit: (key: string, change: Partial<EditorRow>) => void;
  changeSaleMode: (key: string, saleMode: SaleMode) => void;
  paste: (key: string, field: PriceField, text: string) => boolean;
  focusBelow: (key: string, field: PriceField) => void;
  select: (key: string, selected: boolean) => void;
  toggle: (key: string) => void;
  editPhoto: (key: string) => void;
  removePhoto: (key: string) => void;
  openPricing: () => void;
};

type Props = {
  row: EditorRow;
  old?: EditorRow;
  hasOldPrice: boolean;
  bundleHref?: string;
  photoId: string | null;
  photoName: string | null;
  selected: boolean;
  open: boolean;
  unsaved?: EditorRow;
  priceAccess: PriceAccess;
  stockAccess: StockAccess;
  countsStock: boolean;
  canCreateSku: boolean;
  isSkuUnknown: boolean;
  readOnly: boolean;
  actions: RowActions;
};

function describeUnsaved({ price, membershipPrice }: EditorRow): string {
  const describe = (label: string, value: number | null) =>
    value === null ? [] : [`${label} ${value > 0 ? toWon(value) : '지움'}`];
  const prices = [
    ...describe('판매가', price),
    ...describe('멤버십가', membershipPrice),
  ];

  return `저장하지 못한 ${prices.join(', ')}`;
}

function PriceInput({
  row,
  name,
  field,
  actions,
}: Pick<Props, 'row' | 'actions'> & { name: string; field: PriceField }) {
  const value = row[field];

  function write(text: string): string | null {
    const price = readPrice(text);

    if (!price.ok) {
      return price.reason;
    }

    actions.edit(row.key, { [field]: price.value });

    return null;
  }

  function handlePaste(event: ClipboardEvent<HTMLInputElement>): boolean {
    const pasted = event.clipboardData.getData('text');

    if (!/[\t\r\n]/.test(pasted.replace(/\r?\n$/, ''))) {
      return false;
    }

    event.preventDefault();

    return actions.paste(row.key, field, pasted);
  }

  return (
    <CheckedInput
      id={cellId(field, row.key)}
      value={value?.toLocaleString('ko-KR') ?? ''}
      typingValue={`${value ?? ''}`}
      inputMode="numeric"
      placeholder="원"
      autoComplete="off"
      aria-label={`${name} ${PRICE_LABELS[field]}`}
      className="bg-white text-right"
      canType={canTypeMoney}
      isUnfinished={isUnfinishedMoney}
      onWrite={write}
      onPaste={handlePaste}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          actions.focusBelow(row.key, field);
        }
      }}
    />
  );
}

function PriceValue({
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

function PriceCell({
  old,
  ...props
}: ComponentProps<typeof PriceValue> & { old: EditorRow | undefined }) {
  const { row, field } = props;

  return (
    <>
      <PriceValue {...props} />
      {old && old[field] !== row[field] && (
        <div className="mt-1 text-right">
          <OldValue>{toWon(old[field])}</OldValue>
        </div>
      )}
    </>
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

function PhotoCell({
  row,
  photoId,
  photoName,
  readOnly,
  actions,
}: Pick<Props, 'row' | 'photoId' | 'photoName' | 'readOnly' | 'actions'>) {
  const url = resolvePublicFileUrl(photoId);
  const image = url && (
    <Image
      src={url}
      alt=""
      width={40}
      height={40}
      className="size-full object-cover"
      unoptimized
    />
  );

  if (photoName === null || (readOnly && !image)) {
    return null;
  }

  if (readOnly) {
    return (
      <span className="size-10 shrink-0 overflow-hidden rounded-md border">
        {image}
      </span>
    );
  }

  const label = `${photoName} 사진 ${image ? '다시 자르기' : '넣기'}`;

  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn(
        'size-10 shrink-0 cursor-pointer overflow-hidden rounded-md border bg-white text-[13px] text-gray-500 hover:border-[#1c84c6] hover:text-gray-900',
        !image && 'border-dashed border-gray-400'
      )}
      onClick={() => actions.editPhoto(row.key)}
    >
      {image || '사진'}
    </button>
  );
}

function RowDetails({
  row,
  old,
  photoId,
  stockAccess,
  countsStock,
  readOnly,
  actions,
}: Pick<
  Props,
  | 'row'
  | 'old'
  | 'photoId'
  | 'stockAccess'
  | 'countsStock'
  | 'readOnly'
  | 'actions'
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
        {stockAccess !== 'unknown' &&
          old &&
          old.discontinuing !== row.discontinuing && (
            <OldValue>
              {old.discontinuing ? '단종 예정' : '단종 예정 아님'}
            </OldValue>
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
        {!readOnly && photoId && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => actions.removePhoto(row.key)}
          >
            사진 지우기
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
  old,
  hasOldPrice,
  bundleHref,
  photoId,
  photoName,
  selected,
  open,
  unsaved,
  priceAccess,
  stockAccess,
  countsStock,
  canCreateSku,
  isSkuUnknown,
  readOnly,
  actions,
}: Props) {
  const name = row.label || '옵션 없음';
  const dim = !row.active && 'opacity-45';
  const oldPrices = hasOldPrice ? old : undefined;
  const oldStock = countsStock && stockAccess !== 'unknown' ? old : undefined;
  const stockChange = oldStock && compareStock(oldStock, row);

  return (
    <>
      <TableRow
        data-row={row.key}
        data-state={selected ? 'selected' : undefined}
      >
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
            <PhotoCell
              row={row}
              photoId={photoId}
              photoName={photoName}
              readOnly={readOnly}
              actions={actions}
            />
            <div className="min-w-0 break-words">
              <p className="font-semibold">{name}</p>
              {old && old.label !== row.label && (
                <OldValue>{old.label || '옵션 없음'}</OldValue>
              )}
              {!row.active && <p className="text-gray-500">판매 안 함</p>}
              {old && old.active !== row.active && (
                <OldValue>{old.active ? '판매' : '판매 안 함'}</OldValue>
              )}
            </div>
          </div>
        </TableCell>

        {priceAccess === 'rules' || priceAccess === 'rulesRead' ? (
          <TableCell colSpan={2} className={cn(dim)}>
            <div className="mb-1 grid grid-cols-2 gap-4">
              <PriceValue
                row={row}
                name={name}
                field="price"
                access="read"
                actions={actions}
              />
              <PriceValue
                row={row}
                name={name}
                field="membershipPrice"
                access="read"
                actions={actions}
              />
            </div>
            {unsaved && (
              <p className="mb-1 text-gray-600">{describeUnsaved(unsaved)}</p>
            )}
            {priceAccess === 'rules' ? (
              <Button
                type="button"
                variant="outline"
                className="w-full"
                aria-label={`${name} 가격 규칙에서 고치기`}
                onClick={actions.openPricing}
              >
                가격 규칙에서 고치기
              </Button>
            ) : (
              <p className="text-gray-500">가격 규칙으로 정해요</p>
            )}
          </TableCell>
        ) : (
          <>
            <TableCell className={cn(dim)}>
              <PriceCell
                row={row}
                old={oldPrices}
                name={name}
                field="price"
                access={priceAccess}
                actions={actions}
              />
            </TableCell>
            <TableCell className={cn(dim)}>
              <PriceCell
                row={row}
                old={oldPrices}
                name={name}
                field="membershipPrice"
                access={priceAccess}
                actions={actions}
              />
            </TableCell>
          </>
        )}

        <TableCell className={cn('whitespace-normal', dim)}>
          <StockCell
            row={row}
            name={name}
            access={stockAccess}
            countsStock={countsStock}
            canCreate={canCreateSku}
            isUnknown={isSkuUnknown}
            bundleHref={bundleHref}
            actions={actions}
          />
          {stockChange && <OldValue>{stockChange.before}</OldValue>}
        </TableCell>
        <TableCell className={cn(dim)}>
          <SaleModeCell
            row={row}
            name={name}
            access={stockAccess}
            actions={actions}
          />
          {oldStock && describeSaleMode(oldStock) !== describeSaleMode(row) && (
            <OldValue>{describeSaleMode(oldStock)}</OldValue>
          )}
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
              old={old}
              photoId={photoId}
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
