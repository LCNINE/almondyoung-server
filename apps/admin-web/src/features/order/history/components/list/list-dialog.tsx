'use client';

import type { ReactNode } from 'react';
import { CircleAlert, Info, TriangleAlert } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils/ui';

/** 주문내역 목록에서 여는 창의 공통 모양 */
export function ListDialog({
  title,
  onClose,
  locked = false,
  className,
  footer,
  children,
}: {
  title: string;
  onClose: () => void;
  /** 처리 중에는 닫지 않는다 */
  locked?: boolean;
  className?: string;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && !locked && onClose()}>
      <DialogContent
        aria-describedby={undefined}
        className={cn(
          'flex max-h-[92vh] w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden rounded-none border-[#888] p-[15px] text-[12px] text-[#333] sm:max-w-[850px] [&>[data-slot=dialog-close]]:top-[28px] [&>[data-slot=dialog-close]]:right-[28px] [&>[data-slot=dialog-close]]:text-white [&>[data-slot=dialog-close]]:hover:bg-transparent',
          className
        )}
      >
        <DialogHeader className="h-[42px] shrink-0 justify-center bg-[#00325c]">
          <DialogTitle className="text-center text-[14px] font-bold text-white">
            {title}
          </DialogTitle>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-auto pt-1.5">{children}</div>
        {footer && (
          <div className="flex shrink-0 flex-wrap justify-center gap-1 pt-4">
            {footer}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function Notice({
  tone,
  title,
  children,
}: {
  tone: 'danger' | 'info';
  title?: string;
  children: ReactNode;
}) {
  return (
    <div
      data-tone={tone}
      className={cn(
        'group mb-3 rounded-[2px] border p-[15px] leading-[17px]',
        tone === 'danger'
          ? 'border-[#ebccd1] bg-[#f2dede] text-[#a94442]'
          : 'border-[#bce8f1] bg-[#d9edf7] text-[#333]'
      )}
    >
      {title && (
        <p className="mb-4 flex items-center gap-1 font-bold">
          <CircleAlert className="size-3.5" />
          {title}
        </p>
      )}
      <ul className="space-y-px pl-2.5">{children}</ul>
    </div>
  );
}

export function NoticeLine({ children }: { children: ReactNode }) {
  return (
    <li className="flex gap-1">
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0 group-data-[tone=info]:hidden" />
      <Info className="mt-0.5 hidden size-3.5 shrink-0 group-data-[tone=info]:block" />
      <span>{children}</span>
    </li>
  );
}

export function SectionTitle({
  children,
  right,
}: {
  children: ReactNode;
  right?: ReactNode;
}) {
  return (
    <div className="mt-4 mb-1.5 flex min-h-[25px] items-center gap-1.5 pl-1 font-bold">
      <span className="size-2.5 rounded-full bg-[#066d9b]" />
      {children}
      {right && <span className="ml-auto font-normal">{right}</span>}
    </div>
  );
}

/** 버튼과 그 버튼이 하는 일 */
export function ActionLine({
  label,
  description,
  disabled,
  onClick,
}: {
  label: string;
  description: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <div className="flex items-center gap-2.5">
      <button
        type="button"
        className={LIST_ACTION}
        disabled={disabled}
        onClick={onClick}
      >
        {label}
      </button>
      <span className="text-[#666]">{description}</span>
    </div>
  );
}

export const LIST_BUTTON =
  'inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-[#bbb] bg-white px-2.5 text-[13px] hover:bg-[#f3f3f3] disabled:cursor-not-allowed disabled:text-[#aaa] disabled:hover:bg-white';
export const LIST_BUTTON_PRIMARY =
  'inline-flex h-8 items-center whitespace-nowrap rounded-[3px] border border-[#02467e] bg-[#025497] px-3 text-[13px] font-bold text-white hover:bg-[#02467e] disabled:cursor-not-allowed disabled:border-[#a9bfd2] disabled:bg-[#a9bfd2]';
export const LIST_MINI =
  'h-[23px] whitespace-nowrap rounded-[2px] border border-[#b5b5b5] bg-white px-1 text-[12px] font-bold hover:border-[#7aa7d6] hover:bg-[#e9f2fc] disabled:cursor-not-allowed disabled:border-[#ccc] disabled:bg-white disabled:text-[#aaa]';
export const LIST_LINK =
  'text-[#1d4f91] hover:underline disabled:cursor-not-allowed disabled:text-[#aaa] disabled:no-underline';
export const LIST_TABLE =
  'w-full border-collapse border-t-2 border-b-2 border-t-[#066d9b] border-b-[#b5b5b5] [&_td]:border [&_td]:border-[#dbdbdb] [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-[#dbdbdb] [&_th]:border-b-2 [&_th]:border-b-[#b5b5b5] [&_th]:bg-[#f8f8f8] [&_th]:px-2 [&_th]:py-[5px] [&_th]:text-center [&_td:first-child]:border-l-0 [&_td:last-child]:border-r-0 [&_th:first-child]:border-l-0 [&_th:last-child]:border-r-0';
export const LIST_INPUT =
  'h-6 rounded-[2px] border border-[#b6bec6] bg-white px-2.5 text-[12px] disabled:bg-[#eee]';
/** 왼쪽 칸이 항목 이름인 표 */
export const LIST_FORM_TABLE =
  'w-full border-collapse border-t-2 border-t-[#066d9b] [&_td]:border-b [&_td]:border-[#dbdbdb] [&_td]:px-5 [&_td]:py-1 [&_th]:w-[150px] [&_th]:border-r [&_th]:border-b [&_th]:border-[#dbdbdb] [&_th]:bg-[#f8f8f8] [&_th]:px-5 [&_th]:py-1.5 [&_th]:text-left';
export const LIST_SMALL_PRIMARY =
  'inline-flex h-[25px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[#02467e] bg-[#025497] px-2 text-[11px] font-bold text-white hover:bg-[#02467e] disabled:cursor-not-allowed disabled:border-[#a9bfd2] disabled:bg-[#a9bfd2]';
export const LIST_SMALL =
  'inline-flex h-[25px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[#ccc] bg-white px-2 text-[11px] hover:bg-[#f3f3f3] disabled:cursor-not-allowed disabled:text-[#aaa]';
export const LIST_SMALL_DANGER =
  'inline-flex h-[25px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[#c20000] bg-white px-2 text-[11px] text-[#c20000] hover:bg-[#fff3f3] disabled:cursor-not-allowed disabled:border-[#ccc] disabled:text-[#aaa]';
export const LIST_ACTION = `${LIST_SMALL} w-[110px] shrink-0 justify-center font-bold text-[#333]`;
