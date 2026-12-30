/** 작업 패널에서 상품 줄을 부르는 이름. 이름이 같은 줄은 옵션으로 구별한다 */
export function lineLabel(line: {
  productName?: string;
  optionText?: string;
}): string {
  const name = line.productName ?? '상품';

  return line.optionText ? `${name} · ${line.optionText}` : name;
}
