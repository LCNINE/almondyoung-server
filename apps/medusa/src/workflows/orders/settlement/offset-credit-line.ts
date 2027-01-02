import type { MedusaContainer } from '@medusajs/framework/types';
import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils';
import { createOrderCreditLinesWorkflow } from '@medusajs/medusa/core-flows';

import { describeError } from '../../../utils/describe-error';
import { toNumber } from '../partial-cancel/amount';
import { loadOrderView } from './load-order-view';

/**
 * 상계한 몫을 음수 크레딧 라인으로 적는다 — 외부 환불이 남긴 «+X 금액 조정»을 «품목 값»으로 다시 분류한다.
 * 같은 reference·referenceId 라인이 이미 있으면 건너뛴다(환불 실패 뒤 재시도). 0 이하면 아무것도 하지 않는다.
 * 부분취소(reference 'partial-cancel', 요청 id)와 반품 정산(reference 'return-offset', 요청 id)이 쓴다.
 */
export async function offsetCreditLine(
  container: MedusaContainer,
  input: { orderId: string; reference: string; referenceId: string; amount: number },
): Promise<void> {
  const { orderId, reference, referenceId, amount } = input;
  if (amount <= 0) return;
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER);
  const orderModule = container.resolve(Modules.ORDER);
  const order = await orderModule.retrieveOrder(orderId, { select: ['id'], relations: ['credit_lines'] });
  const lines = order.credit_lines ?? [];
  const exists = lines.some((l) => l.reference === reference && l.reference_id === referenceId);
  if (exists) return;
  // 상계는 앞선 양수 라인(외부 환불)을 다시 분류하는 것이라 그 합을 넘지 않아야 한다. 넘으면 Medusa 2.24 부터는
  // 넘는 몫도 차액을 그만큼 움직인다(전에는 합이 0 이하면 0 으로 잘려 움직이지 않았다). 동작은 바꾸지 않고 보이게만 한다.
  const creditSum = lines.reduce((s, l) => s + toNumber(l.amount), 0);
  if (amount > creditSum) {
    logger.warn(
      `${reference} 상계가 크레딧 라인 합보다 큽니다 — 넘는 몫만큼 주문 차액이 더 움직입니다: ` +
        `orderId=${orderId} requestId=${referenceId} applied=${amount} creditSum=${creditSum}`,
    );
  }
  try {
    await createOrderCreditLinesWorkflow(container).run({
      input: { id: orderId, credit_lines: [{ amount: -amount, reference, reference_id: referenceId }] },
    });
  } catch (error) {
    // 부분취소 스펙 §8-4: 상계가 막히면 재시도마다 같은 자리에서 멈춘다 — 무엇을 넣으려다 어떤 차액에 막혔는지 남긴다
    const pending = await loadOrderView(container, orderId).then(
      (o) => (o ? String(o.pendingDifference) : 'unknown'),
      () => 'unknown',
    );
    logger.error(
      `${reference} 상계 크레딧 라인을 넣지 못했습니다: orderId=${orderId} requestId=${referenceId} applied=${amount} ` +
        `pendingDifference=${pending} — ${describeError(error)}`,
    );
    throw error;
  }
}
