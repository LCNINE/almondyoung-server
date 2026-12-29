import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { DbService, InjectTypedDb } from '@app/db';
import { ConflictError } from '@app/shared';
import { StockEventStore, type StockEventOwner } from '../../core/repositories/stock-event.store';
import { InventoryCommandService } from '../../core/services/inventory-command.service';
import { readStockEventSnapshots, withStockEventEdits } from '../../core/services/stock-event-edits';
import { DbTx, wmsSchema, wmsTables } from '../../schema/inventory.schema';
import type { CancelStockEventDto } from '../dto/stock-event-list.dto';

export const RECEIPT_EVENT_CANCEL_MESSAGE = '입고 기록은 입고 화면에서 취소해 주세요';
export const PUTAWAY_EVENT_CANCEL_MESSAGE =
  '적치 기록은 여기서 취소할 수 없어요. 적치 화면의 적치 취소로 되돌려 주세요';
export const CORRECTION_EVENT_CANCEL_MESSAGE = '고친 기록은 따로 취소할 수 없어요. 원래 기록에서 바꿔 주세요';
export const REVERSAL_EVENT_CANCEL_MESSAGE = '취소하면서 생긴 기록은 다시 취소할 수 없어요';
export const NOTHING_LEFT_CANCEL_MESSAGE = '이미 취소한 기록이에요. 목록을 새로 불러와 주세요';

const OWNED_EVENT_CANCEL_MESSAGE: Record<StockEventOwner, string> = {
  correction: CORRECTION_EVENT_CANCEL_MESSAGE,
  receipt: RECEIPT_EVENT_CANCEL_MESSAGE,
  putaway: PUTAWAY_EVENT_CANCEL_MESSAGE,
  reversal: REVERSAL_EVENT_CANCEL_MESSAGE,
};

type EventSides = Pick<
  typeof wmsTables.stockEvents.$inferSelect,
  'skuId' | 'fromWarehouseId' | 'fromLocationId' | 'toWarehouseId' | 'toLocationId'
>;

@Injectable()
export class StockProjectionManager {
  constructor(
    @InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>,
    private readonly eventStore: StockEventStore,
    private readonly command: InventoryCommandService,
  ) {}

  async cancelEvent(
    eventId: string,
    { reason, lastEditId }: CancelStockEventDto = {},
    actorId?: string,
    tx?: DbTx,
  ): Promise<void> {
    await this.dbService.run(
      (trx) =>
        withStockEventEdits(trx, { eventIds: [eventId], work: '선택 취소', actorId, lastEditId }, async () => {
          const owner = await this.eventStore.findEventOwner(eventId, trx);

          if (owner) {
            throw new ConflictError(OWNED_EVENT_CANCEL_MESSAGE[owner]);
          }

          const corrected = await this.findCorrectedEvent(eventId, trx);

          if (corrected) {
            await this.cancelRemaining(eventId, corrected, reason, trx);
          } else {
            await this.eventStore.reverseEvent(eventId, reason, trx);
          }
        }),
      tx,
    );
  }

  private async findCorrectedEvent(eventId: string, tx: DbTx): Promise<EventSides | undefined> {
    const events = wmsTables.stockEvents;
    const corrections = alias(events, 'corrections');
    const [corrected] = await tx
      .select({
        skuId: events.skuId,
        fromWarehouseId: events.fromWarehouseId,
        fromLocationId: events.fromLocationId,
        toWarehouseId: events.toWarehouseId,
        toLocationId: events.toLocationId,
      })
      .from(events)
      .innerJoin(corrections, eq(corrections.correctsEventId, events.id))
      .where(eq(events.id, eventId))
      .limit(1);

    return corrected;
  }

  /** 역분개는 처음 수량을 되돌리므로, 고친 기록은 남은 수량만큼 반대로 조정한다. */
  private async cancelRemaining(
    eventId: string,
    event: EventSides,
    reason: string | undefined,
    tx: DbTx,
  ): Promise<void> {
    const [snapshot] = await readStockEventSnapshots(tx, [eventId]);

    if (!snapshot || snapshot.quantity <= 0) {
      throw new ConflictError(NOTHING_LEFT_CANCEL_MESSAGE);
    }

    const adjustment = {
      skuId: event.skuId,
      quantity: snapshot.quantity,
      reason: reason?.trim() || '선택 취소',
      correctsEventId: eventId,
    };

    if (event.toWarehouseId && !event.fromWarehouseId) {
      await this.command.adjustDown(
        { ...adjustment, warehouseId: event.toWarehouseId, locationId: event.toLocationId },
        tx,
      );
    } else if (event.fromWarehouseId && !event.toWarehouseId) {
      await this.command.adjustUp(
        { ...adjustment, warehouseId: event.fromWarehouseId, locationId: event.fromLocationId },
        tx,
      );
    } else {
      throw new Error(`corrected stock event ${eventId} is not a one-sided adjustment`);
    }
  }
}
