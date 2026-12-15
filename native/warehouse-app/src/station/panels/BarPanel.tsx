import { useEffect, useRef, type ReactNode } from 'react';
import { modalOpen } from '../useStationKeys';

const FOCUSABLE = 'a[href], button:not([disabled]), input, select, textarea';

export function BarPanel({
  label,
  bottom,
  onClose,
  children,
}: {
  label: string;
  bottom: number;
  onClose(): void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const own = panel.current;
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    own
      ?.querySelector<HTMLElement>(`[data-bar-panel-body] :is(${FOCUSABLE})`)
      ?.focus();

    return () => {
      const active = document.activeElement;
      const focusLeft =
        !active || active === document.body || own?.contains(active);

      if (focusLeft && opener?.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || modalOpen()) return;

      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    const onPointer = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;

      if (panel.current?.contains(event.target)) return;

      if (
        event.target instanceof Element &&
        event.target.closest('[data-bar-toggle]')
      )
        return;

      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer);

    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointer);
    };
  }, [onClose]);

  return (
    <div
      ref={panel}
      role="dialog"
      aria-label={label}
      data-bar-panel
      style={{
        bottom: `${bottom}px`,
        maxHeight: `calc(100dvh - ${bottom + 36}px)`,
      }}
      className="fixed right-6 z-[70] flex w-[460px] max-w-[calc(100%-48px)] flex-col rounded-2xl bg-white px-[22px] py-5 shadow-[0_12px_40px_rgba(0,0,0,0.28)] print:hidden"
    >
      <div className="flex items-center justify-between pb-2.5">
        <h2 className="text-lg font-black text-[#18181b]">{label}</h2>
        <button
          type="button"
          aria-label={`${label} 닫기`}
          onClick={onClose}
          className="rounded-[10px] border border-[#d4d4d8] px-3.5 py-2.5 text-[15px] font-bold text-[#18181b]"
        >
          닫기
        </button>
      </div>
      <div data-bar-panel-body className="min-h-0 overflow-y-auto">
        {children}
      </div>
    </div>
  );
}
