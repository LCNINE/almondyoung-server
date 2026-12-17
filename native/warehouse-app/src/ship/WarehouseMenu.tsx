import { useEffect, useRef, useState } from 'react';
import type { Warehouse } from '../domains/warehouse/types';

export function WarehouseMenu({
  current,
  currentName,
  warehouses,
  disabled,
  onPick,
}: {
  current: string;
  currentName: string;
  warehouses: Warehouse[];
  disabled: boolean;
  onPick(warehouse: Warehouse): void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || disabled) return;

    const close = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;

      event.stopPropagation();
      setOpen(false);
    };
    document.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey, true);

    return () => {
      document.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open, disabled]);

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-label="창고"
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        title={disabled ? '검수 중에는 창고를 바꿀 수 없어요' : undefined}
        onClick={() => setOpen((v) => !v)}
        className="ship-btn ship-btn-lg w-[150px] justify-between"
      >
        <span className="truncate">{currentName}</span>
        <svg
          aria-hidden="true"
          width="10"
          height="10"
          viewBox="0 0 24 24"
          fill="none"
          stroke="#86868b"
          strokeWidth="3"
        >
          <path d="m7 9 5-5 5 5M7 15l5 5 5-5" />
        </svg>
      </button>
      {open && !disabled ? (
        <ul
          role="listbox"
          aria-label="창고 목록"
          className="ship-card absolute top-[calc(100%+6px)] left-0 z-50 m-0 max-h-[280px] min-w-[220px] list-none overflow-auto p-1.5 shadow-[0_0_0_0.5px_rgb(0_0_0/0.1),0_10px_30px_rgb(0_0_0/0.15)]"
        >
          {warehouses.map((w) => (
            <li key={w.id}>
              <button
                type="button"
                role="option"
                aria-selected={w.id === current}
                onClick={() => {
                  setOpen(false);
                  if (w.id !== current) onPick(w);
                }}
                className="flex w-full items-center gap-2 rounded-[6px] border-0 bg-transparent px-2.5 py-2 text-left text-[14px] hover:bg-[#007aff] hover:text-white"
              >
                <span className="w-3.5 text-[13px]">
                  {w.id === current ? '✓' : ''}
                </span>
                <span className="truncate">{w.name}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
