import { Controller, Logger, UseInterceptors } from '@nestjs/common';
import { EventPayload, On } from '@app/events';
import { EventTypeGuard } from '@app/events/guards/event-type.guard';
import { USER_STREAM } from '@packages/event-contracts/streams/user.stream';
import { EventPayloadOf } from '@packages/event-contracts/types';
import { LedgerCustomerLinkRepository } from '../customer-ledger/ledger-customer-link.repository';
import { LedgerQuestionRepository } from '../../features/ledger-query/read-model/ledger-question.repository';
import { CustomerPurchaseFactsService } from './customer-purchase-facts.service';

/**
 * 영구 삭제된 회원의 구매 기록에서 회원 id 를 지우고, 그 계정이 고객 장부에 물은 질문 기록과 고객 장부의 짝을 지운다.
 * 짝을 지워 그 고객 코드를 가리키는 회원이 더 없으면 코드를 지울 코드에 적는다 — 로컬 대응표가 그걸 읽어 이름·번호를 지운다.
 * 탈퇴(UserDeleted)는 되돌릴 수 있어 건드리지 않는다.
 */
@Controller()
@UseInterceptors(EventTypeGuard)
export class UserDeletionEventsConsumer {
  private readonly logger = new Logger(UserDeletionEventsConsumer.name);

  constructor(
    private readonly facts: CustomerPurchaseFactsService,
    private readonly ledgerQuestions: LedgerQuestionRepository,
    private readonly ledgerLinks: LedgerCustomerLinkRepository,
  ) {}

  @On(USER_STREAM, 'UserPermanentDeleted')
  async onUserPermanentDeleted(
    @EventPayload() payload: EventPayloadOf<typeof USER_STREAM, 'UserPermanentDeleted'>,
  ): Promise<void> {
    if (!payload.userId) return;
    await this.facts.forgetCustomer(payload.userId);
    await this.ledgerQuestions.deleteByUser(payload.userId);
    const { forgotten } = await this.ledgerLinks.forgetMember(payload.userId);
    this.logger.log(
      `UserPermanentDeleted: purchase facts unlinked, ledger questions and ledger link deleted for ${payload.userId} (code forgotten: ${forgotten})`,
    );
  }
}
