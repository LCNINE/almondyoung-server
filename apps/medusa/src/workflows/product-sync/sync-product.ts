import type { AdditionalData, HttpTypes, UpdateProductWorkflowInputDTO } from '@medusajs/framework/types';
import { createWorkflow, transform, WorkflowResponse } from '@medusajs/framework/workflows-sdk';
import {
  createPriceSetsStep,
  createVariantPricingLinkStep,
  updateProductsWorkflow,
  useQueryGraphStep,
} from '@medusajs/medusa/core-flows';

export type SyncProductInput = { id: string; update: HttpTypes.AdminUpdateProduct } & AdditionalData;

/**
 * 기존 상품 하나를 보낸 내용대로 맞춘다. 중간에 실패해도 상품은 되돌아가지 않는다(updateProductsWorkflow 의 보상이
 * 실패한다) — 같은 내용을 다시 보내면 맞춰지는 것이 이 워크플로의 보장이다.
 *
 * 그래서 가격 묶음이 없는 variant 를 먼저 채운다. 지난 실행이 variant 만 만들고 가격 단계에서 멈추면 이 상태가 되는데,
 * updateProductsWorkflow 는 이런 variant 의 가격을 오류 없이 버린다.
 */
export const syncProductWorkflow = createWorkflow('sync-product', (input: SyncProductInput) => {
  const { data: products } = useQueryGraphStep({
    entity: 'product',
    fields: ['id', 'variants.id', 'variants.price_set.id'],
    filters: { id: input.id },
  });

  const unpricedVariantIds = transform({ input, products }, ({ input, products }) => {
    const sentIds = new Set((input.update.variants ?? []).flatMap((v) => ('id' in v && v.prices ? [v.id] : [])));
    const current = (products[0]?.variants ?? []) as Array<{ id: string; price_set?: { id: string } | null }>;
    return current.filter((v) => sentIds.has(v.id) && !v.price_set?.id).map((v) => v.id);
  });
  const priceSets = createPriceSetsStep(
    transform({ unpricedVariantIds }, ({ unpricedVariantIds }) => unpricedVariantIds.map(() => ({ prices: [] }))),
  );
  createVariantPricingLinkStep(
    transform({ unpricedVariantIds, priceSets }, ({ unpricedVariantIds, priceSets }) => ({
      links: unpricedVariantIds.map((variant_id, i) => ({ variant_id, price_set_id: priceSets[i].id })),
    })),
  );

  const updated = updateProductsWorkflow.runAsStep({
    input: transform({ input }, ({ input }) => ({
      selector: { id: input.id },
      update: input.update as Omit<UpdateProductWorkflowInputDTO, 'id'>,
      additional_data: input.additional_data,
    })),
  });
  return new WorkflowResponse(updated);
});
