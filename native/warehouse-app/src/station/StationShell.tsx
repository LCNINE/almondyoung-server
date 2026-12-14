import { useCallback, useEffect, useMemo } from 'react';
import {
  Link,
  Outlet,
  useNavigate,
  useRouterState,
} from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Wrench } from 'lucide-react';
import { cn } from '../core/design/cn';
import { ShellChromeContext } from '../core/design/shellChrome';
import { useDeveloperMode } from '../core/diagnostics/DeveloperModeProvider';
import { useCommandScans } from '../core/hardware/scan/useScanner';
import {
  ActionRegistryProvider,
  useRegistryApi,
  useStationActions,
} from './ActionRegistry';
import { NewBatchNotice } from './batches/NewBatchNotice';
import { TAB_ACTION_PREFIX, type StationAction } from './actions';
import { parseCommand } from './commandCode';
import {
  FeedbackProvider,
  useFeedback,
  useFlash,
} from './feedback/FeedbackProvider';
import type { ToneSink } from './feedback/soundPlayer';
import { FunctionKeyBar } from './FunctionKeyBar';
import { BatchProgressProvider } from './status/batchProgress';
import { StatusBar } from './status/StatusBar';
import {
  STATION_MENU,
  activeMenuOf,
  activeSectionOf,
  type MenuKey,
} from './menu';
import { STATION_TABS, activeTabOf } from './tabs';
import { modalOpen, useStationKeyCapture } from './useStationKeys';

const STATION_CHROME = { hidesHomeBack: true };

const MENU_ICONS: Record<MenuKey, string> = {
  home: 'M3 11l9-7 9 7v9h-6v-6H9v6H3z',
  out: 'M14 4h6v16h-6M3 12h12M11 8l4 4-4 4',
  in: 'M12 3v12M7 10l5 5 5-5M4 15v5h16v-5',
  ret: 'M9 14l-5-5 5-5M4 9h11a5 5 0 0 1 0 10h-3',
  stock: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
  loc: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5M3 17l9 5 9-5',
};

/**
 * 스테이션 셸(스펙 §5) — 탭 바 70px · (하위 탭) · 작업 영역 · 기능키 바 56px · 상태바 28px.
 * 라우트 레이아웃이다: 작업 화면은 <Outlet/> 으로 그 안에 그려진다.
 */
export function StationShell({ sink }: { sink?: ToneSink | null }) {
  return (
    <ActionRegistryProvider>
      <FeedbackProvider sink={sink}>
        <BatchProgressProvider>
          <ShellChromeContext.Provider value={STATION_CHROME}>
            <ShellFrame />
          </ShellChromeContext.Provider>
        </BatchProgressProvider>
      </FeedbackProvider>
    </ActionRegistryProvider>
  );
}

