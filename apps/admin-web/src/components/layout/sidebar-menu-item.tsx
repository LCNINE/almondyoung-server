/** @format */

// src/components/layout/sidebar-menu-item.tsx
'use client';

import Link from 'next/link';
import { ChevronRight, Folder, FileText } from 'lucide-react';
import { cn } from '@/lib/utils/ui';
import { type MenuItem } from '@/lib/utils/menu';
import { Badge } from '@/components/ui/badge';
import { MenuItemBadges } from './menu-item-badges';
import { MenuItemTitle } from './menu-item-title';
import { IconComponent } from '@/lib/utils/icons';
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

  const renderIcon = () => {
    if (item.step !== undefined) {
      return null;
    }

    if (item.icon) {
      return <IconComponent name={item.icon} className="size-4 shrink-0" />;
    }
    if (hasChildren) {
      return <Folder className="size-4 shrink-0" />;
    }
    return <FileText className="size-4 shrink-0" />;
  };

  const titleClassName =
    'flex min-w-0 flex-1 items-center gap-2 group-data-[collapsible=icon]:hidden';
  const rowClassName =
    'h-[38px] gap-1.5 rounded-none bg-[hsl(217_33%_21%)] pr-2.5 pl-3 font-semibold hover:bg-sidebar-accent data-[active=true]:bg-sidebar-accent data-[active=true]:font-semibold';
  const subRowClassName = cn(
    'h-9 translate-x-0 rounded-none border-b border-[hsl(217_33%_21%)] pr-3',
    level === 1 ? 'pl-[18px]' : 'pl-[30px]'
  );
  const subLeafClassName = cn(
    subRowClassName,
    'data-[active=true]:bg-primary data-[active=true]:text-white data-[active=true]:hover:bg-primary data-[active=true]:hover:text-white'
  );
  const subListClassName = 'm-0 translate-x-0 gap-0 border-l-0 p-0';

  if (level === 0) {
    if (hasChildren) {
      return (
        <Collapsible
          open={isExpanded}
          onOpenChange={() => onToggleExpanded(item.id)}
          className="group/collapsible"
        >
          <SidebarMenuItem>
            <CollapsibleTrigger asChild>
              <SidebarMenuButton
                tooltip={item.title}
                disabled={isComingSoon}
                className={rowClassName}
              >
                {renderIcon()}
                <span className={titleClassName}>
                  <MenuItemTitle item={item} tone="sidebar" />
                </span>
                <ChevronRight className="ml-auto transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90 group-data-[collapsible=icon]:hidden" />
                {isComingSoon && (
                  <Badge
                    variant="secondary"
                    className="ml-auto text-xs group-data-[collapsible=icon]:hidden"
                  >
                    준비중
                  </Badge>
                )}
              </SidebarMenuButton>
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
          </SidebarMenuItem>
        </Collapsible>
      );
    }

    // 최상위 레벨이지만 children이 없는 경우
    return (
      <SidebarMenuItem>
        {item.path ? (
          <SidebarMenuButton
            asChild
            isActive={isActive}
            tooltip={item.title}
            disabled={isComingSoon}
            className={rowClassName}
          >
            <Link href={item.path} onClick={() => onItemClick(item)}>
              {renderIcon()}
              <span className={titleClassName}>
                <MenuItemTitle item={item} tone="sidebar" />
              </span>
              {isComingSoon && (
                <Badge
                  variant="secondary"
                  className="ml-auto text-xs group-data-[collapsible=icon]:hidden"
                >
                  준비중
                </Badge>
              )}
              <MenuItemBadges item={item} />
            </Link>
          </SidebarMenuButton>
        ) : (
          <SidebarMenuButton
            isActive={isActive}
            tooltip={item.title}
            disabled={isComingSoon}
            className={rowClassName}
            onClick={() => onItemClick(item)}
          >
            {renderIcon()}
            <span className={titleClassName}>
              <MenuItemTitle item={item} tone="sidebar" />
            </span>
            {isComingSoon && (
              <Badge
                variant="secondary"
                className="ml-auto text-xs group-data-[collapsible=icon]:hidden"
              >
                준비중
              </Badge>
            )}
            <MenuItemBadges item={item} />
          </SidebarMenuButton>
        )}
      </SidebarMenuItem>
    );
  }

  // 하위 메뉴 아이템 (level > 0)
  if (hasChildren) {
    return (
      <Collapsible
        open={isExpanded}
        onOpenChange={() => !isComingSoon && onToggleExpanded(item.id)}
        className="group/collapsible"
      >
        <SidebarMenuSubItem>
          <CollapsibleTrigger asChild>
            <SidebarMenuSubButton
              aria-disabled={isComingSoon}
              className={cn(
                subRowClassName,
                isComingSoon && 'opacity-50 pointer-events-none'
              )}
            >
              <ChevronRight className="size-3 transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90" />
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <MenuItemTitle item={item} tone="sidebar" />
              </span>
              {isComingSoon && (
                <Badge variant="secondary" className="ml-auto text-xs">
                  준비중
                </Badge>
              )}
            </SidebarMenuSubButton>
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
        </SidebarMenuSubItem>
      </Collapsible>
    );
  }

  // 하위 메뉴의 리프 노드
  return (
    <SidebarMenuSubItem>
      {item.path && !isComingSoon ? (
        <SidebarMenuSubButton
          asChild
          isActive={isActive}
          className={subLeafClassName}
        >
          <Link href={item.path} onClick={() => onItemClick(item)}>
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <MenuItemTitle item={item} tone="sidebar" />
            </span>
            <MenuItemBadges item={item} />
          </Link>
        </SidebarMenuSubButton>
      ) : (
        <SidebarMenuSubButton
          isActive={isActive}
          aria-disabled={isComingSoon}
          className={cn(
            subLeafClassName,
            isComingSoon && 'opacity-50 pointer-events-none'
          )}
          onClick={() => !isComingSoon && onItemClick(item)}
        >
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <MenuItemTitle item={item} tone="sidebar" />
          </span>
          {isComingSoon && (
            <Badge variant="secondary" className="ml-auto text-xs">
              준비중
            </Badge>
          )}
        </SidebarMenuSubButton>
      )}
    </SidebarMenuSubItem>
  );
}
