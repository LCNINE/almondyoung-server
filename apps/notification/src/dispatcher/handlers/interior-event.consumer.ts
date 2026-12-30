import { Controller, UseInterceptors } from '@nestjs/common';
import { EventEnvelope, EventPayload, On, RetryPolicy } from '@app/events';
import { EventTypeGuard } from '@app/events/guards/event-type.guard';
import { INTERIOR_STREAM } from '@packages/event-contracts/streams/interior.stream';
import { EnvelopeOf, EventPayloadOf } from '@packages/event-contracts/types';
import { Channel, NotificationCategory } from '../../shared/enums';
import { NotificationDispatcherService } from '../services/notification-dispatcher.service';
import { eventNoticeKey } from './event-notice-key';
import { interiorQuoteEmail } from './interior-quote-email';

export const INTERIOR_QUOTE_EVENT_KEY = 'INTERIOR_QUOTE_REQUESTED';

@Controller()
@UseInterceptors(EventTypeGuard)
@RetryPolicy({ maxRetries: 0 })
export class InteriorEventConsumer {
  constructor(private readonly dispatcher: NotificationDispatcherService) {}

  // 받는 사람은 고객이 아니라 시공사 담당자다. userId 를 연락처로 두어 고객의 알림 내역에 섞이지 않는다
  @On(INTERIOR_STREAM, 'InteriorQuoteRequested')
  async onInteriorQuoteRequested(
    @EventEnvelope() envelope: EnvelopeOf<typeof INTERIOR_STREAM, 'InteriorQuoteRequested'>,
    @EventPayload() payload: EventPayloadOf<typeof INTERIOR_STREAM, 'InteriorQuoteRequested'>,
  ) {
    const recipient = `interior-contact:${payload.contactId}`;

    await this.dispatcher.send({
      userId: recipient,
      channels: [Channel.EMAIL],
      category: NotificationCategory.CUSTOMER_SERVICE,
      eventKey: INTERIOR_QUOTE_EVENT_KEY,
      content: { EMAIL: interiorQuoteEmail(payload, process.env.STOREFRONT_URL ?? 'https://almondyoung.com') },
      payload: { requestId: payload.requestId, email: payload.recipientEmail },
      correlationId: envelope.correlationId,
      idempotencyKey: eventNoticeKey(envelope.messageId, INTERIOR_QUOTE_EVENT_KEY, recipient),
    });
  }
}
