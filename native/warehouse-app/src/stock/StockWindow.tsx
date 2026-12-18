import { useEffect, type ReactNode } from 'react';

/** 창이 떠 있는 동안 Esc 는 화면을 떠나지 않고 창만 닫는다. */
export function useEscape(onClose: () => void) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;

      event.preventDefault();
      event.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);

    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
}

export function StockWindow({
  title,
  size = 'w2',
  notes,
  error,
  footer,
  onClose,
  children,
}: {
  title: string;
  size?: 'w1' | 'w2' | 'w3';
  notes?: string[];
  error?: string;
  footer: ReactNode;
  onClose(): void;
  children?: ReactNode;
}) {
  useEscape(onClose);

  return (
    <div className="dim">
      <section
        className={`card win ${size}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <h2 className="wtitle">{title}</h2>
        <div className="wbody">
          {notes && (
            <div className="wnotes">
              {notes.map((note) => (
                <div key={note}>{note}</div>
              ))}
            </div>
          )}
          {children}
        </div>
        {error && (
          <div
            className="errline"
            role="alert"
            style={{ padding: '0 22px 10px' }}
          >
            {error}
          </div>
        )}
        <div className="wfoot">{footer}</div>
      </section>
    </div>
  );
}

export function FormRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="frow">
      <div className="fl">{label}</div>
      <div className="fc">{children}</div>
    </div>
  );
}
