// 임시: WMS 출고가 시작되면 지운다(업로드 송장에 담긴 상품)
export type SellmateWaybillInputItem = { productName: string; option: string; quantity: number };

export type MatchableOrderLine = {
  id: string;
  productName: string;
  /** 옵션 축마다 그 값이 가졌던 표시 이름들(버전마다 다를 수 있다) */
  optionNames: string[][];
};

const compact = (text: string) => text.normalize('NFC').replace(/[\s/]/g, '').toLowerCase();

const isGift = (item: SellmateWaybillInputItem) => item.productName.includes('사은품');

// 파일의 옵션 문구가 이 줄의 옵션 값들로 남김없이 채워지는가 — 값 순서는 보지 않는다
function optionMatches(option: string, optionNames: string[][]): boolean {
  if (optionNames.length === 0) return false;

  const text = compact(option);
  let covered = 0;

  for (const names of optionNames) {
    const found = names.map(compact).filter((name) => name && text.includes(name));
    if (found.length === 0) return false;

    covered += Math.max(...found.map((name) => name.length));
  }

  return covered === text.length;
}

/**
 * 송장 하나의 상품 줄을 주문 줄에 맞춘다. 주문 줄 id → 수량.
 * 사은품을 뺀 상품이 하나라도 한 줄로 정해지지 않으면 null — 추측해서 «안 보낸 상품»을 만들지 않는다.
 */
export function matchWaybillItems(
  items: SellmateWaybillInputItem[],
  lines: MatchableOrderLine[],
): Map<string, number> | null {
  const matched = new Map<string, number>();

  for (const item of items) {
    const sameName = lines.filter((line) => compact(line.productName) === compact(item.productName));
    const candidates =
      sameName.length > 1 ? sameName.filter((line) => optionMatches(item.option, line.optionNames)) : sameName;

    if (candidates.length !== 1) {
      if (sameName.length === 0 && isGift(item)) continue;

      return null;
    }

    const lineId = candidates[0].id;
    matched.set(lineId, (matched.get(lineId) ?? 0) + item.quantity);
  }

  return matched.size > 0 ? matched : null;
}

export type ShippedOrderItem = { channelOrderItemId: string; orderedQuantity: number; shippedQuantity: number };

/**
 * 일부만 보낸 주문이면 상품별 보낸 수량, 아니면 null(전부 보냈거나 알 수 없다).
 * 담긴 상품을 모르는 송장이 하나라도 있으면 남은 상품을 단정하지 않는다.
 */
export function partialShipmentOf(
  lines: Array<{ id: string; channelOrderItemId: string; remaining: number }>,
  waybills: Array<{ items: Array<{ salesOrderLineId: string; quantity: number }> }>,
): ShippedOrderItem[] | null {
  if (waybills.length === 0 || waybills.some((waybill) => waybill.items.length === 0)) return null;

  const shippedByLine = new Map<string, number>();

  for (const item of waybills.flatMap((waybill) => waybill.items)) {
    shippedByLine.set(item.salesOrderLineId, (shippedByLine.get(item.salesOrderLineId) ?? 0) + item.quantity);
  }

  const shipped = lines
    .filter((line) => line.remaining > 0)
    .map((line) => ({
      channelOrderItemId: line.channelOrderItemId,
      orderedQuantity: line.remaining,
      shippedQuantity: Math.min(line.remaining, shippedByLine.get(line.id) ?? 0),
    }));
  const someShipped = shipped.some((line) => line.shippedQuantity > 0);
  const someLeft = shipped.some((line) => line.shippedQuantity < line.orderedQuantity);

  return someShipped && someLeft ? shipped : null;
}
