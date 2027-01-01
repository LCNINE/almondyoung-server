import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DbService, InjectTypedDb } from '@app/db';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '@app/shared';
import { InventoryCommandService } from '../core/services/inventory-command.service';
import { InventoryIdempotencyService } from '../core/services/inventory-idempotency.service';
import { EDITED_BY_OTHER_MESSAGE, withStockEventEdits } from '../core/services/stock-event-edits';
import { canonicalWarehouseRequest } from '../core/services/warehouse-operation-contract';
import { InboundReceiptKernel } from '../inbound/kernel/inbound-receipt.kernel';
import { PurchaseOrderReceivingManager } from '../procurement/services/purchase-order-receiving.manager';
import { wmsSchema, wmsTables, type DbTx } from '../schema/inventory.schema';
import { UUID_PATTERN } from '../stock-projection/dto/stock-summary-by-group.dto';
import type { EditStockEventDto, StockEventDetailDto } from './stock-event-edit.dto';
import { StockEventEditReader, type EditableStockEvent } from './stock-event-edit.reader';
import {
  changesOf,
  deniedMessage,
  limitsOf,
  quantityProblem,
  READONLY_EVENT_MESSAGE,
  type StockEventChanges,
  type StockEventEditPermissions,
} from './stock-event-edit.rules';

const ENDPOINT = 'stock_event.edit';
const DONE_WITHOUT_MEMO_MESSAGE = '작업메모를 적어 주세요';

type SeenNote = Pick<EditStockEventDto, 'seenMemo' | 'seenNoteStatus'>;

interface Editor {
  permissions: StockEventEditPermissions;
  actorId?: string;
}

@Injectable()
export class StockEventEditManager {
  constructor(
    @InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>,
    private readonly reader: StockEventEditReader,
    private readonly idempotency: InventoryIdempotencyService,
    private readonly command: InventoryCommandService,
    private readonly kernel: InboundReceiptKernel,
    private readonly receiving: PurchaseOrderReceivingManager,
  ) {}

  edit(eventId: string, dto: EditStockEventDto, editor: Editor, tx?: DbTx): Promise<StockEventDetailDto> {
    const { idempotencyKey, ...payload } = dto;
    const { permissions, actorId } = editor;

    return this.dbService.run(async (trx) => {
      await this.idempotency.withIdempotency(
        ENDPOINT,
        idempotencyKey,
        canonicalWarehouseRequest({ ...payload, eventId, actorId }),
        async (inner) => {
          await withStockEventEdits(
            inner,
            { eventIds: [eventId], work: '수정', actorId, lastEditId: dto.lastEditId },
            () => this.apply(eventId, dto, editor, inner),
          );

          return { eventId };
        },
        trx,
      );

      return this.reader.getDetail(eventId, { includeCost: permissions.cost }, trx);
    }, tx);
  }

  private async apply(eventId: string, dto: EditStockEventDto, editor: Editor, tx: DbTx): Promise<void> {
    const event = await this.reader.load(eventId, { includeCost: true }, tx);
    const changes = this.requireAllowedChanges(event, dto, editor.permissions);
    const eventKey = `${ENDPOINT}:${dto.idempotencyKey}`;
    const seen: SeenNote = dto.memo !== undefined || dto.noteStatus !== undefined ? dto : {};

    this.assertSeenMemo(seen, event.row.memo);
    if (seen.seenNoteStatus !== undefined && seen.seenNoteStatus !== event.row.noteStatus) {
      throw new ConflictError(EDITED_BY_OTHER_MESSAGE);
    }

    await this.assertPossible(event, changes, tx);

    if (changes.quantity !== undefined && changes.warehouseId !== undefined) {
      await this.lockForQuantityAndMove(event, changes.quantity, changes.warehouseId, tx);
    }

    // 늘릴 때는 먼저 옮긴다. 옛 창고에서 늘리면 미리 잠그지 않은 상자가 그 재고를 받는다.
    if (changes.quantity !== undefined && changes.quantity > event.facts.currentQty) {
      await this.moveWarehouse(event, changes.warehouseId, eventKey, tx);
      await this.changeQuantity(event, changes.quantity, eventKey, tx);
    } else {
      await this.changeQuantity(event, changes.quantity, eventKey, tx);
      await this.moveWarehouse(event, changes.warehouseId, eventKey, tx);
    }

    await this.saveDetails(event, changes, seen, editor.actorId, tx);
  }

