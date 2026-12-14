import { Link, useRouterState } from '@tanstack/react-router';
import { cn } from '../../core/design/cn';

const ITEMS = [
  { to: '/', label: '홈', icon: 'M3 11l9-7 9 7v9h-6v-6H9v6H3z', owns: ['/'] },
  {
    to: '/inventory',
    label: '재고',
    icon: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
    owns: ['/inventory', '/movement', '/stocktaking'],
  },
  {
    to: '/putaway/location-labels',
    label: '로케이션',
    icon: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5M3 17l9 5 9-5',
    owns: ['/putaway/location-labels', '/locations'],
  },
  null,
  {
    to: '/inbound',
    label: '입고',
    icon: 'M12 3v12M7 10l5 5 5-5M4 15v5h16v-5',
    owns: ['/inbound', '/putaway'],
  },
  {
    to: '/outbound',
    label: '출고',
    icon: 'M14 4h6v16h-6M3 12h12M11 8l4 4-4 4',
    owns: ['/outbound'],
  },
  {
    to: '/returns/putaway',
    label: '반품',
    icon: 'M9 14l-5-5 5-5M4 9h11a5 5 0 0 1 0 10h-3',
    owns: ['/returns', '/customer-returns'],
  },
] as const;

function within(pathname: string, prefix: string) {
  return prefix === '/'
    ? pathname === '/'
    : pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** 핸디 하단 메뉴 — 가운데 스캔은 출고 작업으로 간다 */
export function BottomNav() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const best = Math.max(
    ...ITEMS.map((item) =>
      item
        ? Math.max(
            0,
            ...item.owns.filter((p) => within(pathname, p)).map((p) => p.length)
          )
        : 0
    )
  );

  return (
    <nav
      aria-label="하단 메뉴"
      className="fixed inset-x-0 bottom-0 z-30 flex h-[72px] items-center border-t border-[#e4e4e7] bg-white px-0.5"
    >
      {ITEMS.map((item) => {
        if (!item)
          return (
            <Link
              key="scan"
              to="/outbound"
              aria-label="스캔"
              className="mx-0.5 flex size-[52px] shrink-0 items-center justify-center rounded-full bg-[#2a7ef5] shadow-[0_3px_8px_rgba(42,126,245,.35)]"
            >
              <svg
                viewBox="0 0 24 24"
                width="24"
                height="24"
                fill="none"
                stroke="#fff"
                strokeWidth="2"
                aria-hidden
              >
                <path d="M4 7V5h3M17 5h3v2M4 17v2h3M17 19h3v-2M8 9v6M11 9v6M14 9v6M16.5 9v6" />
              </svg>
            </Link>
          );
        const active =
          best > 0 &&
          item.owns.some((p) => within(pathname, p) && p.length === best);

        return (
          <Link
            key={item.to}
            to={item.to}
            data-active={active || undefined}
            className={cn(
              'flex flex-1 flex-col items-center gap-[3px] py-1.5 text-[10px] text-[#3f3f46]',
              active && 'text-[#2563eb]'
            )}
          >
            <svg
              viewBox="0 0 24 24"
              width="22"
              height="22"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              aria-hidden
            >
              <path d={item.icon} />
            </svg>
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
