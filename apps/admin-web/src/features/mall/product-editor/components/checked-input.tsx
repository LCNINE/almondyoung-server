'use client';

import {
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type ComponentProps,
} from 'react';
import { Input } from '@/components/ui/input';

type Typing = { text: string | null; refused: string | null; held: boolean };

const SETTLED: Typing = { text: null, refused: null, held: false };

type Props = Omit<
  ComponentProps<typeof Input>,
  'value' | 'defaultValue' | 'onChange' | 'onFocus' | 'onBlur' | 'onPaste'
> & {
  value: string;
  typingValue?: string;
  onWrite: (text: string) => string | null;
  canType?: (text: string) => boolean;
  isUnfinished?: (text: string) => boolean;
  onRefused?: (reason: string) => void;
  onPaste?: (event: ClipboardEvent<HTMLInputElement>) => boolean;
};

export function Refusal({ children }: { children: string }) {
  return (
    <p role="alert" className="mt-1 text-xs whitespace-normal text-destructive">
      {children}
    </p>
  );
}

export function CheckedInput({
  value,
  typingValue,
  onWrite,
  canType,
  isUnfinished,
  onRefused,
  onPaste,
  'aria-invalid': isInvalid,
  ...props
}: Props) {
  const start = useRef(value);
  const shown = useRef(value);
  const isOwnWrite = useRef(false);
  const [{ text, refused, held }, setTyping] = useState(SETTLED);
  const isWaiting = held && text !== null && isUnfinished?.(text);
  const reason = isWaiting ? null : refused;

  useLayoutEffect(() => {
    if (value !== shown.current && !isOwnWrite.current) {
      start.current = value;
    }

    shown.current = value;
    isOwnWrite.current = false;
  });

  function write(next: string) {
    const refusal = onWrite(next);
    isOwnWrite.current = refusal === null;

    if (refusal === null) {
      setTyping({ ...SETTLED, text: typingValue === undefined ? null : next });
    } else if (canType && !canType(next)) {
      setTyping((current) => ({ ...current, refused: refusal }));
    } else {
      setTyping({ text: next, refused: refusal, held: true });
    }
  }

  function leave() {
    if (!held || refused === null) {
      setTyping(SETTLED);

      return;
    }

    if (value !== start.current) {
      onWrite(start.current);
    }

    setTyping({ ...SETTLED, refused: onRefused ? null : refused });
    onRefused?.(refused);
  }

  return (
    <>
      <Input
        {...props}
        value={text ?? value}
        aria-invalid={isInvalid || reason !== null}
        onChange={(event) => write(event.target.value)}
        onFocus={() => {
          start.current = value;
          setTyping({ ...SETTLED, text: typingValue ?? null });
        }}
        onBlur={leave}
        onPaste={(event) => {
          if (onPaste?.(event)) {
            start.current = value;
          }

          if (event.defaultPrevented) {
            setTyping(SETTLED);
          }
        }}
      />
      {reason && !onRefused && <Refusal>{reason}</Refusal>}
    </>
  );
}
