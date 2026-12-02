/**
 * 마지막 요청의 응답만 받는다. 입력이 바뀌면 `invalidate` 로 진행 중인 요청을 버린다 —
 * 늦게 온 옛 응답이 바뀐 입력 위에 옛 미리보기를 되살려 그대로 인쇄되는 것을 막는다.
 */
export function createLatestRequest() {
  let current = 0;
  return {
    begin: (): number => ++current,
    isCurrent: (token: number): boolean => token === current,
    invalidate: (): void => {
      current += 1;
    },
  };
}
