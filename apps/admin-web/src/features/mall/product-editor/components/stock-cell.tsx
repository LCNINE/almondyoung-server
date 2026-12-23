'use client';

import { ShellLink } from '@/components/layout/tenant-shell/shell-link';
import { Button } from '@/components/ui/button';
import type { EditorRow } from '../model/editor-row';
import type { StockAccess } from '../model/table-access';
import { cellId } from './cell-id';
import { SkuPicker, type SkuPickerActions } from './sku-picker';

export type StockActions = SkuPickerActions & { recheckSkus: () => void };

type Props = {
  row: EditorRow;
  name: string;
  access: StockAccess;
  countsStock: boolean;
  canCreate: boolean;
  isUnknown: boolean;
  bundleHref?: string;
  actions: StockActions;
};

function StockText({
  row: { bundle, sku, quantityPerSale },
  access,
  countsStock,
}: Pick<Props, 'row' | 'access' | 'countsStock'>) {
  if (!countsStock) {
    return <span className="text-gray-500">재고를 세지 않아요</span>;
  }

  if (access === 'unknown') {
    return <span className="text-gray-500">확인 못 함</span>;
  }

  if (bundle) {
    const [first] = bundle;
    const others = bundle.length - 1;

    return (
      <>
        <p>
          {first?.name || '이름 없는 재고'}
          {others > 0 && ` 외 ${others}개`}
        </p>
        <p className="text-xs text-gray-500">
          재고 {bundle.length}개를 묶어서 팔아요
        </p>
      </>
    );
  }

  if (!sku) {
    return <span className="text-gray-500">연결 안 됨</span>;
  }

  return (
    <>
      <p>{sku.name || '이름 없는 재고'}</p>
      {quantityPerSale > 1 && (
        <p className="text-xs text-gray-500">
          1개 팔리면 {quantityPerSale}개 빠져요
        </p>
      )}
    </>
  );
}

export function StockCell(props: Props) {
  const {
    row,
    name,
    access,
    countsStock,
    canCreate,
    isUnknown,
    bundleHref,
    actions,
  } = props;
  const id = cellId('stock', row.key);

  if (isUnknown) {
    return (
      <div
        id={id}
        tabIndex={-1}
        className="flex flex-col items-start gap-1.5 rounded-md focus:outline-2 focus:outline-[#1c84c6]"
      >
        <p>재고가 만들어졌는지 아직 몰라요.</p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-label={`${name} 다시 확인`}
          onClick={actions.recheckSkus}
        >
          다시 확인
        </Button>
      </div>
    );
  }

  if (countsStock && access === 'edit' && !row.bundle) {
    return (
      <SkuPicker
        id={id}
        row={row}
        name={name}
        canCreate={canCreate}
        actions={actions}
      />
    );
  }

  return (
    <div
      id={id}
      tabIndex={-1}
      className="rounded-md focus:outline-2 focus:outline-[#1c84c6]"
    >
      <StockText row={row} access={access} countsStock={countsStock} />
      {countsStock && access === 'edit' && bundleHref && (
        <ShellLink
          href={bundleHref}
          className="text-xs underline underline-offset-4"
        >
          상품 매칭에서 바꾸기
        </ShellLink>
      )}
    </div>
  );
}
