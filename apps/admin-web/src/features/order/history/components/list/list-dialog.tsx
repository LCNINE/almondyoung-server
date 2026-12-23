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
import { LIST_ACTION } from '@/components/common/list-styles';

/** 주문내역 목록에서 여는 창의 공통 모양 */
export function ListDialog({
  title,
  onClose,
  locked = false,
  className,
  bodyClassName,
  footer,
  children,
}: {
  title: string;
  onClose: () => void;
  /** 처리 중에는 닫지 않는다 */
  locked?: boolean;
  className?: string;
  bodyClassName?: string;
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
        <div
          className={cn('min-h-0 flex-1 overflow-auto pt-1.5', bodyClassName)}
        >
          {children}
        </div>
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