function ShellFrame() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const tab = activeTabOf(pathname);
  const menu = activeMenuOf(pathname);
  const section = menu ? activeSectionOf(menu, pathname) : null;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const developer = useDeveloperMode();
  const { signal, clearFlash } = useFeedback();
  const flash = useFlash();
  const registry = useRegistryApi();

  // 탭 전환(F1~F7)은 셸 자신의 액션이다(스펙 §5.2). 기능키 바는 id 접두어로 알아보고 뺀다
  const tabActions = useMemo<StationAction[]>(
    () =>
      STATION_TABS.map((t) => ({
        id: `${TAB_ACTION_PREFIX}${t.key}`,
        key: t.key,
        label: t.label,
        enabled: true,
        run: () => void navigate({ to: t.to }),
      })),
    [navigate]
  );
  useStationActions(tabActions);

  // 오류·완료 테두리는 탭을 옮기면 사라진다 — 스캔이 없는 화면에서 영영 남지 않게
  useEffect(() => clearFlash(), [pathname, clearFlash]);

  const reject = useCallback(() => signal('error'), [signal]);
  useStationKeyCapture(reject);

  useCommandScans(
    useCallback(
      (code: string) => {
        const command = parseCommand(code);
        if (command.kind === 'key') {
          // 키 명령은 그 키를 누른 것과 같다 — 열린 확인창 뒤의 화면 액션은 돌리지 않는다
          if (modalOpen()) {
            signal('error');
            return;
          }
          const dispatch = registry?.resolveKey(command.key);
          if (dispatch?.kind === 'run') {
            signal('command');
            dispatch.action.run();
            return;
          }
        } else if (command.kind === 'digit') {
          const handler = registry?.digitHandler();
          if (handler) {
            signal('command');
            handler(command.digit);
            return;
          }
        }
        // 모르는 명령·지금 꺼진 명령(스펙 §5.3)
        signal('error');
      },
      [registry, signal]
    )
  );

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#f5f6f8] text-[#18181b] print:h-auto print:overflow-visible print:bg-white">
      <header className="flex h-16 shrink-0 items-stretch bg-white px-6 shadow-[0_1px_3px_rgba(0,0,0,0.06)] print:hidden">
        <div className="mr-7 self-center text-[19px] font-bold text-[#18181b]">
          {import.meta.env.VITE_APP_STAGE === 'demo'
            ? 'LCNINE WMS · DEMO'
            : 'LCNINE WMS'}
        </div>
        <nav aria-label="메뉴" className="flex">
          {STATION_MENU.map((m) => {
            const active = menu?.key === m.key;

            return (
              <Link
                key={m.key}
                to={m.to}
                data-active={String(active)}
                className={cn(
                  'flex items-center gap-[7px] px-3.5 text-sm font-semibold whitespace-nowrap',
                  active
                    ? 'text-[#2563eb] shadow-[inset_0_-3px_0_#2563eb]'
                    : 'text-[#3f3f46]'
                )}
              >
                <svg
                  viewBox="0 0 24 24"
                  width="20"
                  height="20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  aria-hidden
                >
                  <path d={MENU_ICONS[m.key]} />
                </svg>
                {m.label}
              </Link>
            );
          })}
        </nav>
        <div className="ml-auto flex items-center">
          <NewBatchNotice />
          {developer.enabled && (
            <Link
              to="/diagnostics"
              aria-label="개발자 진단"
              className="ml-3 text-[#71717a] hover:text-[#27272a]"
            >
              <Wrench className="h-4 w-4" aria-hidden />
            </Link>
          )}
          <Link
            to="/outbound"
            className="ml-3 flex h-[46px] items-center gap-2 rounded-full bg-[#2a7ef5] pr-5 pl-3.5 text-[15px] font-bold text-white shadow-[0_3px_8px_rgba(42,126,245,0.35)]"
          >
            <svg
              viewBox="0 0 24 24"
              width="22"
              height="22"
              fill="none"
              stroke="#fff"
              strokeWidth="2"
              aria-hidden
            >
              <path d="M4 7V5h3M17 5h3v2M4 17v2h3M17 19h3v-2M8 9v6M11 9v6M14 9v6M16.5 9v6" />
            </svg>
            스캔
          </Link>
          <button
            type="button"
            aria-label="새로고침"
            onClick={() => void queryClient.invalidateQueries()}
            className="ml-3 flex h-10 w-10 items-center justify-center rounded-lg"
          >
            <svg
              viewBox="0 0 24 24"
              width="22"
              height="22"
              fill="none"
              stroke="#18181b"
              strokeWidth="2"
              aria-hidden
            >
              <path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5" />
            </svg>
          </button>
          <Link
            to="/settings"
            aria-label="내 정보"
            data-active={String(pathname === '/settings')}
            className={cn(
              'ml-1 flex h-10 w-10 items-center justify-center rounded-lg',
              pathname === '/settings' && 'bg-[#eff6ff]'
            )}
          >
            <svg
              viewBox="0 0 24 24"
              width="22"
              height="22"
              fill="none"
              stroke={pathname === '/settings' ? '#2563eb' : '#18181b'}
              strokeWidth="2"
              aria-hidden
            >
              <circle cx="12" cy="8" r="4" />
              <path d="M4 21c1-4 4-6 8-6s7 2 8 6" />
            </svg>
          </Link>
        </div>
      </header>
      {menu?.key !== 'home' && (
        <div className="flex h-12 shrink-0 items-center gap-1.5 border-b border-[#eceef1] bg-white px-5 print:hidden">
          <Link
            to="/"
            aria-label="홈으로"
            className="flex h-9 w-9 items-center justify-center"
          >
            <svg
              viewBox="0 0 24 24"
              width="20"
              height="20"
              fill="none"
              stroke="#18181b"
              strokeWidth="2"
              aria-hidden
            >
              <path d="M15 5l-7 7 7 7" />
            </svg>
          </Link>
          <span className="text-[17px] font-bold text-[#18181b]">
            {menu?.label ?? (pathname === '/settings' ? '내 정보' : '')}
          </span>
          {menu !== null && menu.sections.length > 0 && (
            <nav
              aria-label="하위 탭"
              className="ml-auto flex items-center gap-[5px]"
            >
              {menu.sections.map((s) => {
                const active = section?.to === s.to;

                return (
                  <Link
                    key={s.to}
                    to={s.to}
                    data-active={String(active)}
                    className={cn(
                      'h-[34px] rounded-lg px-3 text-[13px] leading-[34px] whitespace-nowrap',
                      active
                        ? 'bg-[#18181b] font-semibold text-white'
                        : 'border border-[#d4d7dd] bg-white text-[#3f3f46]'
                    )}
                  >
                    {s.label}
                  </Link>
                );
              })}
            </nav>
          )}
        </div>
      )}
      <main className="min-h-0 flex-1 overflow-y-auto px-7 pt-5 pb-7 print:overflow-visible print:p-0">
        <Outlet />
      </main>
      <FunctionKeyBar />
      <StatusBar tab={tab?.key ?? null} />
      {flash !== null && (
        <div
          aria-hidden
          data-flash={flash}
          className={cn(
            'pointer-events-none fixed inset-0 z-[90] border-[6px] print:hidden',
            flash === 'error'
              ? 'border-[#C62828]'
              : flash === 'attention'
                ? 'border-[#E0A100]'
                : 'border-[#1E7A46]'
          )}
        />
      )}
    </div>
  );
}
