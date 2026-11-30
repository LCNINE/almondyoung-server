/** @format */

// src/components/layout/app-sidebar.tsx
'use client';

import { getMenuById, type MenuItem } from '@/lib/utils/menu';
import { useOrderStats } from '@/lib/services/orders';
import { useAdminUserCount } from '@/lib/services/users';
import { usePermissions, useCan } from '@/hooks/use-permission';
import { filterMenuItems } from '@/lib/auth/screen-access';
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarHeader,
  SidebarMenu,
  SidebarRail,
  SidebarTrigger,
} from '@/components/ui/sidebar';
import { SidebarMenuItemRecursive } from './sidebar-menu-item';
import { useCollapsedGroups } from './use-collapsed-groups';

const SIDEBAR_COLORS = {
  '--sidebar': '#132641',
  '--sidebar-foreground': '#dcdcdc',
  '--sidebar-accent': '#2c3e59',
  '--sidebar-border': '#2c3e59',
} as React.CSSProperties;

interface AppSidebarProps {
  activeMenu: string;
  activeItem?: string;
  address: string;
  onItemClick: (item: MenuItem) => void;
}

export function AppSidebar({
  activeMenu,
  activeItem,
  address,
  onItemClick,
}: AppSidebarProps) {
  const currentMenu = getMenuById(activeMenu);

  // 메뉴는 화면 진입과 같은 경로 권한표로 거른다. 권한을 받기 전엔 비워 둔다(다 보였다 숨기지 않는다).
  const { status: permissionStatus, permissions } = usePermissions();
  const permissionsReady = permissionStatus === 'ready';
  const visibleChildren =
    currentMenu && permissionsReady
      ? filterMenuItems(currentMenu.children, permissions)
      : [];

  const { collapsedItems, toggleCollapsed } = useCollapsedGroups(
    currentMenu?.children,
    activeItem,
    address
  );

  // 배지는 그 메뉴가 보이는 사람에게만 조회한다 — 권한 없는 사람이 셸에서 403 을 내지 않게.
  const canSeeOrderStats = useCan(['order.order.read']);
  const canSeeAccounts = useCan(['customer.profile.read']);
  const { data: orderStats } = useOrderStats({
    enabled: canSeeOrderStats.status === 'ready' && canSeeOrderStats.allowed,
  });
  const { data: adminUserCount } = useAdminUserCount({
    enabled: canSeeAccounts.status === 'ready' && canSeeAccounts.allowed,
  });

  const menuCounts: Record<string, { label: string; value?: number }> = {
    'order-shipment': { label: '오늘 주문수', value: orderStats?.todayCount },
    company: { label: '등록된 계정 수', value: adminUserCount },
  };
  const menuCount = menuCounts[activeMenu];

  // 홈이거나 하위 메뉴가 하나도 안 남은 메뉴는 사이드바를 그리지 않는다. 큰 메뉴는 헤더에 있다.
  if (!currentMenu || (permissionsReady && visibleChildren.length === 0)) {
    return null;
  }

  return (
    <Sidebar
      collapsible="icon"
      className="top-[58px] h-[calc(100svh-58px)] border-r text-sidebar-foreground"
      style={SIDEBAR_COLORS}
    >
      <SidebarHeader className="h-[60px] flex-row items-center justify-between gap-1 py-4 pr-2 pl-[19px] group-data-[collapsible=icon]:px-2">
        <span className="flex h-7 min-w-0 items-center border-l-4 border-white pl-[5px] text-lg whitespace-nowrap text-white group-data-[collapsible=icon]:hidden">
          {currentMenu.title}
        </span>
        <SidebarTrigger className="shrink-0 text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground" />
      </SidebarHeader>

      <SidebarContent className="gap-0 group-data-[collapsible=icon]:hidden">
        {menuCount && (
          <p className="flex h-[37px] shrink-0 items-center pl-[19px] text-sm font-bold">
            {menuCount.label} : {menuCount.value?.toLocaleString('ko-KR') ?? '-'}
          </p>
        )}
        <SidebarGroup className="border-t border-sidebar-border p-0">
          <SidebarMenu className="gap-0">
            {visibleChildren.map((item) => (
              <SidebarMenuItemRecursive
                key={item.id}
                item={item}
                activeItem={activeItem}
                collapsedItems={collapsedItems}
                onToggleExpanded={toggleCollapsed}
                onItemClick={onItemClick}
              />
            ))}
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>

      <SidebarRail />
    </Sidebar>
  );
}
