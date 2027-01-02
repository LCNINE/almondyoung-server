import type { ReactNode } from 'react';
import { Link, type LinkProps } from '@tanstack/react-router';
import { cn } from '../../core/design/cn';

const BUTTON =
  'shrink-0 rounded-[10px] px-3.5 py-2.5 text-[15px] font-bold whitespace-nowrap';

export function PanelRow({
  title,
  sub,
  action,
}: {
  title: ReactNode;
  sub?: ReactNode;
  action: ReactNode;
}) {
  return (
    <li className="flex items-center gap-3 border-t border-[#eef0f2] py-3.5">
      <div className="min-w-0 flex-1">
        <div className="text-[17px] font-bold text-[#18181b]">{title}</div>
        {sub && <div className="text-sm text-[#3f3f46]">{sub}</div>}
      </div>
      {action}
    </li>
  );
}

export function PanelLink({
  to,
  params,
  primary = false,
  onGo,
  children,
}: {
  to: LinkProps['to'];
  params?: LinkProps['params'];
  primary?: boolean;
  onGo(): void;
  children: ReactNode;
}) {
  return (
    <Link
      to={to}
      params={params}
      onClick={onGo}
      className={cn(
        BUTTON,
        primary
          ? 'bg-[#1d4ed8] text-white'
          : 'border border-[#d4d4d8] bg-white text-[#18181b]'
      )}
    >
      {children}
    </Link>
  );
}

export function PanelButton({
  onClick,
  primary = false,
  disabled = false,
  children,
}: {
  onClick(): void;
  primary?: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        BUTTON,
        primary
          ? 'bg-[#1d4ed8] text-white'
          : 'border border-[#d4d4d8] bg-white text-[#18181b]',
        disabled && 'opacity-60'
      )}
    >
      {children}
    </button>
  );
}
