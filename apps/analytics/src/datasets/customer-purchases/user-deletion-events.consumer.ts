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
 * 탈퇴(UserDeleted)에서는 고객 장부의 짝만 지운다 — 계정 쪽이 탈퇴 때 이름·번호를 바로 파기하므로, 대응표의 연락처도
 * 영구 삭제(탈퇴 3년 뒤)를 기다리지 않고 지워야 탈퇴한 사람에게 문자가 가지 않는다. 구매 기록과 질문 기록은 영구 삭제 때까지 둔다.
 * 짝이 없는 탈퇴 회원의 자사몰 주문은 그때부터 회원 id 고객으로 보인다. 탈퇴를 되돌리면 다음 짝짓기에서 다시 이어진다.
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

  @On(USER_STREAM, 'UserDeleted')
  async onUserDeleted(@EventPayload() payload: EventPayloadOf<typeof USER_STREAM, 'UserDeleted'>): Promise<void> {
    if (!payload.userId) return;
    const { forgotten } = await this.ledgerLinks.forgetMember(payload.userId);
    this.logger.log(`UserDeleted: ledger link deleted for ${payload.userId} (code forgotten: ${forgotten})`);
  }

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
