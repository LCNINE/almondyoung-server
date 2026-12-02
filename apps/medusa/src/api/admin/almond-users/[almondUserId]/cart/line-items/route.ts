import { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http';
import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils';
import { addToCartWorkflow, createCartWorkflow } from '@medusajs/medusa/core-flows';
import {
  CART_KIND_SHOPPING,
  CustomerCartRow,
  selectCustomerCart,
} from '../../../../../store/customers/me/cart/select-customer-cart';
import { AddLineItemsBody } from './validators';

/**
 * POST /admin/almond-users/:almondUserId/cart/line-items
 *
 * 다뷰(clip) 워크플로우가 원장(아몬드영 회원)의 장바구니에 상품을 담는다. 서버 간 호출이라
 * 시크릿 API 키로 인증한다(/admin/* POST 미들웨어의 api-key).
 * 담을 카트는 스토어 "내 장바구니"와 같은 규칙(selectCustomerCart)으로 고른다 — 결제용·배송비
 * 미리보기 카트에 담으면 고객 화면에 보이지 않는다. 고를 카트가 없으면 쇼핑 카트를 새로 만든다.
 */
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const parsed = AddLineItemsBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Invalid body', issues: parsed.error.issues });
  }

  const { almondUserId } = req.params;
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY);

  const { data: customers } = await query.graph({
    entity: 'customer',
    fields: ['id', 'email'],
    filters: { metadata: { almond_user_id: almondUserId } },
  });
  const customer = customers[0];
  if (!customer) {
    return res.status(404).json({ message: 'Customer not found for almond user' });
  }

  const { data: carts } = await query.graph({
    entity: 'cart',
    fields: ['id', 'completed_at', 'updated_at', 'metadata', 'items.id', 'items.variant_id', 'items.quantity', 'items.metadata', 'items.created_at'],
    filters: { customer_id: customer.id },
  });

  let cartId = selectCustomerCart(carts as CustomerCartRow[]).target?.id ?? null;

  if (!cartId) {
    const { data: regions } = await query.graph({
      entity: 'region',
      fields: ['id'],
      filters: { currency_code: 'krw' },
    });
    if (!regions[0]) {
      return res.status(409).json({ message: 'KRW region not found; cannot create a cart' });
    }
    const storeModule = req.scope.resolve(Modules.STORE);
    const [store] = await storeModule.listStores({}, { select: ['id', 'default_sales_channel_id'] });

    const { result } = await createCartWorkflow(req.scope).run({
      input: {
        customer_id: customer.id,
        email: customer.email ?? undefined,
        region_id: regions[0].id,
        sales_channel_id: store?.default_sales_channel_id ?? undefined,
        metadata: { cart_kind: CART_KIND_SHOPPING },
      },
    });
    cartId = result.id;
  }

  await addToCartWorkflow(req.scope).run({
    input: { cart_id: cartId, items: parsed.data.items },
  });

  const variantIds = parsed.data.items.map((i) => i.variant_id);
  const { data: variants } = await query.graph({
    entity: 'product_variant',
    fields: ['id', 'title', 'product.title'],
    filters: { id: variantIds },
  });
  const titleOf = new Map(
    variants.map((v: any) => [v.id, v.product?.title && v.title && v.title !== 'Default' ? `${v.product.title} / ${v.title}` : v.product?.title ?? v.title]),
  );

  return res.status(200).json({
    cart_id: cartId,
    items: parsed.data.items.map((i) => ({ ...i, title: titleOf.get(i.variant_id) ?? i.variant_id })),
  });
}
