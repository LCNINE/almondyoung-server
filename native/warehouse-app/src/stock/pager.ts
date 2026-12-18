export interface PageButton {
  name: string;
  page: number;
  on: boolean;
}

const BLOCK = 30;

/** 30쪽씩 끊어 보여 주고, 묶음 밖으로는 처음·이전·다음·마지막으로 간다. */
export function pageButtons(current: number, last: number): PageButton[] {
  const first = Math.floor((current - 1) / BLOCK) * BLOCK + 1;
  const end = Math.min(first + BLOCK - 1, last);
  const go = (name: string, page: number) => ({ name, page, on: false });
  const numbers = Array.from({ length: end - first + 1 }, (_, i) => ({
    name: String(first + i),
    page: first + i,
    on: first + i === current,
  }));

  return [
    ...(first > 1 ? [go('처음', 1), go('이전', first - 1)] : []),
    ...numbers,
    ...(end < last ? [go('다음', end + 1), go('마지막', last)] : []),
  ];
}
