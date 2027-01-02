import { CronOnce } from '@app/cron-once';
import { DbService, InjectTypedDb } from '@app/db';
import { Injectable } from '@nestjs/common';
import { CronExpression } from '@nestjs/schedule';
import { and, eq, lt } from 'drizzle-orm';
import { notifications, notificationTables } from '../../../database/schemas/notification-schema';
import { INTERIOR_QUOTE_EVENT_KEY } from '../handlers/interior-event.consumer';

// 신청 화면의 동의 안내에 적은 보관 기간이다. core·file-service 의 정리와 같은 값이어야 한다
const RETENTION_MONTHS = 6;

/** 견적 신청 메일의 발송 기록에는 손님 이름·전화번호가 든 본문이 남는다. */
@Injectable()
export class InteriorQuoteMailCleaner {
  constructor(@InjectTypedDb<typeof notificationTables>() private readonly db: DbService<typeof notificationTables>) {}

  @CronOnce(CronExpression.EVERY_DAY_AT_4AM, { name: 'interior-quote-mail-purge', timeZone: 'Asia/Seoul' })
  async sweep(): Promise<void> {
    const cutoff = new Date();
    cutoff.setMonth(cutoff.getMonth() - RETENTION_MONTHS);

    await this.db.db
      .delete(notifications)
      .where(and(eq(notifications.eventKey, INTERIOR_QUOTE_EVENT_KEY), lt(notifications.createdAt, cutoff)));
  }
}
