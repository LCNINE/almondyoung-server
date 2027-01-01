import { CronOnce } from '@app/cron-once';
import { DbService, InjectDb } from '@app/db';
import { Injectable } from '@nestjs/common';
import { CronExpression } from '@nestjs/schedule';
import { lt } from 'drizzle-orm';
import { type PimSchema, pimSchema } from '../../schema/catalog.schema';

// 신청 화면의 동의 안내에 적은 보관 기간이다. file-service·notification 의 정리와 같은 값이어야 한다
const RETENTION_MONTHS = 6;

@Injectable()
export class InteriorQuoteCleaner {
  constructor(@InjectDb() private readonly db: DbService<PimSchema>) {}

  @CronOnce(CronExpression.EVERY_DAY_AT_4AM, { name: 'interior-quote-purge', timeZone: 'Asia/Seoul' })
  async sweep(): Promise<void> {
    const cutoff = new Date();
    cutoff.setMonth(cutoff.getMonth() - RETENTION_MONTHS);

    await this.db.db
      .delete(pimSchema.interiorQuoteRequests)
      .where(lt(pimSchema.interiorQuoteRequests.createdAt, cutoff));
  }
}
