'use client';

import { useState, useTransition } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { ChevronDown } from 'lucide-react';
import { usePermissions } from '@/hooks/use-permission';
import {
  filterMenuItems,
  firstAccessiblePathIn,
} from '@/lib/auth/screen-access';
import { guardedNavigate, navigateTo } from '@/lib/navigation-guard';
import { IconComponent } from '@/lib/utils/icons';
import { mainMenus, type MainMenu } from '@/lib/utils/menu';
import { cn } from '@/lib/utils/ui';
import { hasSolidMenuIcon, SolidMenuIcon } from './solid-menu-icon';
import { TopMenuPanel } from './top-menu-panel';

const PRIMARY_MENU_IDS = [
  'order-shipment',
  'customer-service',
  'product-management',
  'inventory-product',
  'account-management',
  'sales-statistics',
];

const SHORT_TITLES: Record<string, string> = {
  'account-management': '고객/채널',
};

const menuTitle = (menu: MainMenu) => SHORT_TITLES[menu.id] ?? menu.title;

export function splitTopMenus(menus: readonly MainMenu[]): {
  primary: MainMenu[];
  rest: MainMenu[];
} {
  return {
    primary: PRIMARY_MENU_IDS.flatMap((id) =>
      menus.filter((menu) => menu.id === id)
    ),
    rest: menus.filter((menu) => !PRIMARY_MENU_IDS.includes(menu.id)),
  };
}

const buttonClassName = (active: boolean, open: boolean) =>
  cn(
    'relative flex h-full items-center gap-1 border border-transparent px-2 text-[15px] font-semibold whitespace-nowrap text-gray-800 outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary xl:px-3.5 min-[1360px]:px-5',
    active &&
      'text-[#007dff] after:absolute after:inset-x-0 after:-bottom-[2px] after:h-px after:bg-[#007dff]',
    open &&
      'z-50 h-[calc(100%+2px)] border-[#2f7df6] border-b-white bg-white text-[#2f7df6] after:hidden'
  );

interface TopMenuProps {
  activeMenu: string;
}

const MORE_ID = 'more';

export function TopMenu({ activeMenu }: TopMenuProps) {
  const router = useRouter();
  const pathname = usePathname();
  const { status, permissions } = usePermissions();
  const [openId, setOpenId] = useState<string | null>(null);
  const [isNavigating, startNavigation] = useTransition();

  const visibleMenus =
    status === 'ready'
      ? mainMenus
          .map((menu) => ({
            ...menu,
            children: filterMenuItems(menu.children, permissions),
          }))
          .filter((menu) => menu.children.length > 0)
      : [];
  const { primary, rest } = splitTopMenus(visibleMenus);
  const isActive = (menu: MainMenu) =>
    pathname !== '/' && menu.id === activeMenu;
  const activeRest = rest.find(isActive);
  const close = () => setOpenId(null);

  const goToMenu = (menu: MainMenu) => {
    const path = firstAccessiblePathIn(menu, permissions);

    if (!path) {
      return;
    }

    guardedNavigate(() => {
      startNavigation(() => navigateTo(router, path));
    }, path);
  };

  const hoverProps = (id: string) => ({
    className: 'relative h-full',
    onMouseEnter: () => setOpenId(id),
    onMouseLeave: close,
  });

  return (
    <nav
      aria-label="큰 메뉴"
      aria-busy={isNavigating}
      className={cn(
        'hidden h-full lg:flex',
        isNavigating && '[&_button]:cursor-progress'
      )}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          close();
        }
      }}
    >
      {primary.map((menu) => (
        <div key={menu.id} {...hoverProps(menu.id)}>
          <button
            type="button"
            aria-current={isActive(menu) ? 'page' : undefined}
            onClick={() => goToMenu(menu)}
            className={buttonClassName(isActive(menu), openId === menu.id)}
          >
            {hasSolidMenuIcon(menu.id) ? (
              <SolidMenuIcon
                id={menu.id}
                className="hidden size-4 min-[1360px]:block"
              />
            ) : (
              <IconComponent
                name={menu.icon}
                className="hidden size-[17px] shrink-0 min-[1360px]:block"
              />
            )}
            {menuTitle(menu)}
          </button>
          {openId === menu.id && (
            <TopMenuPanel items={menu.children} onNavigate={close} />
          )}
        </div>
      ))}

      {rest.length > 0 && (
        <div {...hoverProps(MORE_ID)}>
          <button
            type="button"
            aria-expanded={openId === MORE_ID}
            onClick={() => setOpenId(MORE_ID)}
            className={buttonClassName(
              activeRest !== undefined,
              openId === MORE_ID
            )}
          >
            {activeRest ? menuTitle(activeRest) : '더보기'}
            <ChevronDown
              className={cn(
                'size-[17px] shrink-0 transition-transform',
                openId === MORE_ID && 'rotate-180'
              )}
            />
          </button>
          {openId === MORE_ID && (
            <TopMenuPanel
              items={rest.map(({ id, title, icon, children }) => ({
                id,
                title,
                icon,
                children,
              }))}
              onNavigate={close}
              onGroupClick={(id) => {
                const menu = rest.find((candidate) => candidate.id === id);

                if (menu) {
                  close();
                  goToMenu(menu);
                }
              }}
            />
          )}
        </div>
      )}
    </nav>
  );
}
