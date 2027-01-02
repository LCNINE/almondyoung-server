import { ContainerRegistrationKeys } from '@medusajs/framework/utils';

// 고객이 없는 카트로는 결제를 시작하지 못하게 한다.
// 로그인이 풀린 채 만든 카트도 wallet 은 따로 로그인돼 있어 결제가 통과했고, 주문이 아무 계정에도
// 붙지 않아 주문내역·디지털 다운로드에 나오지 않았다. 주문 생성(complete) 단계에서 막으면 이미
// 출금된 뒤라 결제 세션을 만드는 이 단계에서 막는다.
export const requireCartCustomerMiddleware = async (req: any, res: any, next: any) => {
  const paymentCollectionId = req.params?.id as string | undefined;

  if (!paymentCollectionId) return next();

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY);
  const { data } = await query.graph({
    entity: 'payment_collection',
    fields: ['id', 'cart.id', 'cart.customer_id'],
    filters: { id: paymentCollectionId },
  });

  const cart = data?.[0]?.cart;

  if (cart && !cart.customer_id) {
    return res.status(401).json({
      message: '로그인이 풀렸어요. 다시 로그인한 뒤 결제해 주세요.',
      code: 'CART_CUSTOMER_REQUIRED',
    });
  }

  return next();
};
