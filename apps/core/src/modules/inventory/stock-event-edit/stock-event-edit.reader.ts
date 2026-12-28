import { ConflictException, Injectable } from '@nestjs/common';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { DbService, InjectTypedDb } from '@app/db';
import { NotFoundError } from '@app/shared';
import { BatchControlledStockGuard } from '../core/services/batch-controlled-stock.guard';
import { InboundReservationRelease } from '../inbound/kernel/inbound-reservation-release.port';
import { InboundReceiptStateReader } from '../inbound/services/inbound-receipt-state.reader';
import { PurchaseOrderReceivingManager } from '../procurement/services/purchase-order-receiving.manager';
import { wmsSchema, wmsTables, type DbTx } from '../schema/inventory.schema';
import type { StockEventListRowDto } from '../stock-projection/dto/stock-event-list.dto';
import { StockEventListReader } from '../stock-projection/services/stock-event-list.reader';
import type { StockEventDetailDto } from './stock-event-edit.dto';
import { limitsOf, type StockEventEditFacts } from './stock-event-edit.rules';

export interface EditableStockEvent {
  row: StockEventListRowDto;
  /** 재고 조정이 재고를 넣거나 뺀 자리. 입고는 회차 줄이 자리를 갖고 있다 */
  locationId: string | null;
  inProgress: boolean;
  facts: StockEventEditFacts;
  cancelableQty: number | null;
  returnableQty: number | null;
}

type StockFacts = Pick<EditableStockEvent, 'facts' | 'cancelableQty' | 'returnableQty'>;

@Injectable()
export class StockEventEditReader {
  constructor(
    @InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>,
    private readonly events: StockEventListReader,
    private readonly receiptState: InboundReceiptStateReader,
    private readonly receiving: PurchaseOrderReceivingManager,
    private readonly stockAvailability: BatchControlledStockGuard,
    private readonly reservations: InboundReservationRelease,
  ) {}

  getDetail(eventId: string, options: { includeCost: boolean }, tx?: DbTx): Promise<StockEventDetailDto> {
    return this.dbService.run(async (trx) => {
      // 수량보다 먼저 읽는다. 사이에 누가 고치면 옛 id 가 나가 저장할 때 409 로 막힌다.
      const lastEdit = await this.findLastEdit(eventId, trx);
      const { row, facts, cancelableQty, returnableQty } = await this.load(eventId, options, trx);
      const notes = wmsTables.stockEventNotes;
      const doneNotes = await trx
        .select({ memo: notes.memo, actorId: notes.actorId, createdAt: notes.createdAt })
        .from(notes)
        .where(eq(notes.eventId, eventId))
        .orderBy(desc(notes.createdAt), desc(notes.id));

      return {
        ...row,
        ...limitsOf(facts),
        lastEditId: lastEdit?.id ?? null,
        lastEditedAt: lastEdit?.createdAt.toISOString() ?? null,
        cancelableQty,
        returnableQty,
        heldBy: facts.heldBy.map(({ orderNo, quantity }) => ({ orderNo, quantity })),
        putawayQty: facts.putawayQty,
        returnedQty: facts.returnedQty,
        notes: doneNotes.map((note) => ({ ...note, createdAt: note.createdAt.toISOString() })),
      };
    }, tx);
  }

  async findLastEdit(eventId: string, tx: DbTx): Promise<{ id: string; createdAt: Date } | null> {
    const edits = wmsTables.stockEventEdits;
    const [last] = await tx
      .select({ id: edits.id, createdAt: edits.createdAt })
      .from(edits)
      .where(eq(edits.eventId, eventId))
      .orderBy(desc(edits.createdAt), desc(edits.id))
      .limit(1);

    return last ?? null;
  }

  async load(eventId: string, options: { includeCost: boolean }, tx: DbTx): Promise<EditableStockEvent> {
    const { data } = await this.events.listWarehouseEvents(
      { eventId, searchBy: 'all', page: 1, limit: 1 },
      options,
      tx,
    );
    const [row] = data;
    if (!row) {
      throw new NotFoundError('기록을 찾을 수 없어요. 목록을 새로 불러와 주세요');
    }

    const events = wmsTables.stockEvents;
    const details = wmsTables.stockEventDetails;
    const [stored] = await tx
      .select({
        fromLocationId: events.fromLocationId,
        toLocationId: events.toLocationId,
        inProgress: details.inProgress,
      })
      .from(events)
      .leftJoin(details, eq(details.eventId, events.id))
      .where(eq(events.id, eventId))
      .limit(1);
    const locationId = row.transitionType === 'ADJUST_DOWN' ? stored.fromLocationId : stored.toLocationId;

    return {
      row,
      locationId,
      inProgress: stored.inProgress ?? false,
      ...(await this.readStockFacts(row, locationId, tx)),
    };
  }

