import { createWorkflow, transform, WorkflowResponse } from '@medusajs/framework/workflows-sdk';
import {
  acquireLockStep,
  createPriceListPricesWorkflow,
  releaseLockStep,
  removePriceListPricesWorkflow,
  updatePriceListPricesWorkflow,
} from '@medusajs/medusa/core-flows';
import { MEMBERSHIP_PRICE_CURRENCY } from './rules';
import { prepareMembershipPriceSyncStep, type MembershipPriceSyncInput } from './steps';

/**
 * 한 상품의 멤버십가 교체. 이미 있는 행은 지우지 않고 금액만 고쳐서, 어느 단계에서 실패하거나 보상이 돌아도
 * 멤버십가가 비지 않는다. 지우는 것은 중복 행과 멤버십가가 사라진 옵션의 행뿐이다.
 * 첫 가격을 동시에 넣으면 행이 겹치므로 잠근다.
 */
export const syncProductMembershipPriceWorkflow = createWorkflow(
  'sync-product-membership-price',
  (input: MembershipPriceSyncInput) => {
    const lockKey = transform({ input }, ({ input }) => `membership-price:${input.product_id}`);
    acquireLockStep({ key: lockKey, timeout: 30, ttl: 60 });

    const plan = prepareMembershipPriceSyncStep(input);

    const writes = transform({ input, plan }, ({ input, plan }) => {
      const toList = <T extends object>(prices: T[]) =>
        prices.length === 0
          ? []
          : [{ id: input.price_list_id, prices: prices.map((p) => ({ ...p, currency_code: MEMBERSHIP_PRICE_CURRENCY })) }];

      return { create: toList(plan.pricesToCreate), update: toList(plan.pricesToUpdate) };
    });
    updatePriceListPricesWorkflow.runAsStep({
      input: { data: transform({ writes }, ({ writes }) => writes.update) },
    });
    createPriceListPricesWorkflow.runAsStep({
      input: { data: transform({ writes }, ({ writes }) => writes.create) },
    });
    removePriceListPricesWorkflow.runAsStep({
      input: { ids: transform({ plan }, ({ plan }) => plan.priceIdsToDelete) },
    });

    releaseLockStep({ key: lockKey });

    return new WorkflowResponse(
      transform({ plan }, ({ plan }) => ({
        created: plan.pricesToCreate.length,
        updated: plan.pricesToUpdate.length,
        deleted: plan.priceIdsToDelete.length,
      })),
    );
  },
);
