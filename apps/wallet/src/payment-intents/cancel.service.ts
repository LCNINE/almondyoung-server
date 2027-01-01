import { Injectable } from '@nestjs/common';
import { DbService } from '@app/db';
import { eq } from 'drizzle-orm';
import type { OrderRejectionReason } from '@packages/event-contracts/streams';
import { ChargesService } from '../charges/charges.service';
import { PaymentIntent } from '../types';
import { WalletSchema, paymentIntents } from '../schema';
import { StateTransitionService } from '../domain/state-transition/state-transition.service';
import { ChargeReleaseService } from './charge-release.service';
import { GatewayEventType, buildPaymentIntentEventPayload } from '../messaging/gateway-event.builder';
import { customerName, notifyEmail, subscriberRouting, withOrderRejection } from './intent-metadata';

@Injectable()
export class CancelService {
  constructor(
    private readonly chargeReleaseService: ChargeReleaseService,
    private readonly stateTransitionService: StateTransitionService,
    private readonly chargesService: ChargesService,
    private readonly dbService: DbService<WalletSchema>,
  ) {}

  async cancel(intent: PaymentIntent, correlationId: string, orderRejection?: OrderRejectionReason): Promise<void> {
    // 계좌를 닫으면 charge 가 CANCELED 가 되어 다시 찾을 수 없다 — 고객에게 «이 계좌로 입금하지 말라»고 알릴 값을 먼저 읽는다.
    const rejection = orderRejection ? await this.rejectionNotice(intent, orderRejection) : undefined;

    // 1. Release all provider-side holds/authorizations backing this intent's charges
    //    (active AUTHORIZE charge → CANCELED, SUCCEEDED AUTHORIZE charges → provider cancel).
    await this.chargeReleaseService.releaseIntentCharges(intent, correlationId);

    // 2. Transition intent → CANCELED + outbox event
    const now = new Date().toISOString();
    const context = {
      correlationId,
      ...(orderRejection
        ? { triggeredByType: 'SYSTEM' as const, reasonCode: 'ORDER_REJECTED', reasonMessage: orderRejection }
        : { triggeredByType: 'USER' as const, reasonCode: 'USER_CANCELED' }),
      outboxEvent: {
        eventType: GatewayEventType.INTENT_CANCELED,
        aggregateId: intent.id,
        payload: buildPaymentIntentEventPayload({
          intentId: intent.id,
          userId: intent.userId ?? '',
          status: 'CANCELED',
          payableAmount: intent.payableAmount,
          currency: intent.currency,
          occurredAt: now,
          // 구독 청구 intent 취소 시 membership 이 계약을 라우팅해 billingInProgress 를 해제하도록 실어준다(Finding 2).
          extra: { ...subscriberRouting(intent.metadata), ...rejection },
        }),
      },
    };
    if (!orderRejection) {
      await this.stateTransitionService.transitionIntent(intent.id, 'CANCELED', context);
      return;
    }

    await this.dbService.db.transaction(async (tx) => {
      await tx
        .update(paymentIntents)
        .set({ metadata: withOrderRejection(intent.metadata, orderRejection) })
        .where(eq(paymentIntents.id, intent.id));
      await this.stateTransitionService.transitionIntent(intent.id, 'CANCELED', context, undefined, tx);
    });
  }

  private async rejectionNotice(
    intent: PaymentIntent,
    orderRejection: OrderRejectionReason,
  ): Promise<Record<string, unknown>> {
    const charge = await this.chargesService.findActiveByIntentAndOperation(intent.id, 'AUTHORIZE');
    const account = charge?.responsePayload?.nextAction as { bankName?: string; accountNumber?: string } | undefined;
    const email = notifyEmail(intent.metadata);
    const name = customerName(intent.metadata);
    return {
      orderRejection,
      ...(account?.accountNumber ? { bankName: account.bankName, accountNumber: account.accountNumber } : {}),
      ...(email ? { email } : {}),
      ...(name ? { customerName: name } : {}),
    };
  }
}
