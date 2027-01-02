import type { AdditionalData, HttpTypes, UpdateProductWorkflowInputDTO } from '@medusajs/framework/types';
import { createWorkflow, transform, when, WorkflowResponse } from '@medusajs/framework/workflows-sdk';
import {
  createAndLinkProductOptionsToProductWorkflow,
  createPriceSetsStep,
  createVariantPricingLinkStep,
  deleteProductOptionValuesWorkflow,
  setProductProductOptionsWorkflow,
  updateProductsWorkflow,
  useQueryGraphStep,
} from '@medusajs/medusa/core-flows';

export type SyncProductOption = { title: string; values: string[] };
/** 기본 상품 수정 본문에서 옵션만 «이름과 값 전체»로 받는다. 옵션 id 는 이 워크플로가 이름으로 찾는다. */
export type SyncProductUpdate = Omit<HttpTypes.AdminUpdateProduct, 'options' | 'option_ids'> & {
  options?: SyncProductOption[];
};
export type SyncProductInput = { id: string; update: SyncProductUpdate } & AdditionalData;

type CurrentOption = {
  id: string;
  title: string;
  is_exclusive: boolean;
  values?: Array<{ id: string; value: string }>;
};
type CurrentProduct = {
  variants?: Array<{ id: string; price_set?: { id: string } | null }>;
  options?: CurrentOption[];
};

/**
 * 기존 상품 하나를 보낸 내용대로 맞춘다. 중간에 실패해도 상품은 되돌아가지 않는다(updateProductsWorkflow 의 보상이
 * 실패한다) — 같은 내용을 다시 보내면 맞춰지는 것이 이 워크플로의 보장이다. 그래서 단계마다 «지금 상태»를 읽고 모자란 것만 채운다.
 *
 * 1. 가격 묶음이 없는 variant 를 채운다. 지난 실행이 variant 만 만들고 가격 단계에서 멈추면 이 상태가 되는데,
 *    updateProductsWorkflow 는 이런 variant 의 가격을 오류 없이 버린다.
 * 2. 옵션을 이름으로 맞춘다. 없는 옵션은 이 상품 전용(`is_exclusive`)으로 만들어 잇고, 있는 옵션에는 새 값을 더한다.
 *    만들면서 바로 잇는 이유: 잇지 않은 전용 옵션은 다음 실행이 이름으로 찾지 못해 또 만든다.
 * 3. updateProductsWorkflow 에 `option_ids` 를 넘긴다. Medusa 는 variant 를 고친 뒤에 목록에 없는 옵션을 떼고,
 *    어느 상품에도 안 달린 전용 옵션을 지운다.
 * 4. 남은 옵션에서 안 쓰는 값을 떼고 지운다. variant 가 옮겨 간 뒤라야 뗄 수 있어서 마지막이다.
 */
export const syncProductWorkflow = createWorkflow('sync-product', (input: SyncProductInput) => {
  const { data: products } = useQueryGraphStep({
    entity: 'product',
    fields: [
      'id',
      'variants.id',
      'variants.price_set.id',
      'options.id',
      'options.title',
      'options.is_exclusive',
    ],
    filters: { id: input.id },
  });

  const unpricedVariantIds = transform({ input, products }, ({ input, products }) => {
    const sentIds = new Set((input.update.variants ?? []).flatMap((v) => ('id' in v && v.prices ? [v.id] : [])));
    const current = (products[0] as CurrentProduct | undefined)?.variants ?? [];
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

  const optionChanges = transform({ input, products }, ({ input, products }) => {
    const wanted = input.update.options;
    if (!wanted) return null;
    const current = new Map(((products[0] as CurrentProduct | undefined)?.options ?? []).map((o) => [o.title, o]));
    return {
      product_id: input.id,
      add: wanted
        .filter((o) => !current.has(o.title))
        .map((o) => ({ title: o.title, values: o.values, is_exclusive: true })),
      // 이미 있는 값은 Medusa 가 이름으로 찾아 건너뛴다
      update: wanted.flatMap((o) => {
        const existing = current.get(o.title);
        return existing ? [{ product_option_id: existing.id, add: o.values.map((value) => ({ value })) }] : [];
      }),
    };
  });
  when('sync-product-has-option-changes', { optionChanges }, ({ optionChanges }) => !!optionChanges).then(() => {
    createAndLinkProductOptionsToProductWorkflow.runAsStep({
      input: transform({ optionChanges }, ({ optionChanges }) => optionChanges!),
    });
  });

  const { data: linked } = useQueryGraphStep({
    entity: 'product',
    fields: ['id', 'options.id', 'options.title'],
    filters: { id: input.id },
  }).config({ name: 'sync-product-linked-options' });

  const updated = updateProductsWorkflow.runAsStep({
    input: transform({ input, linked }, ({ input, linked }) => {
      const { options, ...rest } = input.update;
      const idByTitle = new Map(
        ((linked[0] as CurrentProduct | undefined)?.options ?? []).map((o) => [o.title, o.id] as const),
      );
      return {
        selector: { id: input.id },
        update: {
          ...rest,
          ...(options ? { option_ids: options.flatMap((o) => idByTitle.get(o.title) ?? []) } : {}),
        } as Omit<UpdateProductWorkflowInputDTO, 'id'>,
        additional_data: input.additional_data,
      };
    }),
  });

  const { data: keptOptions } = useQueryGraphStep({
    entity: 'product_option',
    fields: ['id', 'title', 'is_exclusive', 'values.id', 'values.value'],
    filters: {
      id: transform({ input, linked }, ({ input, linked }) => {
        const titles = new Set((input.update.options ?? []).map((o) => o.title));
        const options = (linked[0] as CurrentProduct | undefined)?.options ?? [];
        return options.filter((o) => titles.has(o.title)).map((o) => o.id);
      }),
    },
  }).config({ name: 'sync-product-kept-options' });

  // 여러 상품이 함께 쓰는 옵션(전용이 아닌 것)의 값은 건드리지 않는다
  const unused = transform({ input, keptOptions, updated }, ({ input, keptOptions }) => {
    const wanted = new Map((input.update.options ?? []).map((o) => [o.title, new Set(o.values)]));
    return (keptOptions as CurrentOption[])
      .filter((o) => o.is_exclusive)
      .map((o) => ({
        product_option_id: o.id,
        remove: (o.values ?? []).filter((v) => !wanted.get(o.title)?.has(v.value)).map((v) => v.id),
      }))
      .filter((o) => o.remove.length > 0);
  });
  when('sync-product-has-unused-values', { unused }, ({ unused }) => unused.length > 0).then(() => {
    // 위에서 쓴 createAndLink… 와 같은 일을 하는 안쪽 워크플로다. 한 워크플로를 두 번 단계로 쓰면 단계 이름이 겹친다.
    setProductProductOptionsWorkflow.runAsStep({
      input: transform({ input, unused }, ({ input, unused }) => ({ product_id: input.id, update: unused })),
    });
    deleteProductOptionValuesWorkflow.runAsStep({
      input: transform({ unused }, ({ unused }) => ({ ids: unused.flatMap((o) => o.remove) })),
    });
  });

  return new WorkflowResponse(updated);
});
