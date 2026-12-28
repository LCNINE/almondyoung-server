import { updateLineItemInCartWorkflow } from '@medusajs/medusa/core-flows';
import { MedusaError, Modules } from '@medusajs/framework/utils';
import type { ICartModuleService, IProductModuleService } from '@medusajs/framework/types';
import { assertCartPurchaseLimits } from './purchase-limit';

/**
 * 웰컴 멤버십 상품 수량 변경 서버 검증 훅
 *
 * 장바구니 수량 변경 시:
 * 1. 변경되는 line item이 웰컴 멤버십 상품인지 확인 (product tag: "welcome-membership")
 * 2. 수량이 1 초과이면 에러 반환
 */
const WELCOME_MEMBERSHIP_TAG = 'welcome-membership';

updateLineItemInCartWorkflow.hooks.validate(async ({ input, cart }, { container }) => {
  const newQuantity = input.update?.quantity;
  if (newQuantity == null) return;

  if (Number(newQuantity) > 1) {
    let variantId = cart.items?.find((item: any) => item.id === input.item_id)?.variant_id;

    if (!variantId) {
      const cartModule = container.resolve<ICartModuleService>(Modules.CART);
      const fetchedItem = await cartModule.retrieveLineItem(input.item_id, { select: ['variant_id'] });
      variantId = fetchedItem?.variant_id;
    }

    if (variantId) {
      await checkVariantTag(variantId, container);
    }
  }

  await assertCartPurchaseLimits(
    { kind: 'replace', cartId: input.cart_id, itemId: input.item_id, quantity: newQuantity },
    container,
  );
});

async function checkVariantTag(variantId: string, container: any): Promise<void> {
  const productModule = container.resolve(Modules.PRODUCT) as IProductModuleService;
  const variants = await productModule.listProductVariants(
    { id: [variantId] },
    { relations: ['product', 'product.tags'] },
  );

  const isWelcomeMembership = variants.some((variant) => {
    const tags: Array<{ value: string }> = (variant as any).product?.tags ?? [];
    return tags.some((tag) => tag.value === WELCOME_MEMBERSHIP_TAG);
  });

  if (isWelcomeMembership) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, '웰컴 멤버십 상품은 1인당 1개 구매 가능합니다.');
  }
}
