import { Controller, Logger, UseInterceptors } from '@nestjs/common';
import { EventPayload, On } from '@app/events';
import { EventTypeGuard } from '@app/events/guards/event-type.guard';
import { USER_STREAM } from '@packages/event-contracts/streams/user.stream';
import { EventPayloadOf } from '@packages/event-contracts/types';
import { LedgerQuestionRepository } from '../../features/ledger-query/read-model/ledger-question.repository';
import { CustomerPurchaseFactsService } from './customer-purchase-facts.service';

/**
 * 영구 삭제된 회원의 구매 기록에서 회원 id 를 지우고, 그 계정이 고객 장부에 물은 질문 기록을 지운다.
 * 탈퇴(UserDeleted)는 되돌릴 수 있어 건드리지 않는다.
 */
@Controller()
@UseInterceptors(EventTypeGuard)
export class UserDeletionEventsConsumer {
  private readonly logger = new Logger(UserDeletionEventsConsumer.name);

  constructor(
    private readonly facts: CustomerPurchaseFactsService,
    private readonly ledgerQuestions: LedgerQuestionRepository,
  ) {}

  @On(USER_STREAM, 'UserPermanentDeleted')
  async onUserPermanentDeleted(
    @EventPayload() payload: EventPayloadOf<typeof USER_STREAM, 'UserPermanentDeleted'>,
  ): Promise<void> {
    if (!payload.userId) return;
    await this.facts.forgetCustomer(payload.userId);
    await this.ledgerQuestions.deleteByUser(payload.userId);
    this.logger.log(`UserPermanentDeleted: purchase facts unlinked and ledger questions deleted for ${payload.userId}`);
  }
}
