import { Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { ConflictError } from '@app/shared';
import { StockEventStore, type StockEventOwner } from '../../core/repositories/stock-event.store';
import { DbTx, wmsSchema } from '../../schema/inventory.schema';

export const RECEIPT_EVENT_CANCEL_MESSAGE = '입고 기록은 입고 화면에서 취소해 주세요';
export const PUTAWAY_EVENT_CANCEL_MESSAGE =
  '적치 기록은 여기서 취소할 수 없어요. 적치 화면의 적치 취소로 되돌려 주세요';
export const CORRECTION_EVENT_CANCEL_MESSAGE = '고친 기록은 따로 취소할 수 없어요. 원래 기록에서 바꿔 주세요';

const OWNED_EVENT_CANCEL_MESSAGE: Record<StockEventOwner, string> = {
  correction: CORRECTION_EVENT_CANCEL_MESSAGE,
  receipt: RECEIPT_EVENT_CANCEL_MESSAGE,
  putaway: PUTAWAY_EVENT_CANCEL_MESSAGE,
};

@Injectable()
export class StockProjectionManager {
  constructor(
    @InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>,
    private readonly eventStore: StockEventStore,
  ) {}

  async cancelEvent(eventId: string, reason?: string, tx?: DbTx): Promise<void> {
    await this.dbService.run(async (trx) => {
      const owner = await this.eventStore.findEventOwner(eventId, trx);

      if (owner) {
        throw new ConflictError(OWNED_EVENT_CANCEL_MESSAGE[owner]);
      }

      await this.eventStore.reverseEvent(eventId, reason, trx);
    }, tx);
  }
}
