import type { ReactNode } from 'react';

export const UNSUPPORTED = '아직 지원하지 않아요';

export interface MenuItem {
  name: string;
  run?: () => void;
  checked?: boolean;
}

function Chevron() {
  return (
    <svg
      viewBox="0 0 10 10"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2 3.5 5 6.5 8 3.5" />
    </svg>
  );
}

export function Menu({
  name,
  items,
  head,
  open,
  right,
  onToggle,
  onPick,
}: {
  name: string;
  items: MenuItem[];
  head?: string;
  open: boolean;
  right?: boolean;
  onToggle(): void;
  onPick(): void;
}) {
  return (
    <div className={right ? 'mwrap r' : 'mwrap'}>
      <button
        type="button"
        className={open ? 'btn sm mbtn open' : 'btn sm mbtn'}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={onToggle}
      >
        {name}
        <Chevron />
      </button>
      {open && (
        <div className="menu" role="menu" aria-label={name}>
          {head && <div className="mhead">{head}</div>}
          <div className={items.length > 13 ? 'mgrid two' : 'mgrid'}>
            {items.map((item) => (
              <button
                key={item.name}
                type="button"
                role="menuitem"
                className={item.name.includes('삭제') ? 'mi red' : 'mi'}
                disabled={!item.run}
                title={item.run ? undefined : UNSUPPORTED}
                onClick={() => {
                  onPick();
                  item.run?.();
                }}
              >
                <span className="mk">{item.checked ? '✓' : ''}</span>
                {item.name}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function Off({
  children,
  className = 'btn sm',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <button type="button" className={className} disabled title={UNSUPPORTED}>
      {children}
    </button>
  );
}

export { Chevron };
