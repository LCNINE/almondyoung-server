// src/components/layout/header.tsx
'use client';

import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { AssistantButton } from '@/features/assistant/components/assistant-button';
import { discardCsDraftsOnSignout } from '@/features/cs/order-lookup/cs-draft-owner';
import { MobileNav } from './mobile-nav';
import { TopMenu } from './top-menu';
import { useSignout } from '@/lib/services/auth';
import { usePermissions } from '@/hooks/use-permission';
import { useMe } from '@/lib/services/users';
import { Loader2, LogOut, User } from 'lucide-react';
import { toast } from 'sonner';

// cmdk's generated ids differ across the streamed server/client shell. Keep
// the search slot stable, then mount the existing control after hydration.
const HeaderSearch = dynamic(
  () => import('./header-search').then((module) => module.HeaderSearch),
  {
    ssr: false,
    loading: () => (
      <div className="h-9 w-[140px] xl:w-[200px]" aria-hidden="true" />
    ),
  }
);

interface HeaderProps {
  activeMenu: string;
  activeItem?: string;
  address: string;
  onMenuChange: (menuId: string) => void;
}

export function Header({
  activeMenu,
  activeItem,
  address,
  onMenuChange,
}: HeaderProps) {
  const { mutateAsync: signout, isPending: isSigningOut } = useSignout();

  const { data: me, isLoading: isMeLoading } = useMe();
  const { status: permissionStatus, roles } = usePermissions();

  const isLoading = permissionStatus === 'loading';

  // 로그아웃 처리
  const handleLogout = async () => {
    try {
      await signout(undefined, {
        onSuccess: (data: { redirectUrl?: string } | undefined) => {
          discardCsDraftsOnSignout();
          // IdP(auth-web) 세션까지 종료하려면 서버가 돌려준 end_session URL 로 이동해야 한다.
          // 여기서 /login 으로 바로 가면 auth-web 세션이 남아 자동 재로그인된다.
          window.location.href = data?.redirectUrl ?? '/login';
        },
        onError: (error) => {
          console.error('Logout failed:', error);
          toast.error('로그아웃에 실패했습니다.');
        },
      });
    } catch (error) {
      console.error('Logout failed:', error);
    }
  };

  // 사용자 이름 추출 (이메일에서 @ 앞부분 또는 username 사용)
  const getUserDisplayName = () => {
    if (!me) return '사용자';
    return me.username || me.email?.split('@')[0] || me.loginId || '사용자';
  };

  // 사용자 역할 표시
  const getUserRole = () =>
    roles.map((role) => role.displayName).join(', ') || '사용자';

  return (
    <header className="sticky top-0 z-30 border-b border-gray-200 bg-white shadow-sm lg:border-b-2 lg:border-[#a5a5a5] lg:shadow-none">
      <div className="flex items-center justify-between px-4 py-3 lg:h-14 lg:px-5 lg:py-0">
        {/* 햄버거 (모바일) */}
        <MobileNav
          activeMenu={activeMenu}
          activeItem={activeItem}
          address={address}
          onMenuChange={onMenuChange}
        />

        {/* 로고 */}
        <Link
          href="/"
          className="mx-3 flex shrink-0 items-center lg:mr-6 lg:ml-0"
        >
          <span className="text-lg font-bold tracking-tight text-blue-600">
            LCNINE
          </span>
        </Link>

        <TopMenu activeMenu={activeMenu} />

        <div className="ml-auto flex items-center gap-2 pl-2">
          <div className="hidden lg:block">
            <HeaderSearch />
          </div>
          <AssistantButton />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="rounded-full"
                disabled={isSigningOut}
              >
                {isSigningOut ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <Avatar className="w-8 h-8">
                    <AvatarFallback className="text-sm text-blue-600 bg-blue-100">
                      {getUserDisplayName().charAt(0).toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                )}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <div className="px-2 py-1.5 text-sm">
                <div className="font-medium">{getUserDisplayName()}</div>
                <div className="text-xs text-gray-500">{getUserRole()}</div>
              </div>
              <DropdownMenuSeparator />
              <DropdownMenuItem>
                <Link
                  href="/company/my-account"
                  className="flex items-center w-full gap-2"
                >
                  <User className="w-4 h-4 mr-2" />
                  프로필 설정
                </Link>
              </DropdownMenuItem>

              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-red-600" onClick={handleLogout}>
                <LogOut className="w-4 h-4 mr-2" />
                로그아웃
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </header>
  );
}
