import { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '../../core/design/cn';

const TOAST_MS = 2600;
const ACTION_TOAST_MS = 8000;
const LEAVE_MS = 200;

const toastMs = (toast: InboundToast) =>
  toast.action ? ACTION_TOAST_MS : TOAST_MS;

export interface InboundToast {
  kind: 'saved' | 'shipped' | 'cancelled' | 'ok' | 'warn';
  /** 무엇을 몇 개 — 「이쑤시개 면봉 100개입 12개」 */
  detail: string;
  /** 아래에 한 줄씩 덧붙이는 글 */
  lines?: string[];
  /** `quiet` 면 눈에 덜 띄는 회색 단추 */
  action?: { label: string; quiet?: boolean; run(): void };
}

export function useSaveToast() {
  const [toast, setToast] = useState<InboundToast | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const show = useCallback((next: InboundToast) => {
    clearTimeout(timer.current);
    setToast({ ...next });
    timer.current = setTimeout(() => setToast(null), toastMs(next));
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

function ToastCard({ toast }: { toast: InboundToast }) {
  const { title } = LOOK[toast.kind];
  const { action } = toast;

  return (
    <div
      style={{ animationDelay: `0ms, ${toastMs(toast) - LEAVE_MS}ms` }}
      className={cn(
        'toast-motion flex w-max items-center gap-2.5 rounded-[14px] border border-[#e4e4e7] bg-white py-3 pr-[18px] pl-3 text-sm leading-[1.4] font-semibold text-[#18181b] shadow-[0_12px_32px_rgba(15,23,42,0.18)]',
        action
          ? 'max-w-[min(900px,calc(100vw-32px))]'
          : 'max-w-[min(560px,calc(100vw-32px))]'
      )}
    >
      <ToastIcon kind={toast.kind} />
      {title ? <span className="font-bold">{title}</span> : null}
      {toast.detail ? (
        <span>
          {toast.detail}
          {toast.lines?.map((line) => (
            <span key={line} className="block font-normal text-[#52525b]">
              {line}
            </span>
          ))}
        </span>
      ) : null}
      {action ? (
        <button
          type="button"
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={action.run}
          className={cn(
            'pointer-events-auto ml-1.5 h-11 shrink-0 rounded-[9px] px-4 text-[15px] font-semibold whitespace-nowrap',
            action.quiet
              ? 'bg-[#f2f2f4] hover:bg-[#e8e8ec]'
              : 'bg-gradient-to-b from-[#3a93ff] to-[#0a6cff] text-white'
          )}
        >
          {action.label}
        </button>
      ) : null}
    </div>
  );
}

export function SaveToast({ toast }: { toast: InboundToast | null }) {
  const [shown, setShown] = useState({ toast, turn: 0 });

  // 알림이 바뀔 때마다 카드를 새로 그려야 등장·퇴장 움직임이 처음부터 돈다.
  if (shown.toast !== toast) {
    setShown({ toast, turn: shown.turn + 1 });
  }

  // 화면 읽기 프로그램은 미리 있던 자리의 변화만 읽어서, 알림이 없어도 자리는 남긴다.
  return (
    <div
      role="status"
      className="pointer-events-none fixed bottom-[var(--toast-bottom,24px)] left-1/2 z-50 w-max -translate-x-1/2"
    >
      {toast ? <ToastCard key={shown.turn} toast={toast} /> : null}
    </div>
  );
}
