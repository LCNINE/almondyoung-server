import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { selectOpen } from '../core/design/Select';

const stack: Array<{ current: () => void }> = [];

const closeTop = (event: KeyboardEvent) => {
  if (
    event.key !== 'Escape' ||
    event.isComposing ||
    !stack.length ||
    selectOpen()
  )
    return;

  event.preventDefault();
  event.stopImmediatePropagation();
  stack.at(-1)!.current();
};

/** 창이 떠 있는 동안 Esc 는 화면을 떠나지 않고 맨 위 창만 닫는다. */
export function useEscape(onClose: () => void) {
  const latest = useRef(onClose);
  latest.current = onClose;

  useEffect(() => {
    if (!stack.length) window.addEventListener('keydown', closeTop, true);
    stack.push(latest);

    return () => {
      stack.splice(stack.indexOf(latest), 1);
      if (!stack.length) window.removeEventListener('keydown', closeTop, true);
    };
  }, []);
}

/** 창이 닫히면 열기 전에 있던 자리로 포커스를 돌린다. */
export function useFocusBack() {
  const [before] = useState(() => document.activeElement);

  useEffect(
    () => () => {
      if (before instanceof HTMLElement) before.focus();
    },
    [before]
  );
}

/** 켜면 포커스를 창 안에 가두고, 닫히면 있던 자리로 돌린다. 스캐너의 Enter 는 어디에 있든 삼킨다. */
function useFocusTrap(box: RefObject<HTMLElement | null>, on: boolean) {
  const [before] = useState(() => document.activeElement);

  useEffect(() => {
    if (!on) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Enter') return event.preventDefault();
      if (event.key !== 'Tab') return;

      event.preventDefault();
      const buttons = [
        ...(box.current?.querySelectorAll<HTMLButtonElement>(
          'button:not(:disabled)'
        ) ?? []),
      ];
      const at = buttons.findIndex((el) => el === document.activeElement);
      const next = event.shiftKey ? (at < 0 ? -1 : at - 1) : at + 1;

      buttons.at(next % buttons.length)?.focus();
    };

    box.current?.focus();
    window.addEventListener('keydown', onKeyDown, true);

    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      if (before instanceof HTMLElement) before.focus();
    };
  }, [box, on, before]);
}

export function StockWindow({
  title,
  action,
  size = 'w2',
  notes,
  error,
  footer,
  covered = false,
  confirm = false,
  onClose,
  children,
}: {
  title: string;
  /** 제목 줄 오른쪽 단추 */
  action?: ReactNode;
  size?: 'w1' | 'w2' | 'w3' | 'wedit' | 'wlog';
  notes?: string[];
  error?: string;
  footer: ReactNode;
  /** 다른 창이 위에 떠 있어 만질 수 없다 */
  covered?: boolean;
  /** 버튼만 있는 확인 창. 답할 때까지 포커스가 나가지 않는다 */
  confirm?: boolean;
  onClose(): void;
  children?: ReactNode;
}) {
  const box = useRef<HTMLElement>(null);
  useEscape(onClose);
  useFocusTrap(box, confirm);

  return (
    <div className="dim" inert={covered || undefined}>
      <section
        ref={box}
        tabIndex={confirm ? -1 : undefined}
        className={`card win ${size}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        {action ? (
          <div className="whead">
            <h2 className="wtitle">{title}</h2>
            {action}
          </div>
        ) : (
          <h2 className="wtitle">{title}</h2>
        )}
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
  label: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="frow">
      <div className="fl">{label}</div>
      <div className="fc">{children}</div>
    </div>
  );
}
