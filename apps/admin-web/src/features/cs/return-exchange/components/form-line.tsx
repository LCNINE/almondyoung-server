import type { ReactNode } from 'react';

export function FormLine({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-[33px] border-b border-[#ddd]">
      <b className="w-[135px] shrink-0 border-r border-[#ccc] bg-[#f5f5f5] px-5 py-[7px]">
        {label}
      </b>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1 px-5 py-1">
        {children}
      </div>
    </div>
  );
}