  private requireAllowedChanges(
    { row, facts, inProgress }: EditableStockEvent,
    dto: EditStockEventDto,
    permissions: StockEventEditPermissions,
  ): StockEventChanges {
    // 지금 원가와 같은지로 답이 갈리면 못 보는 사람이 원가를 알아낼 수 있다.
    if (dto.unitCost !== undefined && !permissions.cost) {
      throw new ForbiddenError('원가를 고칠 권한이 없어요');
    }

    const { warehouseId, supplierId, memo, noteStatus } = row;
    const changes = changesOf(dto, {
      quantity: facts.currentQty,
      warehouseId,
      supplierId,
      unitCost: row.unitCost ?? null,
      memo,
      noteStatus,
      inProgress,
    });
    const denied = deniedMessage(changes, permissions, {
      isReceipt: facts.kind === 'receipt',
      currentQty: facts.currentQty,
    });
    if (denied) {
      throw new ForbiddenError(denied);
    }

    return changes;
  }

  private async assertPossible({ row, facts }: EditableStockEvent, changes: StockEventChanges, tx: DbTx) {
    const { quantity, warehouseId, supplierId, unitCost, memo = row.memo } = changes;
    const editsRecord = [quantity, warehouseId, supplierId, unitCost].some((value) => value !== undefined);

    if (editsRecord && facts.kind === 'readonly') {
      throw new ConflictError(READONLY_EVENT_MESSAGE);
    }
    if (changes.done && !memo?.trim()) {
      throw new BadRequestError(DONE_WITHOUT_MEMO_MESSAGE);
    }

    const problem = quantity === undefined ? null : quantityProblem(quantity, facts);
    if (problem) {
      throw new ConflictError(problem);
    }

    const { warehouseLock } = limitsOf(facts);
    if (warehouseId !== undefined && warehouseLock) {
      throw new ConflictError(warehouseLock);
    }

    if (warehouseId !== undefined) {
      await this.assertExists(wmsTables.warehouses, warehouseId, '창고를 찾을 수 없어요', tx);
    }
    if (supplierId !== undefined) {
      await this.assertExists(wmsTables.suppliers, supplierId, '공급처를 찾을 수 없어요', tx);
    }
  }

  private async assertExists(
    table: typeof wmsTables.warehouses | typeof wmsTables.suppliers,
    id: string,
    message: string,
    tx: DbTx,
  ): Promise<void> {
    const [found] = await tx.select({ id: table.id }).from(table).where(eq(table.id, id)).limit(1);
    if (!found) {
      throw new NotFoundError(message);
    }
  }

  /** 수량을 고치면 한 창고의 재고를 쥔다. 그 뒤에 다른 창고의 상자를 기다리지 않게 먼저 다 잠근다. */
  private async lockForQuantityAndMove(
    { row }: EditableStockEvent,
    quantity: number,
    toWarehouseId: string,
    tx: DbTx,
  ): Promise<void> {
    if (!row.lineId) return;

    if (row.source === 'purchase_order') {
      await this.receiving.lockReceiptLineOrder(row.lineId, tx);
    }

    await this.kernel.lockLineMove({ receiptLineId: row.lineId, toWarehouseId, quantity }, tx);
  }

  private async moveWarehouse(
    { row }: EditableStockEvent,
    toWarehouseId: string | undefined,
    editKey: string,
    tx: DbTx,
  ): Promise<void> {
    if (toWarehouseId === undefined || !row.lineId) return;

    await this.kernel.moveLineWarehouse(
      { receiptLineId: row.lineId, toWarehouseId, eventKey: `${editKey}:warehouse` },
      tx,
    );
  }

