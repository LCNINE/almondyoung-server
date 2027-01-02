import type { ReactNode } from 'react';
import {
  OPTION_SORTS,
  PRODUCT_SORTS,
  type StockListState,
} from '../../utils/stock-query';
import { numberText } from '../../utils/stock-row';
import { Select } from '../filter-box';

export function StockToolbar({
  total,
  pickedCount,
  state,
  onApply,
  children,
}: {
  total: number | undefined;
  pickedCount: number;
  state: StockListState;
  onApply: (next: StockListState) => void;
  children?: ReactNode;
}) {
  return (
    <div className="mt-3.5 mb-1.5 flex flex-wrap items-center gap-1.5 text-[13px] text-[#222]">
      <span className="inline-flex h-[30px] border border-[#ccc] leading-[28px]">
        <b className="bg-[#eee] px-2.5">총</b>
        <span className="px-2.5">
          {total === undefined ? '-' : `${numberText(total)}상품`}
        </span>
        <span className="bg-[#eee] px-2.5">
          선택 {numberText(pickedCount)}개
        </span>
      </span>
      {children}
      <span className="ml-auto flex gap-1.5">
        <Select
          label="상품정렬"
          value={state.sort ?? ''}
          options={PRODUCT_SORTS}
          onChange={(sort) =>
            onApply({ ...state, sort: sort || undefined, page: 1 })
          }
        />
        <Select
          label="상품내 옵션정렬"
          value={state.optionSort ?? ''}
          options={OPTION_SORTS}
          onChange={(optionSort) =>
            onApply({ ...state, optionSort: optionSort || undefined, page: 1 })
          }
        />
      </span>
    </div>
  );
}
