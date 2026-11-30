/**
 * 분할이 정하는 «같은 항목 안의 줄 순서»(`shipment_lines.fill_order`, 설계 §2 ③). 작은 쪽이 먼저 받는다.
 * 분할은 이 순서만 정하고 수량은 맞추기(`allocate`)가 정한다.
 *
 * 같은 값을 만들지 않는다 — 값이 같으면 줄 id(난수)가 순서를 정해 «원래 상자가 먼저»가 깨진다.
 * - 기본(원래 상자가 먼저): 새 줄은 그 항목의 모든 줄 가운데 가장 큰 값 + 1 — 맨 뒤에 선다.
 * - 새 상자가 먼저: 새 줄이 원래 줄의 값을 갖고, 그 값 이상인 다른 줄(원래 줄 포함)이 하나씩 밀린다 —
 *   새 줄이 원래 줄 바로 앞에 서고 나머지의 상대 순서는 그대로다.
 * 줄을 통째로 옮기는 분할은 이 함수를 부르지 않는다(줄과 값이 그대로 간다).
 */
export interface ItemLineFillOrder {
  lineId: string;
  fillOrder: number;
}

export interface SplitFillOrder {
  /** 새 줄의 값 */
  newLineFillOrder: number;
  /** 값이 바뀌는 기존 줄과 새 값 */
  shifted: ItemLineFillOrder[];
}

/** `itemLines` 는 그 항목의 줄 전부(어느 상자든), `sourceLineId` 는 수량을 덜어 내는 원래 줄 */
export function fillOrderForSplit(
  itemLines: readonly ItemLineFillOrder[],
  sourceLineId: string,
  newBoxFillsFirst: boolean,
): SplitFillOrder {
  const source = itemLines.find((line) => line.lineId === sourceLineId);
  if (!source) throw new Error(`line ${sourceLineId} is not a line of the item`);
  if (!newBoxFillsFirst) {
    return { newLineFillOrder: Math.max(...itemLines.map((line) => line.fillOrder)) + 1, shifted: [] };
  }
  return {
    newLineFillOrder: source.fillOrder,
    shifted: itemLines
      .filter((line) => line.fillOrder >= source.fillOrder)
      .map((line) => ({ lineId: line.lineId, fillOrder: line.fillOrder + 1 })),
  };
}
