import { ContainerRegistrationKeys, MedusaError } from '@medusajs/framework/utils';
import { createStep, StepResponse } from '@medusajs/framework/workflows-sdk';
import { planMembershipPriceSync, type MembershipPriceInput, type MembershipPriceSyncPlan } from './rules';

export type MembershipPriceSyncInput = {
  product_id: string;
  price_list_id: string;
  prices: MembershipPriceInput[];
};

/** 현재 가격을 DB 에서 직접 읽고 계획을 세운다. */
export const prepareMembershipPriceSyncStep = createStep(
  'prepare-membership-price-sync',
  async (input: MembershipPriceSyncInput, { container }) => {
    const knex = container.resolve(ContainerRegistrationKeys.PG_CONNECTION);
    const [{ rows: variants }, { rows: prices }] = await Promise.all([
      knex.raw(`select id from product_variant where product_id = ? and deleted_at is null`, [input.product_id]),
      knex.raw(
        `select pr.id, pv.id as variant_id, pr.amount, pr.currency_code, pr.min_quantity, pr.max_quantity, pr.rules_count
           from price pr
           join product_variant_price_set pvps on pvps.price_set_id = pr.price_set_id and pvps.deleted_at is null
           join product_variant pv on pv.id = pvps.variant_id and pv.deleted_at is null
          where pv.product_id = ? and pr.price_list_id = ? and pr.deleted_at is null
          order by pr.created_at, pr.id`,
        [input.product_id, input.price_list_id],
      ),
    ]);

    const ownVariantIds = new Set((variants as Array<{ id: string }>).map((v) => v.id));
    const foreign = input.prices.filter((p) => !ownVariantIds.has(p.variant_id));
    if (foreign.length > 0) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `이 상품의 옵션이 아닌 가격이 있습니다: ${foreign.map((p) => p.variant_id).join(', ')}`,
      );
    }

    // numeric 컬럼은 pg 드라이버가 문자열로 준다.
    const toNumber = (v: string | number | null) => (v === null ? null : Number(v));
    const current = (prices as Array<Record<string, string | number | null>>).map((r) => ({
      id: String(r.id),
      variant_id: String(r.variant_id),
      amount: Number(r.amount),
      currency_code: String(r.currency_code),
      min_quantity: toNumber(r.min_quantity),
      max_quantity: toNumber(r.max_quantity),
      rules_count: Number(r.rules_count ?? 0),
    }));

    return new StepResponse<MembershipPriceSyncPlan>(planMembershipPriceSync(input.prices, current));
  },
);