  private async changeQuantity(
    { row, facts, locationId }: EditableStockEvent,
    quantity: number | undefined,
    editKey: string,
    tx: DbTx,
  ): Promise<void> {
    if (quantity === undefined) return;

    const eventKey = `${editKey}:quantity`;
    const delta = quantity - facts.currentQty;

    if (row.lineId) {
      await this.changeReceiptQuantity(row.lineId, row.source === 'purchase_order', delta, eventKey, tx);

      return;
    }

    const adjustment = {
      skuId: row.skuId,
      warehouseId: row.warehouseId,
      locationId,
      quantity: Math.abs(delta),
      reason: '재고 조정 수정',
      idempotencyKey: eventKey,
      correctsEventId: row.id,
    };
    const addsStock = facts.kind === 'adjust_down' ? delta < 0 : delta > 0;

    if (addsStock) {
      await this.command.adjustUp(adjustment, tx);
    } else {
      await this.command.adjustDown(adjustment, tx);
    }
  }

  private async changeReceiptQuantity(
    receiptLineId: string,
    fromPurchaseOrder: boolean,
    delta: number,
    eventKey: string,
    tx: DbTx,
  ): Promise<void> {
    if (fromPurchaseOrder) {
      await this.receiving.changeReceiptLineQuantity({ receiptLineId, delta, eventKey }, tx);

      return;
    }

    const change = { receiptLineId, quantity: Math.abs(delta), eventKey, expected: { source: 'direct' as const } };

    if (delta > 0) {
      await this.kernel.increaseLine(change, tx);
    } else {
      await this.kernel.cancelLine(change, tx);
    }
  }

  private assertSeenMemo({ seenMemo }: SeenNote, memo: string | null): void {
    if (seenMemo !== undefined && (seenMemo?.trim() ?? '') !== (memo?.trim() ?? '')) {
      throw new ConflictError(EDITED_BY_OTHER_MESSAGE);
    }
  }

  /** 물류앱은 이 화면의 잠금 없이 회차 줄의 메모를 바꾼다. 견주거나 완료하기 직전에 잠그고 다시 읽는다. */
  private async lockMemo(row: EditableStockEvent['row'], tx: DbTx): Promise<string | null> {
    if (!row.lineId) return row.memo;

    const lines = wmsTables.inboundReceiptLines;
    const [line] = await tx.select({ memo: lines.memo }).from(lines).where(eq(lines.id, row.lineId)).for('update');

    return line.memo;
  }

  private async saveDetails(
    { row }: EditableStockEvent,
    { supplierId, unitCost, memo, inProgress, done }: StockEventChanges,
    seen: SeenNote,
    actorId: string | undefined,
    tx: DbTx,
  ): Promise<void> {
    const readsMemo = seen.seenMemo !== undefined || (done && memo === undefined);
    const current = readsMemo ? await this.lockMemo(row, tx) : row.memo;

    this.assertSeenMemo(seen, current);

    const doneMemo = done ? (memo === undefined ? current : memo)?.trim() : undefined;
    if (done && !doneMemo) {
      throw new BadRequestError(DONE_WITHOUT_MEMO_MESSAGE);
    }

    const nextMemo = done ? null : memo;
    const nextInProgress = done ? false : inProgress;

    if (doneMemo) {
      await tx.insert(wmsTables.stockEventNotes).values({
        eventId: row.id,
        memo: doneMemo,
        actorId: actorId && UUID_PATTERN.test(actorId) ? actorId : null,
      });
    }

    // 회차 줄이 있는 입고는 줄의 메모가 지금 메모다.
    if (row.lineId && nextMemo !== undefined) {
      const lines = wmsTables.inboundReceiptLines;
      await tx.update(lines).set({ memo: nextMemo }).where(eq(lines.id, row.lineId));
    }

    const values = {
      ...(supplierId !== undefined && { supplierId }),
      ...(unitCost !== undefined && { unitCost }),
      ...(nextInProgress !== undefined && { inProgress: nextInProgress }),
      ...(!row.lineId && nextMemo !== undefined && { memo: nextMemo }),
    };
    if (Object.keys(values).length === 0) return;

    const details = wmsTables.stockEventDetails;
    await tx
      .insert(details)
      .values({ eventId: row.id, ...values })
      .onConflictDoUpdate({ target: details.eventId, set: { ...values, updatedAt: new Date() } });
  }
}
