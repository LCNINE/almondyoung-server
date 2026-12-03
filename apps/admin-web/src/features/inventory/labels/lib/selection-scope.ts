import type { RowSelectionState } from '@tanstack/react-table';

/**
 * 표의 선택은 쪽을 넘기거나 필터를 바꿔도 남지만(행 id 로 기억) 라벨 출력·일괄 동작은 지금 화면의 행만 받는다.
 * 그 차이를 숨기지 않으려고 화면 밖에 남은 선택 수를 센다.
 */
export function selectionScope(
  selection: RowSelectionState,
  onPageSelected: number
) {
  const total = Object.values(selection).filter(Boolean).length;
  return {
    total,
    onPage: onPageSelected,
    offPage: Math.max(total - onPageSelected, 0),
  };
}

/** 화면 밖 선택이 있을 때만 보이는 안내. 없으면 null. */
export function offPageSelectionText(scope: {
  onPage: number;
  offPage: number;
}): string | null {
  if (scope.offPage === 0) return null;
  return `지금 화면에서 고른 ${scope.onPage}개만 대상이에요. 현재 화면 밖에서 고른 ${scope.offPage}개는 포함되지 않아요 — 선택 해제로 지울 수 있어요.`;
}
