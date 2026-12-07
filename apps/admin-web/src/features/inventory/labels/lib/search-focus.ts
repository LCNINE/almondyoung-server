import type { RefObject } from 'react';

/** 라벨 창을 닫으면 커서를 검색창으로 돌려 글자를 골라 둔다 — 다음 스캔이 앞 검색어를 덮어쓴다 */
export function focusSearchOnClose(
  searchRef: RefObject<HTMLInputElement | null>
) {
  return (event: Event) => {
    const input = searchRef.current;
    if (!input) return;

    event.preventDefault();
    input.focus();
    input.select();
  };
}
