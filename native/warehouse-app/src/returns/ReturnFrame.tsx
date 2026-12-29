import { useEffect, useRef, type ReactNode } from 'react';
import { stationKeyOf } from '../station/keys';
import { AccountMenu } from '../station/account/AccountMenu';
import '../ship/ship.css';
import './returns.css';

export function ReturnFrame({
  back,
  accountLock,
  onBack,
  children,
}: {
  back: string;
  accountLock?: string;
  onBack(): void;
  children: ReactNode;
}) {
  const latest = useRef(onBack);
  latest.current = onBack;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (stationKeyOf(event) !== 'Escape' || event.isComposing) return;
      if (event.defaultPrevented) return;

      event.preventDefault();
      latest.current();
    };
    window.addEventListener('keydown', onKey);

    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="ship-page ret-page">
      <div className="ret-bar">
        <button
          type="button"
          className="ship-btn ship-btn-ghost"
          onClick={onBack}
        >
          ← {back}
          <span className="ret-key">Esc</span>
        </button>
        <AccountMenu
          className="top-[52px] right-0"
          hasWarehouses={!accountLock}
          lockedText={accountLock}
        />
      </div>
      <main className="ret-col">{children}</main>
    </div>
  );
}
