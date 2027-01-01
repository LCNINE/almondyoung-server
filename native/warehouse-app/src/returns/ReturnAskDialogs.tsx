import { useEffect, useRef, type ReactNode } from 'react';
import { preventScanEnterActivation } from '../core/hardware/scan/hidScanBoundary';
import type { Mark, TallyRow } from '../domains/customer-returns/tally';
import type { ReturnKind } from '../domains/customer-returns/types';
import { useEscape, useTabTrap } from '../stock/StockWindow';

function AskDialog({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose(): void;
  children: ReactNode;
}) {
  const box = useRef<HTMLElement>(null);
  useEscape(onClose);
  useTabTrap(box, true);

  useEffect(() => {
    const before = document.activeElement;
    box.current?.focus();
    window.addEventListener('keydown', preventScanEnterActivation, true);

    return () => {
      window.removeEventListener('keydown', preventScanEnterActivation, true);
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);

  return (
    <div className="ret-dim">
      <section
        ref={box}
        tabIndex={-1}
        className="ret-modal"
        role="dialog"
        aria-modal="true"
        aria-label={label}
      >
        {children}
      </section>
    </div>
  );
}

export function PickItemDialog({
  rows,
  onPick,
  onClose,
}: {
  rows: TallyRow[];
  onPick(itemId: string): void;
  onClose(): void;
}) {
  return (
    <AskDialog label="상품 고르기" onClose={onClose}>
      <h2>어떤 상품이 안 좋은가요?</h2>
      <div className="ret-stack">
        {rows.map(({ item }) => (
          <button
            key={item.id}
            type="button"
            className="ret-soft"
            onClick={() => onPick(item.id)}
          >
            {item.skuName}
          </button>
        ))}
      </div>
      <button type="button" className="ret-more" onClick={onClose}>
        취소
      </button>
    </AskDialog>
  );
}

export function MarkDialog({
  row,
  kind,
  onMove,
  onClose,
}: {
  row: TallyRow;
  kind: ReturnKind;
  onMove(from: Mark, to: Mark): void;
  onClose(): void;
}) {
  const marks = [
    { mark: 'rejected', name: '불량', desc: '팔 수 없어요' },
    {
      mark: 'held',
      name: '잘 모르겠어요',
      desc: `${kind === 'exchange' ? '교환은' : '환불은'} CS가 정해요`,
    },
  ] as const;

  return (
    <AskDialog label="불량과 보류 수량" onClose={onClose}>
      <h2>
        {row.item.skuName}
        <br />몇 개가 안 좋은가요?
      </h2>
      {marks.map(({ mark, name, desc }) => (
        <div key={mark} className="ret-mark">
          <span>
            <b className="ret-name">{name}</b>
            <span className="ret-sub">{desc}</span>
          </span>
          <div className="ret-stepper" role="group" aria-label={name}>
            <button
              type="button"
              aria-label={`${name} 빼기`}
              disabled={row[mark] === 0}
              onClick={() => onMove(mark, 'good')}
            >
              −
            </button>
            <b aria-live="polite">{row[mark]}</b>
            <button
              type="button"
              aria-label={`${name} 더하기`}
              disabled={row.good <= 0}
              onClick={() => onMove('good', mark)}
            >
              +
            </button>
          </div>
        </div>
      ))}
      <button type="button" className="ret-go" onClick={onClose}>
        확인
      </button>
    </AskDialog>
  );
}

export function ShortDialog({
  missing,
  onSubmit,
  onClose,
}: {
  missing: number;
  onSubmit(): void;
  onClose(): void;
}) {
  return (
    <AskDialog label="덜 온 반품" onClose={onClose}>
      <div>
        <h2>
          {missing}개가 안 왔어요
          <br />
          받은 것만 기록할까요?
        </h2>
        <div className="ret-sub mt-2">나머지가 오면 이어서 받을 수 있어요</div>
      </div>
      <div className="ret-pair">
        <button type="button" className="ret-soft" onClick={onClose}>
          취소
        </button>
        <button type="button" className="ret-go" onClick={onSubmit}>
          기록하기
        </button>
      </div>
    </AskDialog>
  );
}
