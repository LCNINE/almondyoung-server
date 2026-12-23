import { Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { ConflictError } from '@app/shared';
import { StockEventStore } from '../../core/repositories/stock-event.store';
import { DbTx, wmsSchema } from '../../schema/inventory.schema';

export const RECEIPT_EVENT_CANCEL_MESSAGE = '입고 기록은 입고 화면에서 취소해 주세요';
export const PUTAWAY_EVENT_CANCEL_MESSAGE =
  '적치 기록은 여기서 취소할 수 없어요. 적치 화면의 적치 취소로 되돌려 주세요';

@Injectable()
export class StockProjectionManager {
  constructor(
    @InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>,
    private readonly eventStore: StockEventStore,
  ) {}

  async cancelEvent(eventId: string, reason?: string, tx?: DbTx): Promise<void> {
    await this.dbService.run(async (trx) => {
      const receiptLine = await this.eventStore.findReceiptLineByEvent(eventId, trx);

      if (receiptLine) {
        throw new ConflictError(RECEIPT_EVENT_CANCEL_MESSAGE);
      }

      if (await this.eventStore.isPutawayEvent(eventId, trx)) {
        throw new ConflictError(PUTAWAY_EVENT_CANCEL_MESSAGE);
      }

      await this.eventStore.reverseEvent(eventId, reason, trx);
    }, tx);
  }
}
