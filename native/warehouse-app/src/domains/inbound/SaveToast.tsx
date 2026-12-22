import { useCallback, useEffect, useRef, useState } from 'react';

const TOAST_MS = 2600;

export interface InboundToast {
  kind: 'saved' | 'shipped' | 'cancelled' | 'ok' | 'warn';
  /** 무엇을 몇 개 — 「이쑤시개 면봉 100개입 12개」 */
  detail: string;
}

export function useSaveToast() {
  const [toast, setToast] = useState<InboundToast | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const show = useCallback((next: InboundToast) => {
    clearTimeout(timer.current);
    setToast(next);
    timer.current = setTimeout(() => setToast(null), TOAST_MS);
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);

  return { toast, show };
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

  return (
    <div
      role="status"
      className="pointer-events-none fixed top-[82px] left-1/2 z-50 flex max-w-[560px] -translate-x-1/2 items-center gap-2.5 rounded-[14px] border border-[#e4e4e7] bg-white py-3 pr-[18px] pl-3 text-sm leading-[1.4] font-semibold text-[#18181b] shadow-[0_12px_32px_rgba(15,23,42,0.18)]"
    >
      <ToastIcon kind={toast.kind} />
      {title ? <span className="font-bold">{title}</span> : null}
      {toast.detail ? <span>{toast.detail}</span> : null}
    </div>
  );
}
