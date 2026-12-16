import type { Ref } from 'react';
import { Link, useRouterState } from '@tanstack/react-router';
import { cn } from '../core/design/cn';
import { BoxChecks } from '../core/operations/BoxCheckList';
import { COUNT_OF, MORE_OF, type BarPanelKey } from './BottomBar';
import type { WorkCounts } from './work/workCounts';
import { activeWorkTab, WORK_TABS } from './workTabs';

export function MobileTabBar({
  counts,
  barRef,
}: {
  counts: WorkCounts;
  barRef?: Ref<HTMLDivElement>;
}) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const active = activeWorkTab(pathname);

  return (
    <div ref={barRef} data-bottom-bar className="shrink-0 print:hidden">
      <nav
        aria-label="작업"
        className="grid grid-cols-5 gap-1 bg-[#18181b] px-1.5 pt-1.5 pb-2.5"
      >
        {WORK_TABS.map((tab) => {
          const key = COUNT_OF[tab.key];
          const value = key ? counts[key] : null;
          const moreKey = MORE_OF[tab.key];
          const more = moreKey ? counts[moreKey] === true : false;
          const on = active === tab.key;

          return (
            <Link
              key={tab.key}
              to={tab.to}
              aria-current={on ? 'page' : undefined}
              className={cn(
                'flex h-[52px] items-center justify-center gap-1 rounded-[10px] text-[15px]',
                on
                  ? 'bg-white font-black text-[#18181b]'
                  : 'font-bold text-[#e4e4e7]'
              )}
            >
              {tab.label}
              {typeof value === 'number' && (
                <span className="text-[13px] font-medium">
                  {value}
                  {more ? '+' : ''}
                </span>
              )}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

const TOP_BUTTON =
  'shrink-0 rounded-full px-3.5 py-2 text-sm font-bold whitespace-nowrap';

export function MobileTopRow({
  warehouseName,
  attention,
  open,
  onToggle,
}: {
  warehouseName: string | null;
  attention: number | null;
  open: BarPanelKey | null;
  onToggle(panel: BarPanelKey): void;
}) {
  const button = (panel: BarPanelKey, label: string) => (
    <button
      type="button"
      data-bar-toggle
      aria-expanded={open === panel}
      onClick={() => onToggle(panel)}
      className={cn(
        TOP_BUTTON,
        open === panel
          ? 'bg-[#18181b] text-white'
          : 'bg-[#e4e4e7] text-[#18181b]'
      )}
    >
      {label}
    </button>
  );

  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-[#e4e4e7] bg-white px-4 py-2.5 print:hidden">
      <span className="min-w-0 flex-1 truncate text-[15px] font-black">
        {warehouseName ?? '창고를 고르세요'}
      </span>
      {button(
        'attention',
        attention === null ? '먼저 볼 것' : `먼저 볼 것 ${attention}`
      )}
      <BoxChecks compact />
      {button('more', '더 보기')}
      {button('settings', '설정')}
    </div>
  );
}
