import { useCallback, useEffect, useRef, useState } from 'react';

const TOAST_MS = 2600;
const ACTION_TOAST_MS = 8000;

export interface InboundToast {
  kind: 'saved' | 'shipped' | 'cancelled' | 'ok' | 'warn';
  /** 무엇을 몇 개 — 「이쑤시개 면봉 100개입 12개」 */
  detail: string;
  action?: { label: string; run(): void };
}

export function useSaveToast() {
  const [toast, setToast] = useState<InboundToast | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const show = useCallback((next: InboundToast) => {
    clearTimeout(timer.current);
    setToast(next);
    timer.current = setTimeout(
      () => setToast(null),
      next.action ? ACTION_TOAST_MS : TOAST_MS
    );
  }, []);

  const hide = useCallback(() => {
    clearTimeout(timer.current);
    setToast(null);
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);

  return { toast, show, hide };
}

/** 품목 하나면 「이름 N개」, 여럿이면 「첫 이름 외 N건」 */
export function inboundToastDetail(
  items: readonly { name: string; quantity: number }[]
): string {
  const [first, ...rest] = items;
  if (!first) {
    return '';
  }

  return rest.length === 0
    ? `${first.name} ${first.quantity}개`
    : `${first.name} 외 ${rest.length}건`;
}

const LOOK = {
  saved: { title: '입고 완료', icon: 'bg-green-600' },
  shipped: { title: '출고 완료', icon: 'bg-green-600' },
  cancelled: { title: '입고 취소', icon: 'bg-zinc-600' },
  ok: { title: null, icon: 'bg-green-600' },
  warn: { title: null, icon: 'bg-red-600' },
} as const;

function ToastIcon({ kind }: { kind: InboundToast['kind'] }) {
  return (
    <span
      data-testid="toast-icon"
      className={`flex size-[26px] shrink-0 items-center justify-center rounded-full ${LOOK[kind].icon}`}
    >
      <svg
        viewBox="0 0 24 24"
        width="15"
        height="15"
        fill="none"
        stroke="#fff"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        {kind === 'warn' ? (
          <path d="M12 6v8M12 18.5v.5" />
        ) : kind === 'cancelled' ? (
          <path d="M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
        ) : (
          <path d="M5 12l5 5 9-10" />
        )}
      </svg>
    </span>
  );
}

export function SaveToast({ toast }: { toast: InboundToast | null }) {
  if (!toast) {
    return null;
  }

  const { title } = LOOK[toast.kind];
  const { action } = toast;

  return (
    <div
      role="status"
      className={`pointer-events-none fixed top-[82px] left-1/2 z-50 flex ${action ? 'w-max max-w-[900px]' : 'max-w-[560px]'} -translate-x-1/2 items-center gap-2.5 rounded-[14px] border border-[#e4e4e7] bg-white py-3 pr-[18px] pl-3 text-sm leading-[1.4] font-semibold text-[#18181b] shadow-[0_12px_32px_rgba(15,23,42,0.18)]`}
    >
      <ToastIcon kind={toast.kind} />
      {title ? <span className="font-bold">{title}</span> : null}
      {toast.detail ? <span>{toast.detail}</span> : null}
      {action ? (
        <button
          type="button"
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={action.run}
          className="pointer-events-auto ml-1.5 h-11 shrink-0 rounded-[9px] bg-gradient-to-b from-[#3a93ff] to-[#0a6cff] px-4 text-[15px] font-semibold whitespace-nowrap text-white"
        >
          {action.label}
        </button>
      ) : null}
    </div>
  );
}
