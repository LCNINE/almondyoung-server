'use client';

import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import { ShellLink } from '@/components/layout/tenant-shell/shell-link';
import { useDeliveryProfiles } from '@/lib/services/inventory';
import { cn } from '@/lib/utils/cn';
import {
  MUTED,
  SELECT_ARROW,
} from '@/features/order/matching/components/mockup-styles';
import { CREATE_LINK, SELECT, type SelectProps } from './select-styles';

export function DeliveryProfileSelect({
  id,
  value,
  emptyLabel,
  onChange,
}: SelectProps) {
  const { data: profiles = [], isLoading, isError } = useDeliveryProfiles();

  return isLoading ? (
    <p className={cn(MUTED, 'm-0')}>불러오는 중…</p>
  ) : isError ? (
    <p className="m-0 text-[#c00]">배송 프로필을 불러오지 못했습니다.</p>
  ) : profiles.length === 0 ? (
    <p className="m-0 text-[#c00]">
      배송 프로필이 없습니다 —{' '}
      <Link href="/inventory/delivery-profiles" className="underline">
        먼저 등록하세요
      </Link>
      .
    </p>
  ) : (
    <div className="flex items-center gap-1.5">
      <span className="relative flex min-w-0 flex-1">
        <select
          id={id}
          className={SELECT}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">{emptyLabel}</option>
          {profiles.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <ChevronDown aria-hidden="true" className={SELECT_ARROW} />
      </span>
      <ShellLink
        href="/inventory/delivery-profiles"
        target="_blank"
        rel="noopener noreferrer"
        className={CREATE_LINK}
      >
        배송 프로필 만들기
      </ShellLink>
    </div>
  );
}
