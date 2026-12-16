import type { ReactNode, Ref } from 'react';
import { Link, useRouterState } from '@tanstack/react-router';
import { cn } from '../core/design/cn';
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

const SIDE_BUTTON =
  'flex h-11 items-center rounded-[10px] border px-4 text-[15px] font-bold whitespace-nowrap';

function Dot() {
  return (
    <span
      aria-hidden
      className="mr-2 inline-block size-2 rounded-full bg-[#f87171]"
    />
  );
}

export function BottomBar({
  counts,
  open,
  onToggle,
  warehouseName,
  workerName,
  trouble,
  notice,
  barRef,
}: {
  counts: WorkCounts;
  open: BarPanelKey | null;
  onToggle(panel: BarPanelKey): void;
  warehouseName: string | null;
  workerName: string | null;
  trouble: boolean;
  notice?: ReactNode;
  barRef?: Ref<HTMLDivElement>;
}) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const active = activeWorkTab(pathname);
  const attention = counts.attention?.length ?? null;
  const settingsText = [
    '설정',
    warehouseName ?? '창고를 고르세요',
    ...(workerName ? [workerName] : []),
  ].join(' · ');
  const settingsLabel = trouble
    ? `${settingsText} · 확인할 것 있음`
    : settingsText;
  const side = (panel: BarPanelKey) =>
    cn(
      SIDE_BUTTON,
      open === panel
        ? 'border-white bg-white text-[#18181b]'
        : 'border-[#52525b] bg-transparent text-white'
    );

  return (
    <div
      ref={barRef}
      data-bottom-bar
      className="flex shrink-0 flex-wrap items-center gap-2 bg-[#18181b] px-6 py-2.5 print:hidden"
    >
      <nav aria-label="작업" className="flex flex-wrap gap-1.5">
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
                'flex h-11 items-center gap-1.5 rounded-[10px] px-[18px] text-base',
                on
                  ? 'bg-white font-black text-[#18181b]'
                  : 'font-bold text-[#e4e4e7]'
              )}
            >
              {tab.label}
              {typeof value === 'number' && (
                <>
                  {' '}
                  <span className="font-medium">
                    {value}
                    {more ? '+' : ''}
                  </span>
                </>
              )}
            </Link>
          );
        })}
      </nav>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        {notice}
        <button
          type="button"
          data-bar-toggle
          aria-expanded={open === 'attention'}
          onClick={() => onToggle('attention')}
          className={side('attention')}
        >
          {attention !== null && attention > 0 && <Dot />}
          {attention === null ? '먼저 볼 것' : `먼저 볼 것 ${attention}`}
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
        <button
          type="button"
          data-bar-toggle
          aria-expanded={open === 'settings'}
          aria-label={settingsLabel}
          title={settingsText}
          onClick={() => onToggle('settings')}
          className={cn(side('settings'), 'max-w-[280px]')}
        >
          {trouble && <Dot />}
          <span className="truncate">{settingsText}</span>
        </button>
      </div>
    </div>
  );
}
