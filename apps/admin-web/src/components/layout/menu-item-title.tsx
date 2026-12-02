import { StepDoneText } from './order-step-remaining';
import { type MenuItem } from '@/lib/utils/menu';

export function MenuItemTitle({ item }: { item: MenuItem }) {
  return (
    <>
      {item.step !== undefined && (
        <span className="shrink-0 rounded-[4px] bg-[#e5e7eb] px-1.5 py-px text-[11px] font-bold tracking-[.04em] text-[#374151]">
          STEP {item.step}
        </span>
      )}
      {item.no && (
        <span className="min-w-[30px] shrink-0 tabular-nums">{item.no}.</span>
      )}
      <StepDoneText item={item} className="min-w-0 flex-1 truncate">
        {item.title}
      </StepDoneText>
      {item.must && (
        <span className="shrink-0 rounded-[4px] border border-[#d1d5db] px-1 text-[11px] leading-[15px] text-[#4b5563]">
          필수
        </span>
      )}
    </>
  );
}
