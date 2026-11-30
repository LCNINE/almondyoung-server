'use client';

import { usePathname, useRouter } from 'next/navigation';
import { ChevronDown } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { usePermissions } from '@/hooks/use-permission';
import { filterMenuItems, firstAccessiblePathIn } from '@/lib/auth/screen-access';
import { guardedNavigate, navigateTo } from '@/lib/navigation-guard';
import { IconComponent } from '@/lib/utils/icons';
import { mainMenus, type MainMenu } from '@/lib/utils/menu';
import { cn } from '@/lib/utils/ui';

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

const buttonClassName = (active: boolean) =>
  cn(
    'flex h-full items-center gap-[7px] border-b-[3px] px-2 text-[15px] font-semibold whitespace-nowrap outline-hidden transition-colors hover:text-primary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary xl:px-3.5',
    active ? 'border-primary text-primary' : 'border-transparent text-gray-800'
  );

interface TopMenuProps {
  activeMenu: string;
  onMenuChange: (menuId: string) => void;
}

export function TopMenu({ activeMenu, onMenuChange }: TopMenuProps) {
  const router = useRouter();
  const pathname = usePathname();
  const { status, permissions } = usePermissions();

  const visibleMenus =
    status === 'ready'
      ? mainMenus.filter(
          (menu) => filterMenuItems(menu.children, permissions).length > 0
        )
      : [];
  const { primary, rest } = splitTopMenus(visibleMenus);
  const isActive = (menu: MainMenu) => pathname !== '/' && menu.id === activeMenu;
  const activeRest = rest.find(isActive);

  const goToMenu = (menu: MainMenu) => {
    const path = firstAccessiblePathIn(menu, permissions);

    guardedNavigate(() => {
      onMenuChange(menu.id);

      if (path) {
        navigateTo(router, path);
      }
    });
  };

  return (
    <nav aria-label="큰 메뉴" className="hidden h-full gap-0.5 lg:flex">
      {primary.map((menu) => (
        <button
          key={menu.id}
          type="button"
          aria-current={isActive(menu) ? 'page' : undefined}
          onClick={() => goToMenu(menu)}
          className={buttonClassName(isActive(menu))}
        >
          <IconComponent
            name={menu.icon}
            className="hidden size-[17px] shrink-0 min-[1360px]:block"
          />
          {menuTitle(menu)}
        </button>
      ))}

      {rest.length > 0 && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger
            className={cn(
              buttonClassName(activeRest !== undefined),
              'group/more'
            )}
          >
            {activeRest ? menuTitle(activeRest) : '더보기'}
            <ChevronDown className="size-[17px] shrink-0 transition-transform group-data-[state=open]/more:rotate-180" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            sideOffset={0}
            className="w-[180px] rounded-t-none rounded-b-lg p-1.5"
          >
            {rest.map((menu) => (
              <DropdownMenuItem
                key={menu.id}
                aria-current={isActive(menu) ? 'page' : undefined}
                onSelect={() => goToMenu(menu)}
                className={cn(
                  'cursor-pointer px-3 py-[9px] font-medium',
                  isActive(menu) && 'text-primary'
                )}
              >
                {menuTitle(menu)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </nav>
  );
}
