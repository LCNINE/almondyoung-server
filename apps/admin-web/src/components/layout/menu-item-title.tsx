import { type MenuItem } from '@/lib/utils/menu';
import { cn } from '@/lib/utils/ui';

const TONES = {
  sidebar: {
    step: 'bg-[hsl(217_33%_34%)] text-white',
    must: 'border-[hsl(217_25%_45%)] text-[hsl(215_20%_80%)]',
  },
  sheet: {
    step: 'bg-[#e5e7eb] text-[#374151]',
    must: 'border-[#d1d5db] text-[#4b5563]',
  },
};

export function MenuItemTitle({
  item,
  tone,
}: {
  item: MenuItem;
  tone: 'sidebar' | 'sheet';
}) {
  const classes = TONES[tone];

  return (
    <>
      {item.step !== undefined && (
        <span
          className={cn(
            'shrink-0 rounded-[4px] px-1.5 py-px text-[11px] font-bold tracking-[.04em]',
            classes.step
          )}
        >
          STEP {item.step}
        </span>
      )}
      {item.no && (
        <span className="min-w-[30px] shrink-0 tabular-nums">{item.no}.</span>
      )}
      <span className="min-w-0 flex-1 truncate">{item.title}</span>
      {item.must && (
        <span
          className={cn(
            'shrink-0 rounded-[4px] border px-1 text-[11px] leading-[15px]',
            classes.must
          )}
        >
          필수
        </span>
      )}
    </>
  );
}
