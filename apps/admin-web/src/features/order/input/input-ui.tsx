import { CircleHelp } from 'lucide-react';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { cn } from '@/lib/utils/ui';

const BUTTON_BASE =
  'inline-flex min-h-[26px] items-center justify-center gap-1 rounded-[3px] border px-2 text-[12px] whitespace-nowrap disabled:cursor-not-allowed';
export const INPUT_BUTTON = `${BUTTON_BASE} border-[#bbb] bg-white text-[#333] hover:bg-[#eee] disabled:bg-[#f4f4f4] disabled:text-[#707070]`;
export const INPUT_BUTTON_PRIMARY = `${BUTTON_BASE} border-[#00549b] bg-[#00549b] font-bold text-white hover:bg-[#003f75] disabled:border-[#bbb] disabled:bg-[#f4f4f4] disabled:text-[#707070]`;
export const INPUT_BUTTON_OUTLINE = `${BUTTON_BASE} border-[#00549b] bg-white text-[#00427a] hover:bg-[#eee] disabled:border-[#bbb] disabled:bg-[#f4f4f4] disabled:text-[#707070]`;
export const INPUT_BUTTON_LARGE = 'min-h-[34px] px-[22px] text-[14px]';
export const INPUT_FIELD =
  'h-[26px] rounded-[3px] border border-[#bbb] bg-white px-1.5 text-[12px] text-[#333] disabled:bg-[#eee]';
export const INPUT_TABLE =
  'w-full table-fixed border-separate border-spacing-0 [&_td]:border-r [&_td]:border-b [&_td]:border-[#cecece] [&_td]:p-1.5 [&_td]:text-center [&_td]:align-middle [&_td:first-child]:border-l [&_th]:border-t-2 [&_th]:border-r [&_th]:border-b-2 [&_th]:border-t-[#066d9b] [&_th]:border-r-[#cecece] [&_th]:border-b-[#b2b2b2] [&_th]:bg-[#f8f8f8] [&_th]:p-1.5 [&_th]:font-bold [&_th:first-child]:border-l [&_th:first-child]:border-l-[#cecece] [&_tbody_tr:hover]:bg-[#ecf5ff]';

const TABS = [
  { key: 'input', label: '주문 입력', href: '/order/input' },
  { key: 'rounds', label: '차수별 입력리스트', href: '/order/input/rounds' },
];

export function InputFrame({
  title,
  tab,
  children,
}: {
  title: string;
  tab?: 'input' | 'rounds';
  children: ReactNode;
}) {
  return (
    <div className="bg-white p-3.5 text-[13px] tracking-[-0.02em] text-[#333]">
      <h1 className="sr-only">{title}</h1>
      {tab && (
        <nav
          aria-label="주문 입력"
          className="mb-2 flex border-b border-[#ccc]"
        >
          {TABS.map(({ key, label, href }) =>
            key === tab ? (
              <span
                key={key}
                aria-current="page"
                className="-mb-px border border-[#066d9b] border-b-white px-7 leading-[42px] text-[#00549b]"
              >
                {label}
              </span>
            ) : (
              <Link key={key} href={href} className="px-7 leading-[43px]">
                {label}
              </Link>
            )
          )}
        </nav>
      )}
      {children}
    </div>
  );
}

export function InputRows({ children }: { children: ReactNode }) {
  return <div className="border-t-2 border-t-[#066d9b]">{children}</div>;
}

export function InputRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex border-b border-[#d9d9d9]">
      <span className="flex w-[150px] shrink-0 items-center border-r border-[#d9d9d9] bg-[#f5f5f5] px-3 font-bold">
        {label}
      </span>
      <div className="flex min-h-[34px] flex-wrap items-center gap-[5px] px-3 py-1">
        {children}
      </div>
    </div>
  );
}

export function SearchButton({ onClick }: { onClick?: () => void }) {
  return (
    <div className="flex justify-center py-4">
      <button
        type={onClick ? 'button' : 'submit'}
        className={cn(
          INPUT_BUTTON_PRIMARY,
          'min-h-[34px] px-[26px] text-[15px]'
        )}
        onClick={onClick}
      >
        검색
      </button>
    </div>
  );
}

export function CountBar({ count, max }: { count: number; max: number }) {
  return (
    <span aria-hidden="true" className="max-w-[100px] min-w-0 flex-1">
      <span
        className="block h-2.5 bg-[#3d7fd6]"
        style={{ width: `${max > 0 ? (count / max) * 100 : 0}%` }}
      />
    </span>
  );
}

/** 물음표에 올리거나 초점을 두면 보이는 설명 */
export function HelpTip({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={`${label} 설명`}
          className="text-[#3fa65a]"
        >
          <CircleHelp aria-hidden className="size-4" />
        </button>
      </TooltipTrigger>
      <TooltipContent
        side="top"
        className="bg-[#12284b] px-4 py-3 text-center text-[12px] leading-5 text-white [&_svg]:bg-[#12284b] [&_svg]:fill-[#12284b]"
      >
        {children}
      </TooltipContent>
    </Tooltip>
  );
}

export function LoadFailed({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <p role="alert" className="py-2 text-[#b3261e]">
      {message}{' '}
      <button type="button" className="underline" onClick={onRetry}>
        다시 시도
      </button>
    </p>
  );
}
