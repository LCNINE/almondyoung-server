export const MEMBERSHIP_PRICE_CURRENCY = 'krw';

export type MembershipPriceInput = { variant_id: string; amount: number };

/** 멤버십 가격표에 걸린 이 상품의 가격 한 행. */
export type CurrentMembershipPrice = MembershipPriceInput & {
  id: string;
  currency_code: string;
  min_quantity: number | null;
  max_quantity: number | null;
  rules_count: number | null;
};

export type MembershipPriceSyncPlan = {
  pricesToCreate: MembershipPriceInput[];
  pricesToUpdate: Array<MembershipPriceInput & { id: string }>;
  priceIdsToDelete: string[];
};

/** 원화이고 수량·개별 조건이 없는 행만 상시 멤버십가다. */
const isAlwaysOn = (row: CurrentMembershipPrice) =>
  row.currency_code === MEMBERSHIP_PRICE_CURRENCY &&
  row.min_quantity === null &&
  row.max_quantity === null &&
  row.rules_count === 0;

/**
 * 옵션마다 한 행을 남겨 금액만 고친다. 남길 행이 없으면 새로 넣고, 남기지 않은 행은 지운다.
 * current 는 오래된 순이고 남길 행은 금액과 상관없이 맨 앞이다. 요청마다 다른 행을 남기면 겹친 두 요청이 서로의 행을 지운다.
 */
export function planMembershipPriceSync(
  desired: MembershipPriceInput[],
  current: CurrentMembershipPrice[],
): MembershipPriceSyncPlan {
  const pricesToCreate: MembershipPriceSyncPlan['pricesToCreate'] = [];
  const pricesToUpdate: MembershipPriceSyncPlan['pricesToUpdate'] = [];
  const kept = new Set<string>();

  for (const price of desired) {
    const keep = current.find((row) => row.variant_id === price.variant_id && isAlwaysOn(row));

    if (!keep) {
      pricesToCreate.push(price);
      continue;
    }

    kept.add(keep.id);
    if (keep.amount !== price.amount) pricesToUpdate.push({ id: keep.id, ...price });
  }

  return {
    pricesToCreate,
    pricesToUpdate,
    priceIdsToDelete: current.filter((row) => !kept.has(row.id)).map((row) => row.id),
  };
}
