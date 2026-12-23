export const MEMBERSHIP_PRICE_CURRENCY = 'krw';

export type MembershipPriceInput = { variant_id: string; amount: number };

/** 멤버십 가격표에 걸린 이 상품의 가격 한 행. */
export type CurrentMembershipPrice = MembershipPriceInput & {
  id: string;
  currency_code: string;
  min_quantity: number | null;
  max_quantity: number | null;
};

export type MembershipPriceSyncPlan = {
  pricesToCreate: MembershipPriceInput[];
  priceIdsToDelete: string[];
};

/** 이미 맞는 행은 옵션마다 하나만 남기고, 나머지는 지운다. 남길 행이 없는 옵션만 새로 넣는다. */
export function planMembershipPriceSync(
  desired: MembershipPriceInput[],
  current: CurrentMembershipPrice[],
): MembershipPriceSyncPlan {
  const amountByVariant = new Map(desired.map((p) => [p.variant_id, p.amount]));
  const kept = new Set<string>();
  const priceIdsToDelete: string[] = [];

  for (const row of current) {
    const matches =
      row.currency_code === MEMBERSHIP_PRICE_CURRENCY &&
      row.min_quantity === null &&
      row.max_quantity === null &&
      row.amount === amountByVariant.get(row.variant_id);

    if (matches && !kept.has(row.variant_id)) {
      kept.add(row.variant_id);
    } else {
      priceIdsToDelete.push(row.id);
    }
  }

  return { pricesToCreate: desired.filter((p) => !kept.has(p.variant_id)), priceIdsToDelete };
}
