import { useEffect, useId, useRef, useState } from 'react';
import { EscapeLayer, useFloating } from './popover';

const SIZE = { width: 380, height: 190 };

export function ShelfHelp() {
  const id = useId();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const place = useFloating(wrap, open, SIZE, () => setOpen(false));

  useEffect(() => {
    if (!open) return;

    const outside = (e: MouseEvent) => {
      if (e.target instanceof Node && wrap.current?.contains(e.target)) return;

      setOpen(false);
    };
    document.addEventListener('mousedown', outside);

    return () => document.removeEventListener('mousedown', outside);
  }, [open]);

  return (
    <span ref={wrap}>
      <button
        type="button"
        className="qmark"
        aria-label="위치 도움말"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((on) => !on)}
      >
        <span aria-hidden="true">?</span>
      </button>
      {open && (
        <div id={id} role="note" className="shelfhelp" style={place}>
          <EscapeLayer onClose={() => setOpen(false)} />
          <b>선반까지 한 번에 넣을 수 있어요</b>
          <span>정해진 선반이 있으면 미리 채워져요.</span>
          <span>다른 선반에 넣으려면 번호를 적거나 찍어 주세요.</span>
          <span>
            정해진 선반이 없는 상품은 비워 둬도 돼요. 적치에서 나중에 넣을 수
            있어요.
          </span>
        </div>
      )}
    </span>
  );
}
