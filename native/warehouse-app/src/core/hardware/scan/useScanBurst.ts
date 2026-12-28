import { useRef, type KeyboardEvent } from 'react';

// 스캐너는 글자를 수 ms 간격으로 몰아 보낸다 — ScanProvider 의 판정 간격과 같다.
const SCAN_GAP_MS = 50;
const SCAN_MIN_LENGTH = 3;

/**
 * 입력 칸에 포커스가 있으면 스캐너 글자가 칸으로 들어온다. 받은 함수에 키를 모두 넘기면,
 * 몰아 들어온 글자 끝의 Enter 에서만 찍기 전 값을 돌려준다.
 */
export function useScanBurst(value: string) {
  const burst = useRef({ at: -Infinity, length: 0, before: value });

  return (event: KeyboardEvent): string | null => {
    const at = event.timeStamp;

    if (event.key.length === 1) {
      if (at - burst.current.at > SCAN_GAP_MS) {
        burst.current = { at, length: 0, before: value };
      }

      burst.current.length += 1;
      burst.current.at = at;

      return null;
    }

    if (event.key !== 'Enter') {
      return null;
    }

    const { length, at: last, before } = burst.current;
    burst.current = { at: -Infinity, length: 0, before: value };

    return length >= SCAN_MIN_LENGTH && at - last <= SCAN_GAP_MS
      ? before
      : null;
  };
}
