import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { cn } from '../../core/design/cn';
import { preventScanEnterActivation } from '../../core/hardware/scan/hidScanBoundary';
import { useHumanKeys } from '../../core/hardware/scan/useScanner';

const FIND_ADJUST_REASONS = [
  '파손',
  '분실',
  '발견',
  '오출고 정정',
  '기타',
] as const;

const MAX_COUNT = 999_999;

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];

function diffText(diff: number) {
  if (diff === 0) return '그대로예요';

  return diff > 0 ? `${diff}개 늘어요` : `${-diff}개 줄어요`;
}

export function AdjustDialog({
  name,
  shelfCode,
  from,
  saving,
  error,
  onCancel,
  onSave,
}: {
  name: string;
  shelfCode: string;
  from: number;
  saving: boolean;
  error: string | null;
  onCancel(): void;
  onSave(to: number, reason: string): void;
}) {
  const [to, setTo] = useState(from);
  const [reason, setReason] = useState<string | null>(null);
  const fresh = useRef(true);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const before =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    box.current?.focus();

    return () => before?.focus();
  }, []);

  const keepFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter') {
      preventScanEnterActivation(event.nativeEvent);

      return;
    }

    if (event.key !== 'Tab' || !box.current) return;

    const inside = [
      ...box.current.querySelectorAll<HTMLButtonElement>(
        'button:not(:disabled)'
      ),
    ];
    const first = inside[0];
    const last = inside.at(-1);
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === box.current)) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first?.focus();
    }
  };
  const canSave = !saving && reason !== null && to !== from;

  const type = (digit: number) => {
    const typedFresh = fresh.current;
    fresh.current = false;
    setTo((prev) =>
      Math.min(typedFresh ? digit : prev * 10 + digit, MAX_COUNT)
    );
  };

  const erase = () => {
    fresh.current = false;
    setTo((prev) => Math.floor(prev / 10));
  };

  const reset = () => {
    fresh.current = true;
    setTo(from);
  };

  const step = (by: number) => {
    const index = FIND_ADJUST_REASONS.findIndex((label) => label === reason);
    const next =
      index < 0
        ? by > 0
          ? 0
          : FIND_ADJUST_REASONS.length - 1
        : Math.max(0, Math.min(FIND_ADJUST_REASONS.length - 1, index + by));
    setReason(FIND_ADJUST_REASONS[next]);
  };

  const save = () => {
    if (canSave && reason !== null) onSave(to, reason);
  };

  useHumanKeys(
    (key: string) => {
      if (/^\d$/.test(key)) type(Number(key));
      else if (key === 'Backspace') erase();
      else if (key === 'ArrowLeft' || key === 'ArrowRight')
        step(key === 'ArrowLeft' ? -1 : 1);
      else if (key === 'Enter') save();
      else if (key === 'Escape') onCancel();
    },
    { exclusive: true }
  );

  return (
    <>
      <div aria-hidden="true" className="fixed inset-0 z-40 bg-[#18181b]/35" />
      <div
        ref={box}
        tabIndex={-1}
        onKeyDown={keepFocus}
        onMouseDown={(event) => {
          if (event.target !== box.current) event.preventDefault();
        }}
        role="dialog"
        aria-modal="true"
        aria-label="수량을 고치는 사유"
        className="fixed top-1/2 left-1/2 z-50 flex w-[600px] max-w-[calc(100%-48px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-[20px] bg-white px-7 py-[26px] shadow-[0_16px_48px_rgba(0,0,0,0.3)]"
      >
        <div className="text-sm font-bold text-[#3f3f46]">
          {`${name} · 선반 ${shelfCode}`}
        </div>
        <div className="flex items-baseline gap-3">
          <span className="text-3xl font-bold text-[#52525b] tabular-nums">
            {from}
          </span>
          <span aria-hidden="true" className="text-2xl text-[#52525b]">
            →
          </span>
          <span className="border-b-[3px] border-[#1d4ed8] px-2.5 text-5xl font-black tracking-tight tabular-nums">
            {to}
          </span>
          <span className="text-lg font-bold text-[#3f3f46]">
            {`개 · ${diffText(to - from)}`}
          </span>
        </div>
        <div className="grid grid-cols-6 gap-1.5">
          {DIGITS.map((digit) => (
            <KeypadButton key={digit} onClick={() => type(Number(digit))}>
              {digit}
            </KeypadButton>
          ))}
          <KeypadButton small onClick={erase}>
            지우기
          </KeypadButton>
          <KeypadButton small onClick={reset}>
            처음 수
          </KeypadButton>
        </div>
        <div className="mt-1 text-xl font-black">왜 고치나요</div>
        <div className="flex flex-wrap gap-2">
          {FIND_ADJUST_REASONS.map((label) => (
            <button
              key={label}
              type="button"
              aria-pressed={reason === label}
              onClick={() => setReason(label)}
              className={cn(
                'h-[52px] rounded-xl bg-white px-4 text-base text-[#18181b]',
                reason === label
                  ? 'border-2 border-[#18181b] font-black'
                  : 'border border-[#d4d4d8] font-bold'
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {error ? (
          <p role="alert" className="text-base font-semibold text-[#b91c1c]">
            {error}
          </p>
        ) : null}
        <div className="mt-1.5 flex gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            className="h-14 flex-1 rounded-xl border border-[#d4d4d8] bg-white text-[17px] font-bold text-[#18181b]"
          >
            그만두기 <span className="font-medium text-[#52525b]">Esc</span>
          </button>
          <button
            type="button"
            disabled={!canSave}
            onClick={save}
            className="h-14 flex-[2] rounded-xl bg-[#1d4ed8] text-lg font-black text-white disabled:bg-[#a1a1aa]"
          >
            {`${to}개로 저장 `}
            <span className="font-medium">Enter</span>
          </button>
        </div>
      </div>
    </>
  );
}

function KeypadButton({
  small,
  onClick,
  children,
}: {
  small?: boolean;
  onClick(): void;
  children: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'h-[46px] rounded-[10px] border border-[#d4d4d8] bg-white font-black text-[#18181b]',
        small ? 'text-sm' : 'text-xl'
      )}
    >
      {children}
    </button>
  );
}
