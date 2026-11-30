'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ChevronRight, Folder } from 'lucide-react';
import { type MenuItem } from '@/lib/utils/menu';
import { cn } from '@/lib/utils/ui';
import { MenuItemBadges } from './menu-item-badges';
import { MenuItemTitle } from './menu-item-title';

const panelClassName =
  'absolute z-40 min-w-[185px] border border-[#c8c8c8] bg-white text-[13px] text-[#444] shadow-[0_2px_4px_rgba(0,0,0,0.35)]';
const rowClassName =
  'flex h-[30px] w-full items-center gap-[7px] pr-4 pl-[17px] text-left whitespace-nowrap';
const dividerClassName = 'border-b border-[#ddd] last:border-b-0';

function ListIcon() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 12 14"
      fill="currentColor"
      fillRule="evenodd"
      className="w-[11px] shrink-0"
    >
      <path d="M4 1.5a2 2 0 0 1 4 0h2.5A1.5 1.5 0 0 1 12 3v9.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 0 12.5V3a1.5 1.5 0 0 1 1.5-1.5zM2.5 6v1.200h1.200V6zm2.300 0v1.200h4.700V6zM2.5 9v1.200h1.200V9zm2.300 0v1.200h4.700V9z" />
    </svg>
  );
}

interface RowProps {
  item: MenuItem;
  onNavigate: () => void;
}

function LeafRow({ item, onNavigate }: RowProps) {
  if (!item.path || item.isComingSoon) {
    return (
      <span className={cn(rowClassName, 'text-gray-400')}>
        <ListIcon />
        <MenuItemTitle item={item} tone="sheet" />
        {item.isComingSoon && <span className="text-xs">준비중</span>}
      </span>
    );
  }

  return (
    <Link
      href={item.path}
      onClick={onNavigate}
      className={cn(rowClassName, 'hover:bg-[#16365c] hover:text-white')}
    >
      <ListIcon />
      <MenuItemTitle item={item} tone="sheet" />
      <MenuItemBadges item={item} />
    </Link>
  );
}

function SubRows({
  items,
  onNavigate,
}: {
  items: readonly MenuItem[];
  onNavigate: () => void;
}) {
  return items.map((item) =>
    item.children?.length ? (
      <div key={item.id} className={dividerClassName}>
        <p className="flex items-center gap-2 px-[17px] pt-2 pb-1 text-xs font-medium text-gray-500">
          <MenuItemTitle item={item} tone="sheet" />
        </p>
        <SubRows items={item.children} onNavigate={onNavigate} />
      </div>
    ) : (
      <div key={item.id} className={dividerClassName}>
        <LeafRow item={item} onNavigate={onNavigate} />
      </div>
    )
  );
}

function GroupRow({ item, onNavigate }: RowProps) {
  const [open, setOpen] = useState(false);

  return (
    <div
      className="relative"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={cn(rowClassName, open && 'bg-[#16365c] text-white')}
      >
        {item.step === undefined && (
          <Folder
            aria-hidden
            strokeWidth={0}
            className="size-[13px] shrink-0 fill-current"
          />
        )}
        <MenuItemTitle item={item} tone="sheet" />
        <ChevronRight aria-hidden strokeWidth={4} className="size-3 shrink-0" />
      </button>
      {open && (
        <div
          className={cn(
            panelClassName,
            '-top-px left-full max-h-[60svh] overflow-y-auto border-t-2 border-t-[#12263f]'
          )}
        >
          <SubRows items={item.children ?? []} onNavigate={onNavigate} />
        </div>
      )}
    </div>
  );
}

/** 헤더 큰 메뉴에 마우스를 올리면 아래로 펼쳐지는 하위 메뉴. 묶음은 오른쪽으로 한 번 더 펼친다. */
export function TopMenuPanel({
  items,
  onNavigate,
}: {
  items: readonly MenuItem[];
  onNavigate: () => void;
}) {
  return (
    <div className={cn(panelClassName, 'top-full left-0 border-t-0')}>
      {items.map((item) => (
        <div key={item.id} className={dividerClassName}>
          {item.children?.length ? (
            <GroupRow item={item} onNavigate={onNavigate} />
          ) : (
            <LeafRow item={item} onNavigate={onNavigate} />
          )}
        </div>
      ))}
    </div>
  );
}
