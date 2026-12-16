import { useEffect, useRef, type KeyboardEvent } from 'react';
import { WarehouseChoices } from '../../station/warehouse/WarehouseChoices';
import { WarehousePicker } from './WarehousePicker';

const FOCUSABLE =
  'button:not([disabled]), a[href], input, select, [tabindex]:not([tabindex="-1"])';

export function WarehouseDialog({
  onClose,
  station = false,
}: {
  onClose: () => void;
  station?: boolean;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    close.current?.focus();

    return () => opener?.focus();
  }, []);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();

      return;
    }

    if (e.key !== 'Tab' || !dialog.current) return;

    const items = [...dialog.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = items[0];
    const last = items.at(-1);
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last?.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first?.focus();
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/45">
      <button
        type="button"
        tabIndex={-1}
        aria-label="창 닫기"
        onClick={onClose}
        className="absolute inset-0 cursor-default"
      />
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label="작업 창고 선택"
        onKeyDown={onKeyDown}
        className="relative flex max-h-[80vh] w-[460px] max-w-[calc(100vw-32px)] flex-col gap-2.5 overflow-y-auto rounded-2xl bg-white p-6 shadow-[0_20px_50px_rgba(0,0,0,0.3)]"
      >
        <div className="flex items-center">
          <span className="text-xl font-extrabold text-[#18181b]">
            작업 창고 선택
          </span>
          <button
            ref={close}
            type="button"
            onClick={onClose}
            className="ml-auto text-sm text-[#71717a]"
          >
            닫기
          </button>
        </div>
        <p className="mb-1 text-[13px] text-[#71717a]">
          고른 창고의 출고 · 입고 · 재고만 보여요
        </p>
        {station ? (
          <WarehouseChoices onPicked={onClose} />
        ) : (
          <WarehousePicker onPicked={onClose} />
        )}
      </div>
    </div>
  );
}
