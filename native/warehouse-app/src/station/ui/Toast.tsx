import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';

const TOAST_MS = 2500;

export function useToast(): { toast: ReactNode; show(text: string): void } {
  const [text, setText] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const show = useCallback((next: string) => {
    clearTimeout(timer.current);
    setText(next);
    timer.current = setTimeout(() => setText(null), TOAST_MS);
  }, []);

  const toast = text ? (
    <div
      role="status"
      className="pointer-events-none fixed bottom-24 left-1/2 z-50 -translate-x-1/2 rounded-xl bg-[#18181b] px-5 py-3 text-[15px] font-semibold text-white shadow-[0_12px_32px_rgba(15,23,42,0.25)]"
    >
      {text}
    </div>
  ) : null;

  return { toast, show };
}
