import { ContainerRegistrationKeys } from '@medusajs/framework/utils';
import type { SubscriberArgs, SubscriberConfig } from '@medusajs/medusa';
import { PURCHASE_LIMIT_MODULE } from '../modules/purchase-limit';
import type PurchaseLimitModuleService from '../modules/purchase-limit/service';
import { readOrderIdentity, readOriginalLines } from '../workflows/purchase-limit/read-order-facts';

export default async function handlePurchaseLimitOrder({ event, container }: SubscriberArgs<{ id: string }>) {
  const orderId = event.data.id;
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER);
  const order = await readOrderIdentity(orderId, container);
  if (order.kind === 'excluded') return;
  if (order.kind !== 'eligible') {
    logger.warn(`[purchase-limit] Review ${event.name} order=${orderId}: ${order.reason}`);
    return;
  }

  // 지연·역순 이벤트도 현재 주문 상태로 처리한다. 부분 취소나 환불로 선점 원수량을 다시 계산하지 않는다.
  const ledger = container.resolve<PurchaseLimitModuleService>(PURCHASE_LIMIT_MODULE);
  // 주문에 이미 연결된 원장은 이후 상품이 삭제되어도 전체 취소할 수 있다.
  let result = order.facts.canceledAt ? await ledger.releaseOrder(order.facts) : undefined;
  if (!result || result === 'conflict') {
    // 집행 OFF 중 과거 실행의 선점만 남을 수 있다. 확정과 취소 모두 최초 품목과 수량이 맞아야 연결한다.
    const original = await readOriginalLines(order.facts, container);
    if (original.kind === 'excluded' && !result) return;
    if (original.kind !== 'eligible') {
      logger.warn(`[purchase-limit] Review ${event.name} order=${orderId}: ${original.reason}`);
      return;
    }
    result = order.facts.canceledAt
      ? await ledger.releaseOrder(original.facts)
      : await ledger.confirmOrder(original.facts);
  }
  if (result === 'missing' || result === 'conflict') {
    logger.warn(`[purchase-limit] Reconcile ${event.name} order=${orderId}: ${result}`);
  }
}

export const config: SubscriberConfig = {
  event: ['order.placed', 'order.canceled'],
  context: { subscriberId: 'purchase-limit-order' },
};
