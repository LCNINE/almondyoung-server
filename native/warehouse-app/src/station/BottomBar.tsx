import type { ReactNode, Ref } from 'react';
import { Link, useRouterState } from '@tanstack/react-router';
import { cn } from '../core/design/cn';
import { AccountButton } from './account/AccountMenu';
import type { WorkCounts } from './work/workCounts';
import { activeWorkTab, WORK_TABS, type WorkTabKey } from './workTabs';

export type BarPanelKey = 'attention' | 'more' | 'settings';

export const COUNT_OF: Record<WorkTabKey, keyof WorkCounts | null> = {
  out: 'outbound',
  in: 'inbound',
  put: 'putaway',
  ret: 'returns',
  find: null,
};

export const MORE_OF: Partial<Record<WorkTabKey, keyof WorkCounts>> = {
  put: 'putawayMore',
  ret: 'returnsMore',
};

export const BAR_TAB =
  'flex h-11 items-center gap-1.5 rounded-[10px] border-0 px-4 text-base whitespace-nowrap text-[#1d1d1f]';

export function BottomBar({
  counts,
  open,
  onToggle,
  warehouseName,
  workerName,
  notice,
  barRef,
}: {
  counts: WorkCounts;
  open: BarPanelKey | null;
  onToggle(panel: BarPanelKey): void;
  warehouseName: string | null;
  workerName: string | null;
  notice?: ReactNode;
  barRef?: Ref<HTMLDivElement>;
}) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const active = activeWorkTab(pathname);
  const attention = counts.attention?.length ?? null;
  const side = (panel: BarPanelKey) =>
    cn(
      BAR_TAB,
      'font-medium',
      open === panel ? 'bg-black/[0.08]' : 'bg-transparent hover:bg-black/5'
    );

  return (
    <div
      ref={barRef}
      data-bottom-bar
      className="flex shrink-0 flex-wrap items-center gap-2 border-t border-black/[0.14] bg-white px-3.5 py-2.5 print:hidden"
    >
      <nav aria-label="작업" className="flex flex-wrap gap-0.5">
        {WORK_TABS.map((tab) => {
          const key = COUNT_OF[tab.key];
          const value = key ? counts[key] : null;
          const on = active === tab.key;
          const moreKey = MORE_OF[tab.key];
          const more = moreKey ? counts[moreKey] === true : false;

          return (
            <Link
              key={tab.key}
              to={tab.to}
              activeOptions={{ exact: true }}
              activeProps={{ 'aria-current': on ? 'page' : undefined }}
              inactiveProps={{ 'aria-current': on ? 'page' : undefined }}
              className={cn(
                BAR_TAB,
                on
                  ? 'bg-black/[0.08] font-semibold'
                  : 'font-medium hover:bg-black/5'
              )}
            >
              {tab.label}
              {typeof value === 'number' && (
                <>
                  {' '}
                  <span className="font-medium text-[#6e6e73] tabular-nums">
                    {value}
                    {more ? '+' : ''}
                  </span>
                </>
              )}
            </Link>
          );
        })}
      </nav>
      <div className="ml-auto flex flex-wrap items-center gap-0.5">
        {notice}
        <button
          type="button"
          data-bar-toggle
          aria-expanded={open === 'attention'}
          onClick={() => onToggle('attention')}
          className={side('attention')}
        >
          {attention ? (
            <>
              <span
                aria-hidden
                className="inline-block size-2 rounded-full bg-[#ff3b30]"
              />
              먼저 볼 것 <b className="font-semibold">{attention}</b>
            </>
          ) : (
            '먼저 볼 것'
          )}
        </button>
        <button
          type="button"
          data-bar-toggle
          aria-expanded={open === 'more'}
          onClick={() => onToggle('more')}
          className={side('more')}
        >
          더 보기
        </button>
        <span aria-hidden className="mx-2 h-5 w-px bg-[#d2d2d7]" />
        <AccountButton
          warehouseName={warehouseName}
          workerName={workerName}
          open={open === 'settings'}
          onToggle={() => onToggle('settings')}
        />
      </div>
    </div>
  );
}
