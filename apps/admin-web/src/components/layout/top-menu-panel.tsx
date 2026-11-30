'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { type MenuItem } from '@/lib/utils/menu';
import { menuIconOf } from '@/lib/utils/menu-icons';
import { cn } from '@/lib/utils/ui';
import { MenuItemBadges } from './menu-item-badges';
import { MenuItemTitle } from './menu-item-title';
import { hasSolidMenuIcon, SolidMenuIcon } from './solid-menu-icon';

const panelClassName =
  'absolute z-40 min-w-[185px] border border-[#c8c8c8] bg-white text-[13px] text-[#4c4c4c] shadow-[0_2px_4px_rgba(0,0,0,0.35)]';
const rowClassName =
  'flex h-[30px] w-full items-center gap-[5px] pr-4 pl-4 text-left whitespace-nowrap';
const dividerClassName = 'border-b border-[#e9e9e9] last:border-b-0';

function RowIcon({ id }: { id: string }) {
  if (hasSolidMenuIcon(id)) {
    return <SolidMenuIcon id={id} className="size-3.5" />;
  }

  const Icon = menuIconOf(id);

  return <Icon aria-hidden strokeWidth={2.4} className="size-3.5 shrink-0" />;
}

interface RowProps {
  item: MenuItem;
  onNavigate: () => void;
}

function LeafRow({ item, onNavigate }: RowProps) {
  if (!item.path || item.isComingSoon) {
    return (
      <span className={cn(rowClassName, 'text-gray-400')}>
        <RowIcon id={item.id} />
        <MenuItemTitle item={item} />
        {item.isComingSoon && <span className="text-xs">준비중</span>}
      </span>
    );
  }

  return (
    <Link
      href={item.path}
      onClick={onNavigate}
      className={cn(rowClassName, 'hover:bg-[#15385d] hover:text-white')}
    >
      <RowIcon id={item.id} />
      <MenuItemTitle item={item} />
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
          <MenuItemTitle item={item} />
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

function StepRows({
  items,
  onNavigate,
}: {
  items: readonly MenuItem[];
  onNavigate: () => void;
}) {
  return items.map((item, index) => {
    const continuesSteps =
      item.step !== undefined && items[index - 1]?.step !== undefined;
    const rows = item.children?.length ? item.children : [item];

    return rows.map((row, rowIndex) => (
      <div
        key={row.id}
        className={cn(
          'border-t border-[#e9e9e9] first:border-t-0',
          rowIndex === 0 && !continuesSteps && 'border-[#999]'
        )}
      >
        <LeafRow
          item={{ ...row, no: undefined, must: undefined }}
          onNavigate={onNavigate}
        />
      </div>
    ));
  });
}

interface GroupRowProps extends RowProps {
  onGroupClick?: (id: string) => void;
}

function GroupRow({ item, onNavigate, onGroupClick }: GroupRowProps) {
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
        onClick={() =>
          onGroupClick ? onGroupClick(item.id) : setOpen((value) => !value)
        }
        className={cn(rowClassName, open && 'bg-[#15385d] text-white')}
      >
        <RowIcon id={item.id} />
        <MenuItemTitle item={item} />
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

/** 헤더 큰 메뉴에 마우스를 올리면 아래로 펼쳐지는 하위 메뉴. 묶음은 오른쪽으로 한 번 더 펼치고, STEP 메뉴는 한 줄로 이어 보인다. */
export function TopMenuPanel({
  items,
  onNavigate,
  onGroupClick,
}: {
  items: readonly MenuItem[];
  onNavigate: () => void;
  onGroupClick?: (id: string) => void;
}) {
  if (items.some((item) => item.step !== undefined)) {
    return (
      <div
        className={cn(
          panelClassName,
          'top-full left-0 max-h-[calc(100svh-58px)] overflow-y-auto border-t-0 border-b-[#999]'
        )}
      >
        <StepRows items={items} onNavigate={onNavigate} />
      </div>
    );
  }

  return (
    <div className={cn(panelClassName, 'top-full left-0 border-t-0')}>
      {items.map((item) => (
        <div key={item.id} className={dividerClassName}>
          {item.children?.length ? (
            <GroupRow
              item={item}
              onNavigate={onNavigate}
              onGroupClick={onGroupClick}
            />
          ) : (
            <LeafRow item={item} onNavigate={onNavigate} />
          )}
        </div>
      ))}
    </div>
  );
}
