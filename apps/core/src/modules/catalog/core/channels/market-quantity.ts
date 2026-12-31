import {
  countsWarehouseStock,
  type ProductSellableQuantityReason,
  type ProductSellableQuantityResult,
} from '../../../inventory/product-sellable-quantity/services/product-sellable-quantity.calculator';

/** 마켓에 보내는 최대 수량. 창고 재고를 세지 않는 상품(직배송·무한 SKU·void 매칭)도 이 값이 나간다. */
export const MAX_MARKET_QUANTITY = 9_999;

export type MarketQuantityReason = ProductSellableQuantityReason | 'LISTING_INACTIVE';

/** `quantity` 가 null 이면 «보내지 않음»이다 — 0(품절)과 다르다. */
export type MarketQuantity = { quantity: number | null; reason: MarketQuantityReason };

/** 창고 품목과 아직 이어지지 않은 상품. 재고를 모르므로 0 을 보내면 멀쩡한 상품이 품절된다. */
const NOT_LINKED_REASONS: ReadonlySet<ProductSellableQuantityReason> = new Set([
  'MATCHING_MISSING',
  'MATCHING_PENDING',
  'MATCHING_IGNORED',
  'MATCHING_STRATEGY_UNSUPPORTED',
  'MATCHING_LINK_MISSING',
]);

/**
 * 외부 마켓에 보낼 수량 (#1246). 마켓에서는 선판매하지 않는다 — 자사몰에서 재고 없이 파는 상품(선판매·항상 판매)도
 * 실제 재고만 나간다. 꺼 둔 리스팅은 주문이 와도 격리되므로 0 이다.
 * 세트는 창고 재고를 세는 구성품만 본다. 하나도 없으면(직배송·무한 SKU·void 매칭) 최대 수량이다.
 */
export function marketQuantityOf(input: {
  listingActive: boolean;
  projection: Pick<ProductSellableQuantityResult, 'reason' | 'isSellable' | 'components'>;
}): MarketQuantity {
  const { reason, isSellable, components } = input.projection;
  if (!input.listingActive) return { quantity: 0, reason: 'LISTING_INACTIVE' };
  if (NOT_LINKED_REASONS.has(reason)) return { quantity: null, reason };
  if (!isSellable) return { quantity: 0, reason };
  const counted = components.filter(countsWarehouseStock).map((component) => component.componentSellableQuantity);
  return { quantity: Math.min(MAX_MARKET_QUANTITY, ...counted), reason };
}
