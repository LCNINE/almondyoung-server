import { Injectable } from '@nestjs/common';
import { count, inArray } from 'drizzle-orm';
import { DbService, InjectTypedDb } from '@app/db';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { ProductMatchingService } from '../../product-matching/services/product-matching.service';

export type OrderStepRemaining = {
  matching: number;
  outboundBatches: number;
};

const OPEN_BATCH_STATUSES = ['created', 'picking'] as const;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

export const kstDateKey = (now: Date): string => new Date(now.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10);

@Injectable()
export class OrderStepsReader {
  constructor(
    @InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>,
    private readonly productMatching: ProductMatchingService,
  ) {}

  // 자동매칭 화면 첫 조회와 같은 조건이다: 오늘 주문, 재고 연결 안 된 상품
  async remaining(now: Date, tx?: DbTx): Promise<OrderStepRemaining> {
    const today = kstDateKey(now);

    return this.dbService.run(async (trx) => {
      const matching = await this.productMatching.countOrderLineGroups(
        { excludeMatched: true, startDate: today, endDate: today },
        trx,
      );
      const [{ openBatches }] = await trx
        .select({ openBatches: count() })
        .from(wmsTables.outboundBatches)
        .where(inArray(wmsTables.outboundBatches.status, [...OPEN_BATCH_STATUSES]));

      return { matching, outboundBatches: openBatches };
    }, tx);
  }
}
