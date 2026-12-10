import { Controller, Logger, UseInterceptors } from '@nestjs/common';
import { EventPayload, On } from '@app/events';
import { EventTypeGuard } from '@app/events/guards/event-type.guard';
import { PAYMENT_STREAM } from '@packages/event-contracts/streams/payment.stream';
import { EventPayloadOf } from '@packages/event-contracts/types';
import { CustomerPurchaseFactsService } from './customer-purchase-facts.service';

/**
 * 환불의 정본은 wallet 이다. 부분 취소·품절 환불은 주문 이벤트(OrderRefundCreated)로 다 오지 않으므로
 * 고객 구매 지표의 환불은 이 이벤트만 쓴다.
 */
@Controller()
@UseInterceptors(EventTypeGuard)
export class WalletRefundEventsConsumer {
  private readonly logger = new Logger(WalletRefundEventsConsumer.name);

  constructor(private readonly facts: CustomerPurchaseFactsService) {}

  @On(PAYMENT_STREAM, 'gateway.refund.succeeded')
  async onRefundSucceeded(
    @EventPayload() payload: EventPayloadOf<typeof PAYMENT_STREAM, 'gateway.refund.succeeded'>,
  ): Promise<void> {
    await this.facts.recordRefund({
      refundId: payload.refundId,
      intentId: payload.intentId,
      userId: payload.userId,
      amount: payload.amount,
      status: payload.status,
      occurredAt: new Date(payload.occurredAt),
    });
    this.logger.log(`gateway.refund.succeeded recorded: ${payload.refundId}`);
  }
}
