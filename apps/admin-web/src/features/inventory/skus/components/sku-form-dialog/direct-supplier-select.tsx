'use client';

import { ChevronDown } from 'lucide-react';
import { ShellLink } from '@/components/layout/tenant-shell/shell-link';
import { useSuppliers } from '@/lib/services/inventory';
import { cn } from '@/lib/utils/cn';
import { directDeliverySuppliers } from '@/lib/utils/direct-delivery-suppliers';
import {
  MUTED,
  SELECT_ARROW,
} from '@/features/order/matching/components/mockup-styles';
import { SELECT, type SelectProps } from './select-styles';

export function DirectSupplierSelect({
  id,
  value,
  emptyLabel,
  onChange,
}: SelectProps) {
  const { data, isLoading, isError } = useSuppliers({
    isDirectDelivery: true,
    limit: 100,
  });
  const suppliers = directDeliverySuppliers(data?.data);

  return isLoading ? (
    <p className={cn(MUTED, 'm-0')}>불러오는 중…</p>
  ) : isError ? (
    <p className="m-0 text-[#c00]">직배 입점사를 불러오지 못했습니다.</p>
  ) : suppliers.length === 0 ? (
    <p className="m-0 text-[#c00]">
      직배 공급사가 없습니다 —{' '}
      <ShellLink href="/inventory/suppliers" className="underline">
        공급사 화면에서 ‘직배’로 등록하세요
      </ShellLink>
      .
    </p>
  ) : (
    <span className="relative flex w-full">
      <select
        id={id}
        className={SELECT}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">{emptyLabel}</option>
        {suppliers.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
      <ChevronDown aria-hidden="true" className={SELECT_ARROW} />
    </span>
  );
}
