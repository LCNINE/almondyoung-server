/** @format */

// src/components/layout/sidebar-menu-item.tsx
'use client';

import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils/ui';
import { menuLabel, type MenuItem } from '@/lib/utils/menu';
import { Badge } from '@/components/ui/badge';
import { MenuItemBadges } from './menu-item-badges';
import { StepDoneText } from './order-step-remaining';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarMenuSub,
  SidebarMenuSubItem,
  SidebarMenuSubButton,
} from '@/components/ui/sidebar';

interface SidebarMenuItemRecursiveProps {
  item: MenuItem;
  activeItem?: string;
  collapsedItems: string[];
  onToggleExpanded: (itemId: string) => void;
  onItemClick: (item: MenuItem) => void;
  level?: number;
}

export function SidebarMenuItemRecursive({
  item,
  activeItem,
  collapsedItems,
  onToggleExpanded,
  onItemClick,
  level = 0,
}: SidebarMenuItemRecursiveProps) {
  const hasChildren = item.children && item.children.length > 0;
  const isExpanded = !collapsedItems.includes(item.id);
  const isActive = activeItem === item.id;
  const isComingSoon = item.isComingSoon;

  const rowClassName =
    'h-auto min-h-[33px] translate-x-0 gap-1.5 rounded-none border-b border-sidebar-border py-1.5 pr-2 text-[13px] leading-[18px]';
  const groupRowClassName = cn(
    rowClassName,
    'group/row min-h-[37px] bg-sidebar pl-[19px] text-sm font-bold',
    level > 0 && 'min-h-[33px] bg-[#0b1c34] text-[13px]'
  );
  const leafRowClassName = cn(
    rowClassName,
    'bg-[#0b1c34] data-[active=true]:bg-[#4692f7] data-[active=true]:font-normal data-[active=true]:text-white data-[active=true]:hover:bg-[#4692f7] data-[active=true]:hover:text-white',
    level < 2 ? 'pl-[19px]' : 'pl-[35px]'
  );
  const subListClassName = 'm-0 translate-x-0 gap-0 border-l-0 p-0';

  const title = (
    <StepDoneText
      item={item}
      className="min-w-0 flex-1 break-keep whitespace-normal!"
    >
      {menuLabel(item)}
      {item.must && ' (필수)'}
    </StepDoneText>
  );
  const comingSoonBadge = isComingSoon && (
    <Badge variant="secondary" className="ml-auto text-xs">
      준비중
    </Badge>
  );

  if (hasChildren) {
    const Row = level === 0 ? SidebarMenuItem : SidebarMenuSubItem;
    const groupRow = (
      <>
        {title}
        <ChevronRight className="size-4 shrink-0 transition-transform duration-200 group-hover/row:opacity-100 group-focus-visible/row:opacity-100 group-data-[state=open]/row:rotate-90 [[data-state=open]:not(:hover,:focus-visible)>&]:opacity-0" />
        {comingSoonBadge}
      </>
    );

    return (
      <Collapsible
        open={isExpanded}
        onOpenChange={() => !isComingSoon && onToggleExpanded(item.id)}
      >
        <Row>
          <CollapsibleTrigger asChild>
            {level === 0 ? (
              <SidebarMenuButton
                disabled={isComingSoon}
                className={groupRowClassName}
              >
                {groupRow}
              </SidebarMenuButton>
            ) : (
              <SidebarMenuSubButton
                aria-disabled={isComingSoon}
                className={groupRowClassName}
              >
                {groupRow}
              </SidebarMenuSubButton>
            )}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <SidebarMenuSub className={subListClassName}>
              {item.children?.map((child) => (
                <SidebarMenuItemRecursive
                  key={child.id}
                  item={child}
                  activeItem={activeItem}
                  collapsedItems={collapsedItems}
                  onToggleExpanded={onToggleExpanded}
                  onItemClick={onItemClick}
                  level={level + 1}
                />
              ))}
            </SidebarMenuSub>
          </CollapsibleContent>
        </Row>
      </Collapsible>
    );
  }

  if (level === 0) {
    return (
      <SidebarMenuItem>
        {item.path && !isComingSoon ? (
          <SidebarMenuButton
            asChild
            isActive={isActive}
            className={leafRowClassName}
          >
            <Link href={item.path} onClick={() => onItemClick(item)}>
              {title}
              <MenuItemBadges item={item} />
            </Link>
          </SidebarMenuButton>
        ) : (
          <SidebarMenuButton
            isActive={isActive}
            disabled={isComingSoon}
            className={leafRowClassName}
            onClick={() => onItemClick(item)}
          >
            {title}
            {comingSoonBadge}
            <MenuItemBadges item={item} />
          </SidebarMenuButton>
        )}
      </SidebarMenuItem>
    );
  }

  return (
    <SidebarMenuSubItem>
      {item.path && !isComingSoon ? (
        <SidebarMenuSubButton
          asChild
          isActive={isActive}
          className={leafRowClassName}
        >
          <Link href={item.path} onClick={() => onItemClick(item)}>
            {title}
            <MenuItemBadges item={item} />
          </Link>
        </SidebarMenuSubButton>
      ) : (
        <SidebarMenuSubButton
          isActive={isActive}
          aria-disabled={isComingSoon}
          className={leafRowClassName}
          onClick={() => !isComingSoon && onItemClick(item)}
        >
          {title}
          {comingSoonBadge}
        </SidebarMenuSubButton>
      )}
    </SidebarMenuSubItem>
  );
}
