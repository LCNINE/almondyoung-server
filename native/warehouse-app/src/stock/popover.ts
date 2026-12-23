import {
  useLayoutEffect,
  useState,
  type CSSProperties,
  type RefObject,
} from 'react';
import { useEscape } from './StockWindow';

const GAP = 4;

/** 떠 있는 동안 Esc 가 창 대신 이것만 닫게 한다. */
export function EscapeLayer({ onClose }: { onClose(): void }) {
  useEscape(onClose);

  return null;
}

/** 스크롤되는 표 안에서도 잘리지 않게 화면 기준으로 놓는다. 아래가 좁으면 위로 편다. */
export function useFloating(
  anchor: RefObject<HTMLElement | null>,
  open: boolean,
  size: { width: number; height: number }
): CSSProperties {
  const [place, setPlace] = useState<CSSProperties>({});
  const { width, height } = size;

  useLayoutEffect(() => {
    if (!open) return;

    const measure = () => {
      const rect = anchor.current?.getBoundingClientRect();

      if (!rect) return;

      const below = window.innerHeight - rect.bottom - GAP * 2;
      const above = rect.top - GAP * 2;
      const up = below < height && above > below;

      setPlace({
        position: 'fixed',
        width,
        left: Math.max(
          GAP,
          Math.min(rect.left, window.innerWidth - width - GAP)
        ),
        maxHeight: up ? above : below,
        ...(up
          ? { bottom: window.innerHeight - rect.top + GAP }
          : { top: rect.bottom + GAP }),
      });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);

    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [anchor, open, width, height]);

  return place;
}
