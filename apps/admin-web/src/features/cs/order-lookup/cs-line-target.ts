/** URL의 lineId는 선택 힌트일 뿐이다. 조회한 주문의 실제 라인 ID와 한 번만 일치해야 한다. */
export function csLineTarget(
  lines: readonly { id?: string }[],
  requestedLineId: string | null
):
  | { kind: 'order' }
  | { kind: 'line'; lineId: string }
  | { kind: 'unmatched' } {
  if (!requestedLineId) {
    return { kind: 'order' };
  }

  const matches = lines.filter((line) => line.id === requestedLineId);

  return matches.length === 1
    ? { kind: 'line', lineId: requestedLineId }
    : { kind: 'unmatched' };
}
