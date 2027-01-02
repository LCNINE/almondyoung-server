import './pager.css';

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

/**
 * 목록 끝에 두는 쪽 이동. 스크롤이 위에 있으면 화면 바닥에 떠 있고, 끝에 닿으면 제자리에 붙는다.
 * 쪽 번호 묶음만 클릭을 받아 뒤의 표를 가리지 않는다. 스크롤되는 영역 안 맨 끝에 둔다.
 */
export function Pager({
  current,
  last,
  onPage,
  disabled = false,
}: {
  current: number;
  last: number;
  onPage(page: number): void;
  disabled?: boolean;
}) {
  return (
    <nav className="pager" aria-label="페이지">
      <div className="pgs">
        {pageButtons(current, last).map((b) => (
          <button
            key={b.name}
            type="button"
            className={b.on ? 'pg on' : /\d/.test(b.name) ? 'pg' : 'pg end'}
            aria-current={b.on ? 'page' : undefined}
            disabled={disabled}
            onClick={() => onPage(b.page)}
          >
            {b.name}
          </button>
        ))}
      </div>
    </nav>
  );
}
