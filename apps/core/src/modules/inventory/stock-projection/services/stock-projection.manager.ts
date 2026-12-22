import { Injectable } from '@nestjs/common';
import { ConflictError } from '@app/shared';
import { StockEventStore } from '../../core/repositories/stock-event.store';

export const RECEIPT_EVENT_CANCEL_MESSAGE = '입고 기록은 입고 화면에서 취소해 주세요';

@Injectable()
export class StockProjectionManager {
  constructor(private readonly eventStore: StockEventStore) {}

  async cancelEvent(eventId: string, reason?: string): Promise<void> {
    const receiptLine = await this.eventStore.findReceiptLineByEvent(eventId);

    if (receiptLine) {
      throw new ConflictError(RECEIPT_EVENT_CANCEL_MESSAGE);
    }

    await this.eventStore.reverseEvent(eventId, reason);
  }
}
