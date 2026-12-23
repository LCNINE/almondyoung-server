import { createWorkflow, transform, WorkflowResponse } from '@medusajs/framework/workflows-sdk';
import {
  acquireLockStep,
  createPriceListPricesWorkflow,
  releaseLockStep,
  removePriceListPricesWorkflow,
} from '@medusajs/medusa/core-flows';
import { MEMBERSHIP_PRICE_CURRENCY } from './rules';
import { prepareMembershipPriceSyncStep, type MembershipPriceSyncInput } from './steps';

/**
 * 한 상품의 멤버십가 교체. 새 가격을 넣은 뒤 옛 가격을 지워서, 중간에 끊겨도 멤버십가가 비지 않는다.
 * 스텝이 실패하면 앞 스텝이 보상으로 되감긴다. 같은 상품의 동시 교체는 같은 옛 행을 읽어 가격이 겹치므로 잠근다.
 */
export const syncProductMembershipPriceWorkflow = createWorkflow(
  'sync-product-membership-price',
  (input: MembershipPriceSyncInput) => {
    const lockKey = transform({ input }, ({ input }) => `membership-price:${input.product_id}`);
    acquireLockStep({ key: lockKey, timeout: 30, ttl: 60 });

    const plan = prepareMembershipPriceSyncStep(input);

    createPriceListPricesWorkflow.runAsStep({
      input: {
        data: transform({ input, plan }, ({ input, plan }) =>
          plan.pricesToCreate.length === 0
            ? []
            : [
                {
                  id: input.price_list_id,
                  prices: plan.pricesToCreate.map((p) => ({ ...p, currency_code: MEMBERSHIP_PRICE_CURRENCY })),
                },
              ],
        ),
      },
    });
    removePriceListPricesWorkflow.runAsStep({
      input: { ids: transform({ plan }, ({ plan }) => plan.priceIdsToDelete) },
    });

    releaseLockStep({ key: lockKey });

    return new WorkflowResponse(
      transform({ plan }, ({ plan }) => ({
        created: plan.pricesToCreate.length,
        deleted: plan.priceIdsToDelete.length,
      })),
    );
  },
);
