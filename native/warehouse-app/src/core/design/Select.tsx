import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { cn } from './cn';

export type SelectOption<T extends string> = {
  value: T;
  name: string;
  disabled?: boolean;
  title?: string;
};

const LIST_ATTR = 'data-select-list';

export function selectOpen(): boolean {
  return document.querySelector(`[${LIST_ATTR}]`) !== null;
}

function normalize<T extends string>(
  options: ReadonlyArray<SelectOption<T>> | readonly T[]
): Array<SelectOption<T>> {
  return options.map((o) =>
    typeof o === 'string' ? { value: o, name: o } : o
  );
}

function nextEnabled<T extends string>(
  items: Array<SelectOption<T>>,
  from: number,
  step: 1 | -1
): number {
  for (let i = from + step; i >= 0 && i < items.length; i += step) {
    if (!items[i].disabled) return i;
  }

  return from;
}

export function Select<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  title,
  align = 'left',
  size = 'sm',
  placeholder = '',
  className,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<SelectOption<T>> | readonly T[];
  onChange(value: T): void;
  disabled?: boolean;
  title?: string;
  align?: 'left' | 'right';
  size?: 'sm' | 'lg';
  placeholder?: string;
  className?: string;
}) {
  const items = normalize(options);
  const current = items.find((o) => o.value === value);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [place, setPlace] = useState<CSSProperties>({});
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const shown = open && !disabled;

  if (open && disabled) setOpen(false);

  const openList = () => {
    setActive(items.findIndex((o) => o.value === value));
    setOpen(true);
  };

  const pick = (item: SelectOption<T>) => {
    if (item.disabled) return;

    setOpen(false);
    if (item.value !== value) onChange(item.value);
  };

  useLayoutEffect(() => {
    if (!shown) return;

    const measure = () => {
      const el = button.current;
      if (!el) return;

      const rect = el.getBoundingClientRect();
      setPlace({
        top: rect.bottom + 6,
        minWidth: Math.max(rect.width, 160),
        fontFamily: getComputedStyle(el).fontFamily,
        ...(align === 'right'
          ? { right: window.innerWidth - rect.right }
          : { left: rect.left }),
      });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);

    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [shown, align]);

  useEffect(() => {
    if (!shown) return;

    const row = list.current?.querySelectorAll('[role="option"]')[active];
    row?.scrollIntoView?.({ block: 'nearest' });
  }, [shown, active]);

  useEffect(() => {
    if (!shown) return;

    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      if (button.current?.contains(target) || list.current?.contains(target))
        return;

      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;

      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    };
    document.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey, true);

    return () => {
      document.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [shown]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
      if (shown && event.key === 'Enter') {
        event.preventDefault();
        if (items[active]) pick(items[active]);
      }

      return;
    }

    event.preventDefault();
    if (!shown) {
      openList();

      return;
    }

    setActive((i) => nextEnabled(items, i, event.key === 'ArrowDown' ? 1 : -1));
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={shown}
        disabled={disabled}
        title={title}
        onClick={() => (shown ? setOpen(false) : openList())}
        onKeyDown={onKeyDown}
        className={cn(
          'inline-flex items-center justify-between gap-2 border-0 bg-white font-medium whitespace-nowrap text-[#1d1d1f]',
          'shadow-[0_0_0_0.5px_rgb(0_0_0/0.16),0_1px_1px_rgb(0_0_0/0.06)] hover:bg-[#f5f5f7] active:bg-[#f2f2f4]',
          'disabled:bg-white disabled:text-[#b0b0b5] disabled:shadow-[0_0_0_0.5px_rgb(0_0_0/0.08)]',
          size === 'lg'
            ? 'h-11 rounded-[9px] px-[18px] text-[15px]'
            : 'h-8 rounded-[7px] px-2.5 text-[14px]',
          shown && 'shadow-[0_0_0_1.5px_#007aff]',
          className
        )}
      >
        <span className="truncate">{current?.name ?? placeholder}</span>
        <svg
          aria-hidden="true"
          width="10"
          height="10"
          viewBox="0 0 24 24"
          fill="none"
          stroke="#86868b"
          strokeWidth="3"
          className="shrink-0"
        >
          <path d="m7 9 5-5 5 5M7 15l5 5 5-5" />
        </svg>
      </button>
      {shown
        ? createPortal(
            <ul
              ref={list}
              role="listbox"
              aria-label={`${label} 목록`}
              {...{ [LIST_ATTR]: '' }}
              style={place}
              className="fixed z-[1000] m-0 max-h-[280px] list-none overflow-auto rounded-[10px] bg-white p-1.5 text-[#1d1d1f] shadow-[0_0_0_0.5px_rgb(0_0_0/0.1),0_10px_30px_rgb(0_0_0/0.15)]"
            >
              {items.map((item, i) => (
                <li key={item.value}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={item.value === value}
                    disabled={item.disabled}
                    title={item.title}
                    tabIndex={-1}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => pick(item)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-[6px] border-0 bg-transparent px-2.5 py-2 text-left text-[14px]',
                      'hover:bg-[#007aff] hover:text-white disabled:text-[#b0b0b5] disabled:hover:bg-transparent',
                      i === active &&
                        !item.disabled &&
                        'bg-[#007aff] text-white'
                    )}
                  >
                    <span className="w-3.5 text-[13px]">
                      {item.value === value ? '✓' : ''}
                    </span>
                    <span className="truncate">{item.name}</span>
                  </button>
                </li>
              ))}
            </ul>,
            document.body
          )
        : null}
    </>
  );
}
