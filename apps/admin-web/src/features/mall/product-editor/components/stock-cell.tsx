'use client';

import type { EditorRow } from '../model/editor-row';
import type { StockAccess } from '../model/table-access';

type Props = {
  row: EditorRow;
  access: StockAccess;
  countsStock: boolean;
};

export function StockCell({ row, access, countsStock }: Props) {
  const { bundle, sku, quantityPerSale } = row;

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
      <div>
        <p>
          {first?.name || '이름 없는 재고'}
          {others > 0 && ` 외 ${others}개`}
        </p>
        <p className="text-xs text-gray-500">
          재고 {bundle.length}개를 묶어서 팔아요
        </p>
      </div>
    );
  }

  if (!sku && access === 'read') {
    return <span className="text-gray-500">연결 안 됨</span>;
  }

  if (!sku) {
    return (
      <span className="block rounded-md border border-dashed border-gray-400 px-2 py-1.5 text-gray-500">
        연결한 재고가 없어요
      </span>
    );
  }

  return (
    <div>
      <p>{sku.name || '이름 없는 재고'}</p>
      {quantityPerSale > 1 && (
        <p className="text-xs text-gray-500">
          1개 팔리면 {quantityPerSale}개 빠져요
        </p>
      )}
    </div>
  );
}
