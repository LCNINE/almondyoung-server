'use client';

import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils/ui';
import type { SaleMode } from '../model/editor-row';
import { SALE_MODES, findSaleMode } from '../model/sale-mode-labels';

type Props = Omit<ComponentProps<'select'>, 'value' | 'onChange'> & {
  value: SaleMode | '';
  emptyLabel?: string;
  onChange: (value: SaleMode | undefined) => void;
};

export function SaleModeSelect({
  value,
  emptyLabel,
  className,
  onChange,
  ...props
}: Props) {
  return (
    <select
      value={value}
      className={cn(
        'h-9 w-full cursor-pointer rounded-md border border-input bg-white px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50',
        className
      )}
      onChange={(event) => onChange(findSaleMode(event.target.value))}
      {...props}
    >
      {emptyLabel && <option value="">{emptyLabel}</option>}
      {SALE_MODES.map((mode) => (
        <option key={mode.value} value={mode.value}>
          {mode.label}
        </option>
      ))}
    </select>
  );
}
