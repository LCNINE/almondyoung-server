import type { ReactNode } from 'react';
import { cn } from '../../core/design/cn';

export function WorkListHead({
  title,
  done,
  total,
  unit,
}: {
  title: ReactNode;
  done?: number;
  total?: number;
  unit?: ReactNode;
}) {
  return (
    <div className="flex shrink-0 items-baseline justify-between gap-3">
      <h3 className="text-base font-bold text-[#3f3f46]">{title}</h3>
      {done !== undefined ? (
        <div
          role="status"
          aria-label="진행"
          className="text-[52px] leading-none font-black tracking-[-2px] whitespace-nowrap tabular-nums text-[#18181b]"
        >
          {done}
          <span className="text-[26px] font-bold tracking-normal text-[#52525b]">
            {unit ?? ` / ${total ?? 0}`}
          </span>
        </div>
      ) : null}
    </div>
  );
}

export const WORK_LIST =
  'flex min-h-0 flex-1 list-none flex-col gap-3 overflow-auto';

export function workRowClass({ now, done }: { now: boolean; done: boolean }) {
  return cn(
    'flex shrink-0 items-center gap-[18px] rounded-[14px] border px-5 py-4',
    now
      ? 'border-2 border-[#18181b] bg-white'
      : done
        ? 'border-[#e4e4e7] bg-[#f4f5f7] opacity-60'
        : 'border-[#d4d4d8] bg-white'
  );
}

export function RowCount({ done, total }: { done: number; total: number }) {
  return (
    <div
      data-col="count"
      className="min-w-24 text-right whitespace-nowrap tabular-nums"
    >
      <span className="text-4xl font-black">{done}</span>
      <span className="text-[22px] font-bold text-[#52525b]">{` / ${total}`}</span>
    </div>
  );
}

export function SideCard({
  title,
  children,
  className,
}: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      aria-label={title}
      className={cn(
        'flex min-h-0 flex-col gap-3 overflow-auto rounded-2xl bg-white p-[22px]',
        className
      )}
    >
      <h3 className="shrink-0 text-base font-bold text-[#3f3f46]">{title}</h3>
      {children}
    </section>
  );
}