  private async readStockFacts(row: StockEventListRowDto, locationId: string | null, tx: DbTx): Promise<StockFacts> {
    if (row.editable && row.lineId) {
      return this.readReceiptFacts(row, row.lineId, tx);
    }

    const facts: StockEventEditFacts = {
      kind: 'readonly',
      currentQty: Math.abs(row.quantity),
      source: null,
      hasLocation: locationId !== null,
      canIncrease: true,
      putawayQty: 0,
      returnedQty: 0,
      putawayToday: false,
      removableQty: 0,
      heldQty: 0,
      heldBy: [],
      purchaseRemaining: null,
    };

    if (row.editable) {
      facts.kind = row.transitionType === 'ADJUST_DOWN' ? 'adjust_down' : 'adjust_up';
      Object.assign(facts, await this.readRemovable(row, locationId, tx));
    }

    return { facts, cancelableQty: null, returnableQty: null };
  }

  private async readReceiptFacts(row: StockEventListRowDto, lineId: string, tx: DbTx): Promise<StockFacts> {
    const { warehouseId, source } = row;
    const state = await this.receiptState.getLineState({ lineId, warehouseId }, tx);
    const { cancelableQty, returnableQty, cancelReservations } = state;

    return {
      facts: {
        kind: 'receipt',
        currentQty: row.quantity,
        source,
        hasLocation: state.originLocationId !== null,
        canIncrease: await this.canReceiveAt(state.originLocationId, warehouseId, tx),
        putawayQty: state.putawayFromOriginQty,
        returnedQty: state.returnedQty,
        putawayToday: state.putawayFromOriginQty > 0 && (await this.hasPutawayToday(lineId, tx)),
        removableQty: cancelableQty,
        heldQty: cancelReservations?.missingQty ?? 0,
        heldBy: cancelReservations?.heldBy ?? [],
        purchaseRemaining:
          source === 'purchase_order' ? await this.receiving.receivableForReceiptLine(lineId, tx) : null,
      },
      cancelableQty,
      returnableQty,
    };
  }

  private async canReceiveAt(locationId: string | null, warehouseId: string, tx: DbTx): Promise<boolean> {
    if (!locationId) return false;

    const locations = wmsTables.locations;
    const [origin] = await tx
      .select({ isActive: locations.isActive, warehouseId: locations.warehouseId })
      .from(locations)
      .where(eq(locations.id, locationId))
      .limit(1);

    return origin?.isActive === true && origin.warehouseId === warehouseId;
  }

  /** 재고 조정한 자리에서 더 뺄 수 있는 수량 */
  private async readRemovable(
    { skuId, warehouseId, quantity, transitionType }: StockEventListRowDto,
    locationId: string | null,
    tx: DbTx,
  ): Promise<Pick<StockEventEditFacts, 'removableQty' | 'heldQty' | 'heldBy'>> {
    const none = { removableQty: 0, heldQty: 0, heldBy: [] };

    if (!locationId) return none;

    const free = await this.freeAt({ skuId, warehouseId, sourceLocationId: locationId }, tx);
    const wanted = transitionType === 'ADJUST_DOWN' ? free : Math.min(free, quantity);

    if (wanted === 0) return none;

    const { missingQty, heldBy } = await this.reservations.preview({ skuId, warehouseId, quantity: wanted }, tx);

    return { removableQty: Math.max(0, wanted - missingQty), heldQty: missingQty, heldBy };
  }

  private async freeAt(
    grain: { skuId: string; warehouseId: string; sourceLocationId: string },
    tx: DbTx,
  ): Promise<number> {
    try {
      return (await this.stockAvailability.getAvailability(grain, tx)).generallyAvailableQty;
    } catch (error) {
      // 자리의 재고가 입고 기록과 어긋나면 던진다. 조회까지 막지 않고 뺄 수 없는 것으로 본다.
      if (error instanceof ConflictException) return 0;

      throw error;
    }
  }

  private async hasPutawayToday(lineId: string, tx: DbTx): Promise<boolean> {
    const logs = wmsTables.inboundWorkLogs;
    const [found] = await tx
      .select({ id: logs.id })
      .from(logs)
      .where(
        and(
          eq(logs.lineId, lineId),
          eq(logs.type, 'PUTAWAY'),
          isNull(logs.canceledAt),
          sql`(${logs.timestamp} AT TIME ZONE 'Asia/Seoul')::date = (now() AT TIME ZONE 'Asia/Seoul')::date`,
        ),
      )
      .limit(1);

    return found !== undefined;
  }
}
