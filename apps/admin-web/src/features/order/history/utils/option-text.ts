export type OptionState = 'known' | 'loading' | 'unknown';

/** 옵션 칸에 보일 글. 옵션 없는 상품과 옵션을 못 찾은 상품을 구분한다 */
export function optionTextOf(row: {
  optionName?: string;
  optionState?: OptionState;
}): string {
  if (row.optionName) {
    return row.optionName;
  }

  switch (row.optionState) {
    case 'known':
      return '단일상품';
    case 'loading':
      return '옵션 확인 중';
    default:
      return '옵션 확인 안 됨';
  }
}
