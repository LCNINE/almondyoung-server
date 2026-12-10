/** @format */

// src/components/layout/main-layout.tsx
'use client';

import { Suspense, useCallback, useState, useEffect } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { Header } from './header';
import { AppSidebar } from './app-sidebar';
import { SidebarProvider } from '@/components/ui/sidebar';
import { cn } from '@/lib/utils/ui';
import { type MenuItem, getActiveMenuAndItem } from '@/lib/utils/menu';
import { sidebarOpenOnEntry } from './sidebar-open-on-entry';

interface AdminShellProps {
  banner?: React.ReactNode;
  children: React.ReactNode;
}

interface ActiveMenuSyncProps {
  onActive: (menuId: string, itemId: string | undefined) => void;
  onAddress: (address: string) => void;
}

function ActiveMenuSync({ onActive, onAddress }: ActiveMenuSyncProps) {
  const pathname = usePathname();
  const search = useSearchParams().toString();

  useEffect(() => {
    const { menuId, itemId } = getActiveMenuAndItem(pathname, search);

    onAddress(search ? `${pathname}?${search}` : pathname);

    if (menuId) {
      onActive(menuId, itemId || undefined);
    }
  }, [pathname, search, onActive, onAddress]);

  return null;
}

export function AdminShell({ children, banner }: AdminShellProps) {
  const pathname = usePathname();
  const [activeMenu, setActiveMenu] = useState(
    () => getActiveMenuAndItem(pathname).menuId ?? ''
  );
  const [activeItem, setActiveItem] = useState<string | undefined>();
  const [address, setAddress] = useState(pathname);

  // 아카이브는 자기 사이드바(문서 트리)를 직접 그리고 화면 높이를 꽉 채운다.
  // 다른 경로의 레이아웃은 그대로 둔다.
  const isArchive = pathname.startsWith('/archive');

  const [sidebarOpen, setSidebarOpen] = useState(() =>
    sidebarOpenOnEntry(pathname)
  );

  useEffect(() => {
    setSidebarOpen(sidebarOpenOnEntry(pathname));
  }, [pathname]);

  const handleActive = useCallback(
    (menuId: string, itemId: string | undefined) => {
      setActiveMenu(menuId);
      setActiveItem(itemId);
    },
    []
  );

  const handleItemClick = (item: MenuItem) => {
    setActiveItem(item.id);
  };

  return (
    <SidebarProvider
      open={sidebarOpen}
      onOpenChange={setSidebarOpen}
      style={{ '--sidebar-width': '187px' } as React.CSSProperties}
      className={cn('flex-col', isArchive && 'h-svh overflow-hidden')}
    >
      <Suspense fallback={null}>
        <ActiveMenuSync onActive={handleActive} onAddress={setAddress} />
      </Suspense>
      <Header
        activeMenu={activeMenu}
        activeItem={activeItem}
        address={address}
        onMenuChange={setActiveMenu}
      />
      <div className="flex min-h-0 flex-1">
        {isArchive || pathname === '/' ? null : (
          <div className="hidden lg:flex">
            <AppSidebar
              activeMenu={activeMenu}
              activeItem={activeItem}
              address={address}
              onItemClick={handleItemClick}
            />
          </div>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          {banner}
          <main
            className={cn(
              'bg-white',
              isArchive ? 'min-h-0 flex-1 overflow-hidden' : 'py-4'
            )}
          >
            {children}
          </main>
        </div>
      </div>
    </SidebarProvider>
  );
}
