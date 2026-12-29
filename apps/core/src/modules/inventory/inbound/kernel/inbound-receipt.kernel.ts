import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { DbTx, wmsTables } from '../../schema/inventory.schema';
import type { InboundReceipt, InboundReceiptLine } from '../../schema/inventory.schema';
import { InventoryCommandService } from '../../core/services/inventory-command.service';
import { LocationService } from '../../core/services/location.service';
import { StockEventStore } from '../../core/repositories/stock-event.store';
import { assertNoRecentSameStockChange } from '../../core/services/repeat-stock-change';
import { destinationIssue } from '../../shared/policies/location-work-policy';
import { lockWorkLocations } from '../../shared/locks/location-work-lock';
import { acquireStockAvailabilityLocks } from '../../shared/locks/stock-availability-lock';
import { BatchControlledStockGuard } from '../../core/services/batch-controlled-stock.guard';
import { receiptActionPolicy } from '../services/inbound-receipt-policy';
import { lockProductVariantsForSkus } from '../../product-sellable-quantity/services/product-variant-lock';

export type DirectArrivalMethod = 'simple' | 'simple_fullscan' | 'individual';
export type InboundReceiptSource = 'direct' | 'purchase_order' | 'inbound_shipment';
export const LINE_CHANGED_MESSAGE = '입고 수량이나 창고가 바뀌었어요. 새로 불러온 뒤 다시 해 주세요';
export const LINE_MOVED_MESSAGE = '이 입고는 다른 창고로 옮겨졌어요. 새로 불러온 뒤 다시 해 주세요';
export const ORIGIN_CLOSED_MESSAGE = '받은 자리를 지금은 쓰지 않아서 늘릴 수 없어요. 직접 입고로 받아 주세요';

/** 라인 출처별로 «어디서 취소해야 하는지» 안내한다. cancelLine 의 source 불일치 409 문구. */
const CANCEL_ROUTE_MESSAGE: Record<InboundReceiptSource, string> = {
  direct: '직접 입고는 입고 내역에서 취소하세요',
  purchase_order: '발주 입고는 발주에서 취소하세요',
  inbound_shipment: '선적 입고는 선적에서 취소하세요',
};

export type ArrivalOrigin =
  | { source: 'direct'; method: DirectArrivalMethod }
  | { source: 'purchase_order' }
  | { source: 'inbound_shipment' };

export interface ArrivalLineInput {
  skuId: string;
  quantity: number;
  memo?: string;
  /** 이 줄을 넣을 선반. 비우면 회차의 `locationId` 를 따른다. */
  locationId?: string;
  /** 원장 이벤트 멱등 키. 호출자가 현행 문자열을 그대로 넘긴다 — 커널은 가공하지 않는다. */
  eventKey: string;
  /** 비우면 지금 공급가가 저장된다. */
  unitCost?: number | null;
  supplierId?: string | null;
}

export type RecordArrivalInput = ArrivalOrigin & {
  actorId?: string;
  warehouseId: string;
  /** 비우면 입고기본존. 지정값은 검증하지 않는다(현행 개별입고와 같다). */
  locationId?: string | null;
  /** 원장 이벤트와 작업 로그의 reason. */
  reason: string;
  lines: ArrivalLineInput[];
  /** 넘기면 최근 같은 입고가 있을 때 거절한다. */
  repeatCheck?: { knownEventIds: string[] };
};

export interface RecordArrivalResult {
  receipt: InboundReceipt;
  lines: InboundReceiptLine[];
}

export interface CancelLineInput {
  receiptLineId: string;
  /** 비우면 손대지 않은 줄 전체만 취소하고, 고친 적이 있으면 거절한다. 넘기면 원위치에 남은 수량 안에서 그만큼 취소한다. */
  quantity?: number;
  /** 화면에서 본 창고. 넘기면 그 뒤에 창고가 바뀌었을 때 거절한다. */
  expectedWarehouseId?: string;
  /** 역분개하지 않을 때 쓰는 원장 이벤트의 멱등 키. */
  eventKey?: string;
  expected: { source: InboundReceiptSource };
}

export interface CancelledLine {
  skuId: string;
  eventId: string;
  /** 이번에 취소한 수량 */
  quantity: number;
}

export interface IncreaseLineInput {
  receiptLineId: string;
  quantity: number;
  eventKey: string;
  expected: { source: Exclude<InboundReceiptSource, 'inbound_shipment'> };
}

export interface MoveLineWarehouseInput {
  receiptLineId: string;
  toWarehouseId: string;
  eventKey: string;
}

interface CancelTarget {
  line: InboundReceiptLine;
  eventId: string;
  warehouseId: string;
  originLocationId: string;
  quantity: number;
}

export interface PutawayInput {
  receiptLineId: string;
  toLocationId: string;
  quantity: number;
  eventKey: string;
  shelfInput?: PutawayShelfInput;
  journalId?: string;
}

export interface MoveAsideInput {
  skuId: string;
  warehouseId: string;
  fromLocationId: string;
  toLocationId: string;
  /** 화면에서 본 수량. 자리만 정해진 상품은 0 */
  quantity: number;
  eventKey: string;
  journalId?: string;
}

export type PutawayShelfInput = 'scan' | 'typed' | 'picked';

export interface CancelPutawayInput {
  workLogId: string;
  actorId?: string;
}

export interface ReturnLineInput {
  receiptLineId: string;
  quantity: number;
  reason?: string;
  eventKey: string;
  /** 화면에서 본 창고. 넘기면 그 뒤에 창고가 바뀌었을 때 거절한다. */
  expectedWarehouseId?: string;
}

/**
 * 입고 커널 — 창고에 물건이 들어온 사실과 그 뒤 현장 처리를 소유한다(스펙 §3).
 *
 * 문서(발주·이동 지시서)의 정산은 모른다. 문서가 이 커널을 부르고, 커널은 문서를 부르지 않는다
 * (`inbound-kernel-boundary.arch.spec.ts` 가 import 방향을 잠근다).
 *
 * 🔴 **트랜잭션을 스스로 열지 않는다** — `DbService` 를 주입받지 않는다. 모든 public 메서드의 `tx` 는
 * 마지막 인자이고 **필수**다(CLAUDE.md «tx?: DbTx as last param» 의 예외). 선택 인자면 호출자가 빠뜨렸을 때
 * 원장·회차는 커밋되고 문서 정산은 롤백되는 식으로 원자성이 조용히 깨진다. 스펙 §8.
 *
 * 🔴 **잠금 순서**: 호출자(문서)가 문서 행 → 문서 라인을 먼저 잡고 커널을 부른다. 커널은 회차 라인과
 * 원장을 잠그고(`cancelLine` 은 회차 헤더를 `FOR NO KEY UPDATE` 로 잠근다),
 * 문서 행은 절대 잠그지 않는다 — 역방향 간선이 없으므로 교착 사이클이 생기지 않는다(스펙 §7.1).
 *
 * 예외는 현행 Nest 예외와 메시지를 글자 그대로 옮긴다 — 응답 `error` 필드 보존(계획서 Global Constraints).
 */
@Injectable()
export class InboundReceiptKernel {
  constructor(
    private readonly command: InventoryCommandService,
    private readonly location: LocationService,
    private readonly eventStore: StockEventStore,
    private readonly stockAvailability: BatchControlledStockGuard,
  ) {}

  /**
   * 도착 한 번 = 저널 1 · 회차 1 · 라인 N · RECEIVE 이벤트 N · 작업 로그 1.
   *
   * 커널은 SKU 존재를 검증하지 않는다 — 호출자가 검증한다. 검증 없이 부르면 `InventoryCommandService.receive`
   * 가 400 `SKU not found: <id>` 로 거절한다(단, `InboundService` 는 그 전에 이미 404 `SKU ${id} not found`
   * 로 거절해 왔다 — 현행 계약이 그렇다).
   */
  async recordArrival(input: RecordArrivalInput, tx: DbTx): Promise<RecordArrivalResult> {
    // 들어온 재고는 RECEIVE 이벤트마다 같은 트랜잭션에서 맞춘다(커밋 뒤 따로 도는 재시도는 없다). 그 맞추기가 바꿀 상자를
    // 재고 잠금보다 먼저 한 번에 잠근다(상자 → 재고) — 줄마다 잠그면 앞 품목의 재고를 쥔 채 다음 품목의 상자를 잠근다.
    await this.lockBoxesForArrival(input, tx);
    // Claim every SKU before the first projection, including opposite input line orders.
    await acquireStockAvailabilityLocks(
      tx,
      input.lines.map((line) => ({
        skuId: line.skuId,
        warehouseId: input.warehouseId,
      })),
    );

    if (input.repeatCheck) {
      await assertNoRecentSameStockChange(tx, {
        direction: 'in',
        warehouseId: input.warehouseId,
        lines: input.lines,
        knownEventIds: input.repeatCheck.knownEventIds,
      });
    }

    // SKU별 재계산이 잠금을 누적하기 전에 전체 품목을 같은 순서로 선점한다.
    await lockProductVariantsForSkus(
      tx,
      input.lines.map((line) => line.skuId),
    );

    const shelfIds = await this.lockLineShelves(input, tx);
    const needsDefault = shelfIds.length === 0 || shelfIds.includes(null);
    const defaultLocationId = needsDefault
      ? await this.resolveLocation(input.warehouseId, input.locationId ?? null, tx)
      : null;
    const originIds = shelfIds.map((id) => id ?? defaultLocationId);
    const distinctOrigins = new Set(originIds);
    const receiptLocationId = distinctOrigins.size > 1 ? null : (originIds[0] ?? defaultLocationId);
    const method = input.source === 'direct' ? input.method : 'planned';

    const [journal] = await tx
      .insert(wmsTables.stockJournals)
      .values({ sourceType: 'inbound', actorId: input.actorId })
      .returning();

    const [receipt] = await tx
      .insert(wmsTables.inboundReceipts)
      .values({
        method,
        warehouseId: input.warehouseId,
        locationId: receiptLocationId,
        occurredAt: new Date(),
        status: 'posted',
        totalQuantity: 0,
        journalId: journal.id,
      })
      .returning();

    const lines: InboundReceiptLine[] = [];
    let totalQuantity = 0;
    for (const [i, item] of input.lines.entries()) {
      const { eventId } = await this.command.receive(
        {
          skuId: item.skuId,
          toWarehouseId: input.warehouseId,
          toLocationId: originIds[i],
          quantity: item.quantity,
          occurredAt: new Date(),
          reason: input.reason,
          journalId: journal.id,
          idempotencyKey: item.eventKey,
          unitCost: item.unitCost,
          supplierId: item.supplierId,
          // 위에서 모든 줄의 상자를 한 번에 미리 잠갔다(합친 변화로 어림) — 이벤트마다 어림 읽기 + 묶음 잠금을 또 하지 않는다.
          // 빗나간 상자는 맞추기가 키 잠금 아래에서 더 잠근다(교착이면 409)
          allocationBoxesLockedByCaller: true,
          requireNewEvent: true,
        },
        tx,
      );

      const [line] = await tx
        .insert(wmsTables.inboundReceiptLines)
        .values({
          receiptId: receipt.id,
          skuId: item.skuId,
          quantity: item.quantity,
          originLocationId: originIds[i],
          eventId: eventId ?? null,
          memo: item.memo,
          source: input.source,
        })
        .returning();

      lines.push(line);
      totalQuantity += item.quantity;
    }

    const [updatedReceipt] = await tx
      .update(wmsTables.inboundReceipts)
      .set({ totalQuantity })
      .where(eq(wmsTables.inboundReceipts.id, receipt.id))
      .returning();

    await tx.insert(wmsTables.inboundWorkLogs).values({
      type: 'INBOUND',
      receiptId: receipt.id,
      warehouseId: input.warehouseId,
      toLocationId: receiptLocationId,
      quantity: totalQuantity,
      method,
      reason: input.reason,
    });

    return { receipt: updatedReceipt, lines };
  }

  /**
   * 취소 — 원위치에 남은 수량만큼. 입고한 날은 따지지 않는다. 손대지 않은 기록을 전부 취소하면 원 RECEIVE 이벤트를 역분개하고,
   * 아니면 원 이벤트를 가리키는 ADJUST_DOWN 으로 그만큼만 뺀다. 수량을 안 보낸 요청은 고친 기록이면 거절한다. 회차의 모든 라인이 취소되면 회차를 voided 로 돌린다.
   * 회차 라인을 **FOR UPDATE** 로 잠근다 — 현행은 잠그지 않고 읽어 적치·회송과 동시에 들어오면 카운터
   * 검증이 샜다(스펙 §7.1).
   *
   * source 검증은 여기 한 곳뿐이다(스펙 §3.3·§8).
   */
  async cancelLine(input: CancelLineInput, tx: DbTx): Promise<CancelledLine> {
    const line = await this.lockLine(input.receiptLineId, tx);
    if (line.source !== input.expected.source) {
      throw new ConflictException(CANCEL_ROUTE_MESSAGE[line.source]);
    }
    const receipt = await this.loadReceipt(line.receiptId, tx);
    this.assertExpectedWarehouse(receipt, input.expectedWarehouseId);
    const originLocationId = this.requireOrigin(line);
    const quantity = this.requireCancelQuantity(line, input.quantity);
    if (!line.eventId) {
      throw new BadRequestException('original receive eventId missing; cannot perform reversal');
    }

    const target: CancelTarget = {
      line,
      eventId: line.eventId,
      warehouseId: receipt.warehouseId,
      originLocationId,
      quantity,
    };
    const unedited = await this.isWholeUneditedReceive(target, tx);
    if (input.quantity === undefined && !unedited) {
      throw new ConflictError(LINE_CHANGED_MESSAGE);
    }

    const eventId = unedited
      ? await this.reverseReceive(target, tx)
      : await this.reduceReceive(target, input.eventKey, tx);

    await tx.insert(wmsTables.inboundWorkLogs).values({
      type: 'CANCEL',
      receiptId: receipt.id,
      lineId: line.id,
      skuId: line.skuId,
      warehouseId: receipt.warehouseId,
      fromLocationId: originLocationId,
      quantity,
      reason: 'CANCEL',
      eventId,
    });

    await this.voidEmptyReceipt(receipt.id, tx);

    return { skuId: line.skuId, eventId, quantity };
  }

  /** 이미 받은 줄의 수량을 늘린다. 늘린 만큼 원위치에 들어온다. */
  async increaseLine(input: IncreaseLineInput, tx: DbTx): Promise<CancelledLine> {
    const { quantity } = input;
    const line = await this.lockLine(input.receiptLineId, tx);
    if (line.source !== input.expected.source) {
      throw new ConflictError('이 입고는 여기서 수량을 늘릴 수 없어요');
    }

    const receipt = await this.loadReceipt(line.receiptId, tx);
    const originLocationId = this.requireOrigin(line);
    if (quantity < 1) {
      throw new BadRequestError('늘릴 수량은 1개부터예요');
    }
    if (!line.eventId || receipt.status !== 'posted' || line.canceledQty >= line.quantity) {
      throw new ConflictError('이미 취소한 입고는 수량을 늘릴 수 없어요');
    }

    const grain = { skuId: line.skuId, warehouseId: receipt.warehouseId };
    await this.eventStore.lockAllocationBoxes([{ ...grain, delta: quantity }], tx);
    await acquireStockAvailabilityLocks(tx, [grain]);
    await lockProductVariantsForSkus(tx, [line.skuId]);
    const origin = (await lockWorkLocations(tx, [originLocationId])).get(originLocationId);
    if (!origin?.isActive || origin.warehouseId !== receipt.warehouseId) {
      throw new ConflictError(ORIGIN_CLOSED_MESSAGE);
    }

    const { eventId } = await this.command.receive(
      {
        skuId: line.skuId,
        toWarehouseId: receipt.warehouseId,
        toLocationId: originLocationId,
        quantity,
        reason: '입고 수량 늘림',
        idempotencyKey: input.eventKey,
        correctsEventId: line.eventId,
        allocationBoxesLockedByCaller: true,
        requireNewEvent: true,
      },
      tx,
    );
    if (!eventId) throw new Error(`increase event was not created for receipt line ${line.id}`);

    await tx
      .update(wmsTables.inboundReceiptLines)
      .set({ quantity: line.quantity + quantity })
      .where(eq(wmsTables.inboundReceiptLines.id, line.id));
    await tx
      .update(wmsTables.inboundReceipts)
      .set({ totalQuantity: receipt.totalQuantity + quantity })
      .where(eq(wmsTables.inboundReceipts.id, receipt.id));
    await tx.insert(wmsTables.inboundWorkLogs).values({
      type: 'INBOUND',
      receiptId: receipt.id,
      lineId: line.id,
      skuId: line.skuId,
      warehouseId: receipt.warehouseId,
      toLocationId: originLocationId,
      quantity,
      reason: '입고 수량 늘림',
      eventId,
    });

    return { skuId: line.skuId, eventId, quantity };
  }

  /**
   * 창고를 옮기기 전에 줄 → 회차 → 두 창고의 상자 → 두 창고의 재고를 잠근다.
   * 수량도 함께 고치면 수량을 고치기 전에 부른다 — 한 창고의 재고를 쥔 채 다른 창고의 상자를 기다리지 않게.
   */
  async lockLineMove(
    input: { receiptLineId: string; toWarehouseId: string; quantity?: number },
    tx: DbTx,
  ): Promise<{ line: InboundReceiptLine; receipt: InboundReceipt }> {
    const line = await this.lockLine(input.receiptLineId, tx);
    const receipt = await this.loadReceipt(line.receiptId, tx);
    const from = { skuId: line.skuId, warehouseId: receipt.warehouseId };
    const to = { skuId: line.skuId, warehouseId: input.toWarehouseId };
    const remaining = this.remainingAtOrigin(line);

    await this.eventStore.lockAllocationBoxes(
      [
        { ...from, delta: -remaining },
        { ...to, delta: input.quantity ?? remaining },
      ],
      tx,
    );
    await acquireStockAvailabilityLocks(tx, [from, to]);

    return { line, receipt };
  }

  /** 받은 창고를 바꾼다. 남은 수량을 새 창고 입고기본존으로 옮기고, 줄은 옛 회차를 이은 새 회차로 간다. */
  async moveLineWarehouse(input: MoveLineWarehouseInput, tx: DbTx): Promise<void> {
    const toWarehouseId = input.toWarehouseId.toLowerCase();
    const { line, receipt } = await this.lockLineMove({ receiptLineId: input.receiptLineId, toWarehouseId }, tx);
    const { skuId } = line;
    const fromWarehouseId = receipt.warehouseId;
    const quantity = this.remainingAtOrigin(line);
    const originLocationId = this.requireOrigin(line);

    if (line.source === 'inbound_shipment') {
      throw new ConflictError('상자로 받은 입고라 창고를 바꿀 수 없어요');
    }
    if (line.putawayFromOriginQty > 0 || line.returnedQty > 0) {
      throw new ConflictError('이미 선반에 넣었거나 회송해서 창고를 바꿀 수 없어요');
    }
    if (!line.eventId || quantity < 1) {
      throw new ConflictError('이미 취소한 입고는 창고를 바꿀 수 없어요');
    }
    if (toWarehouseId === fromWarehouseId.toLowerCase()) {
      throw new ConflictError('이미 그 창고로 받은 입고예요');
    }

    const onHand = await this.onHandAt({ skuId, warehouseId: fromWarehouseId, locationId: originLocationId }, tx);
    if (onHand < quantity) {
      throw new ConflictError('그 자리에 남은 재고가 모자라서 창고를 바꿀 수 없어요');
    }
    await this.eventStore.assertRemovable({ skuId, warehouseId: fromWarehouseId, quantity }, tx);

    await lockProductVariantsForSkus(tx, [skuId]);
    const toLocationId = await this.resolveLocation(toWarehouseId, null, tx);
    const [moved] = await tx
      .insert(wmsTables.inboundReceipts)
      .values({
        method: receipt.method,
        warehouseId: toWarehouseId,
        locationId: toLocationId,
        occurredAt: receipt.occurredAt,
        status: 'posted',
        totalQuantity: line.quantity,
        journalId: receipt.journalId,
      })
      .returning();

    // 줄을 먼저 옮겨야 이 줄이 옛 입고존에 걸어 둔 보호가 풀린다.
    await tx
      .update(wmsTables.inboundReceiptLines)
      .set({ receiptId: moved.id, originLocationId: toLocationId })
      .where(eq(wmsTables.inboundReceiptLines.id, line.id));
    const event = await this.eventStore.createEvent(
      {
        skuId,
        fromWarehouseId,
        fromLocationId: originLocationId,
        fromState: 'ON_HAND',
        toWarehouseId,
        toLocationId,
        toState: 'ON_HAND',
        transitionType: 'MOVE',
        quantity,
        occurredAt: new Date(),
        reason: '입고 창고 변경',
        idempotencyKey: input.eventKey,
        correctsEventId: line.eventId,
        allocationBoxesLockedByCaller: true,
        requireNewEvent: true,
      },
      tx,
    );
    if (!event) throw new Error(`warehouse move event was not created for receipt line ${line.id}`);

    await tx
      .update(wmsTables.inboundReceipts)
      .set({ totalQuantity: Math.max(0, receipt.totalQuantity - line.quantity) })
      .where(eq(wmsTables.inboundReceipts.id, receipt.id));
    await this.voidEmptyReceipt(receipt.id, tx);
    await tx.insert(wmsTables.inboundWorkLogs).values({
      type: 'INBOUND',
      receiptId: moved.id,
      lineId: line.id,
      skuId,
      warehouseId: toWarehouseId,
      fromLocationId: originLocationId,
      toLocationId,
      quantity,
      reason: '입고 창고 변경',
      eventId: event.id,
    });
  }

  /** 남은 줄이 없으면 회차를 voided 로 돌려 회차 기반 조회에서 뺀다. */
  private async voidEmptyReceipt(receiptId: string, tx: DbTx): Promise<void> {
    const siblings = await tx
      .select({
        quantity: wmsTables.inboundReceiptLines.quantity,
        canceledQty: wmsTables.inboundReceiptLines.canceledQty,
      })
      .from(wmsTables.inboundReceiptLines)
      .where(eq(wmsTables.inboundReceiptLines.receiptId, receiptId));

    if (siblings.every((line) => line.canceledQty >= line.quantity)) {
      await tx
        .update(wmsTables.inboundReceipts)
        .set({ status: 'voided', totalQuantity: 0 })
        .where(eq(wmsTables.inboundReceipts.id, receiptId));
    }
  }

  private assertExpectedWarehouse(receipt: InboundReceipt, expectedWarehouseId: string | undefined): void {
    if (expectedWarehouseId !== undefined && expectedWarehouseId.toLowerCase() !== receipt.warehouseId.toLowerCase()) {
      throw new ConflictError(LINE_MOVED_MESSAGE);
    }
  }

  private requireCancelQuantity(line: InboundReceiptLine, requested: number | undefined): number {
    if (requested !== undefined) {
      const remaining = this.remainingAtOrigin(line);
      if (requested < 1 || requested > remaining) {
        throw new BadRequestError(`취소할 수 있는 수량은 ${remaining}개예요`);
      }

      return requested;
    }

    if (line.putawayFromOriginQty > 0) {
      throw new BadRequestException('적치한 물건이 있어 취소할 수 없어요. 적치를 먼저 취소해 주세요');
    }
    if (line.returnedQty > 0) {
      throw new BadRequestException('cannot cancel: returns exist; cancel returns first');
    }
    if (line.canceledQty > 0) {
      throw new BadRequestException('already canceled');
    }

    return line.quantity;
  }

  /** 역분개는 처음 수량을 되돌리므로, 수량이나 자리를 고친 적이 있는 기록에는 쓸 수 없다. */
  private async isWholeUneditedReceive({ line, eventId, quantity }: CancelTarget, tx: DbTx): Promise<boolean> {
    if (quantity !== line.quantity) return false;

    const events = wmsTables.stockEvents;
    const [original] = await tx
      .select({ quantity: events.quantity })
      .from(events)
      .where(eq(events.id, eventId))
      .limit(1);
    if (original?.quantity !== quantity) return false;

    const [correction] = await tx
      .select({ id: events.id })
      .from(events)
      .where(eq(events.correctsEventId, eventId))
      .limit(1);

    return correction === undefined;
  }

  private async reverseReceive(target: CancelTarget, tx: DbTx): Promise<string> {
    // reverseEvent also locks event → stock. Keep the same order to avoid a cycle.
    await this.lockEvent(target.eventId, tx);
    // 예약을 따로 놓지 않는다 — 원장을 되돌리면 맞추기가 순서가 가장 뒤인 draft 줄부터 놓는다(설계 §6).
    // 그 줄들의 상자는 출고와 같은 순서(상자 → 재고)로 재고 잠금보다 먼저 잠근다. 고정분까지 파고들면 역분개가 409 로 거절한다.
    await this.lockCancelStock(target, tx);
    await this.addCanceledQty(target, tx);
    const reversal = await this.eventStore.reverseEvent(target.eventId, 'CANCEL', tx);

    return reversal.id;
  }

  private async reduceReceive(target: CancelTarget, eventKey: string | undefined, tx: DbTx): Promise<string> {
    const { line, eventId, warehouseId, originLocationId, quantity } = target;
    await this.lockCancelStock(target, tx);
    await this.eventStore.assertRemovable({ skuId: line.skuId, warehouseId, quantity }, tx);

    // 카운터를 먼저 올려야 이 줄이 입고존에 걸어 둔 보호가 풀린다.
    await this.addCanceledQty(target, tx);
    const event = await this.eventStore.createEvent(
      {
        skuId: line.skuId,
        fromWarehouseId: warehouseId,
        fromLocationId: originLocationId,
        fromState: 'ON_HAND',
        transitionType: 'ADJUST_DOWN',
        quantity,
        occurredAt: new Date(),
        reason: '입고 취소',
        idempotencyKey: eventKey,
        requireNewEvent: true,
        correctsEventId: eventId,
      },
      tx,
    );
    if (!event) throw new Error(`cancel event was not created for receipt line ${line.id}`);

    return event.id;
  }

  private async lockCancelStock(
    { line, warehouseId, originLocationId, quantity }: CancelTarget,
    tx: DbTx,
  ): Promise<void> {
    await this.eventStore.lockAllocationBoxes([{ skuId: line.skuId, warehouseId, delta: -quantity }], tx);
    const onHand = await this.onHandAt({ skuId: line.skuId, warehouseId, locationId: originLocationId }, tx);
    if (onHand < quantity) {
      throw new BadRequestException('insufficient on-hand at origin to cancel');
    }
  }

  private async addCanceledQty({ line, quantity }: CancelTarget, tx: DbTx): Promise<void> {
    await tx
      .update(wmsTables.inboundReceiptLines)
      .set({ canceledQty: line.canceledQty + quantity })
      .where(eq(wmsTables.inboundReceiptLines.id, line.id));
  }

  private remainingAtOrigin(line: InboundReceiptLine): number {
    return line.quantity - line.putawayFromOriginQty - line.returnedQty - line.canceledQty;
  }

  /**
   * 도착 전에 재고를 받을 상자를 잠근다 — 줄들의 +수량으로 한 번(같은 SKU 줄은 포트가 합친다). `recordArrival` 이 스스로 부른다.
   * 커널 앞에서 (SKU, 창고) 잠금을 미리 잡는 호출자는 그 잠금 «앞»에서 이것을 먼저 부른다(같은 트랜잭션의 행 잠금이라 다시 불러도 된다).
   */
  async lockBoxesForArrival(
    input: { warehouseId: string; lines: readonly Pick<ArrivalLineInput, 'skuId' | 'quantity'>[] },
    tx: DbTx,
  ): Promise<void> {
    await this.eventStore.lockAllocationBoxes(
      input.lines.map((line) => ({ skuId: line.skuId, warehouseId: input.warehouseId, delta: line.quantity })),
      tx,
    );
  }

  /**
   * 여러 줄을 한 트랜잭션에서 취소하기 전에, 그 줄들과 원 이벤트를 잠그고 재고를 잃을 상자를 한 번에 잠근다.
   * 줄마다 «상자 → 재고» 로 잠그면 앞 품목의 재고를 쥔 채 다음 품목의 상자를 잠근다 — 상자를 모두 먼저 잡는다.
   * 예약은 놓지 않는다(각 `cancelLine` 의 역분개 뒤 맞추기가 놓는다).
   */
  async lockBoxesForCancel(receiptLineIds: readonly string[], tx: DbTx): Promise<void> {
    // 적치는 «줄 → 헤더» 로 잠근다 — 헤더를 쥔 채 다음 줄을 기다리지 않게 줄을 모두 먼저 잠근다
    const lines: InboundReceiptLine[] = [];
    for (const id of receiptLineIds) lines.push(await this.lockLine(id, tx));
    const changes: { skuId: string; warehouseId: string; delta: number }[] = [];
    for (const line of lines) {
      const receipt = await this.loadReceipt(line.receiptId, tx);
      changes.push({ skuId: line.skuId, warehouseId: receipt.warehouseId, delta: -line.quantity });
    }
    for (const line of lines) if (line.eventId) await this.lockEvent(line.eventId, tx);
    await this.eventStore.lockAllocationBoxes(changes, tx);
  }

  /** 즉시 적치 — 원위치(입고 로케이션)에서 같은 창고의 목적지로 내부 이동. 정산에 영향 없음. */
  async putaway(input: PutawayInput, tx: DbTx): Promise<{ skuId: string; warehouseId: string; workLogId: string }> {
    const line = await this.lockLine(input.receiptLineId, tx);
    const receipt = await this.loadReceipt(line.receiptId, tx);
    const originLocationId = this.requireOrigin(line);

    await acquireStockAvailabilityLocks(tx, [{ skuId: line.skuId, warehouseId: receipt.warehouseId }]);
    await lockProductVariantsForSkus(tx, [line.skuId]);
    const locations = await lockWorkLocations(tx, [originLocationId, input.toLocationId]);
    const dest = locations.get(input.toLocationId);
    // Preserve the putaway API's historical precedence before the shared policy's
    // warehouse-first classification (system/same, missing, inactive, warehouse).
    if (input.toLocationId === originLocationId || dest?.isSystem) {
      throw new ConflictException({ code: 'INBOUND_PUTAWAY_DESTINATION_INVALID' });
    }
    if (!dest) throw new NotFoundException('destination location not found');
    if (!dest.isActive) throw new BadRequestException('destination location is inactive');
    if (
      destinationIssue({
        purpose: 'putaway',
        warehouseId: receipt.warehouseId,
        sourceLocationId: originLocationId,
        destination: dest,
      }) === 'WRONG_WAREHOUSE'
    ) {
      throw new BadRequestException('destination location must be in the same warehouse');
    }

    if (input.quantity <= 0 || input.quantity > this.remainingAtOrigin(line)) {
      throw new BadRequestException('quantity exceeds origin available');
    }

    // Receipt/header, stock and location locks protect these facts before releasing pending quantity.
    const availability = await this.stockAvailability.getAvailability(
      { skuId: line.skuId, warehouseId: receipt.warehouseId, sourceLocationId: originLocationId },
      tx,
      { lock: true },
    );
    const origin = locations.get(originLocationId);
    const [event] = line.eventId
      ? await tx.select().from(wmsTables.stockEvents).where(eq(wmsTables.stockEvents.id, line.eventId))
      : [];
    const policy = receiptActionPolicy({
      receiptStatus: receipt.status,
      quantity: line.quantity,
      canceledQty: line.canceledQty,
      returnedQty: line.returnedQty,
      putawayFromOriginQty: line.putawayFromOriginQty,
      originValid: origin?.warehouseId === receipt.warehouseId,
      isStagingOrigin: origin?.isSystem === true,
      eventExists: event?.transitionType === 'RECEIVE',
      invalidReceipt: false, // getAvailability already rejects invalid bucket facts.
      onHandQty: availability.onHandQty,
      bucketPendingQty: availability.inboundPendingQty,
      custodyQty: availability.batchControlledQty,
    });
    if (!policy.canPutaway) {
      throw new BadRequestException({
        message: 'receipt is not eligible for putaway',
        reason: policy.putawayBlockReason,
      });
    }

    await tx
      .update(wmsTables.inboundReceiptLines)
      .set({ putawayFromOriginQty: line.putawayFromOriginQty + input.quantity })
      .where(eq(wmsTables.inboundReceiptLines.id, line.id));

    const moveResult = await this.command.moveInternal(
      {
        skuId: line.skuId,
        warehouseId: receipt.warehouseId,
        fromLocationId: originLocationId,
        toLocationId: input.toLocationId,
        quantity: input.quantity,
        reason: 'putaway_internal_move',
        journalId: input.journalId,
        idempotencyKey: input.eventKey,
        requireNewEvent: true,
      },
      tx,
    );

    const [log] = await tx
      .insert(wmsTables.inboundWorkLogs)
      .values({
        type: 'PUTAWAY',
        receiptId: receipt.id,
        lineId: line.id,
        skuId: line.skuId,
        warehouseId: receipt.warehouseId,
        fromLocationId: originLocationId,
        toLocationId: input.toLocationId,
        quantity: input.quantity,
        eventId: moveResult.eventId ?? null,
        shelfInput: input.shelfInput ?? null,
      })
      .returning({ id: wmsTables.inboundWorkLogs.id });

    return { skuId: line.skuId, warehouseId: receipt.warehouseId, workLogId: log.id };
  }

  /**
   * 같은 상품의 겹치지 않는 줄들을 적치한다. 교착하지 않게 줄 → 회차 → 재고 → 판매 옵션 → 선반을 먼저 다 잠근다.
   * 같은 트랜잭션에서 이어서 옮길 상품과 선반은 `also` 로 함께 잠근다. 그 선반들은 다른 작업이 함께 쓰지 못한다.
   */
  async putawayLines(
    inputs: readonly PutawayInput[],
    tx: DbTx,
    also: { skuIds: string[]; locationIds: string[] } = { skuIds: [], locationIds: [] },
  ): Promise<{ skuId: string; warehouseId: string; workLogIds: string[] }> {
    const targets = inArray(
      wmsTables.inboundReceiptLines.id,
      inputs.map((input) => input.receiptLineId),
    );
    const found = await tx
      .select({ skuId: wmsTables.inboundReceiptLines.skuId, warehouseId: wmsTables.inboundReceipts.warehouseId })
      .from(wmsTables.inboundReceiptLines)
      .innerJoin(wmsTables.inboundReceipts, eq(wmsTables.inboundReceipts.id, wmsTables.inboundReceiptLines.receiptId))
      .where(targets);
    this.assertAllFound(found, inputs);
    this.requireSameSku(found);
    this.requireSameWarehouse(found);

    const lines = await tx
      .select()
      .from(wmsTables.inboundReceiptLines)
      .where(targets)
      .orderBy(asc(wmsTables.inboundReceiptLines.id))
      .for('update');
    this.assertAllFound(lines, inputs);
    const skuId = this.requireSameSku(lines);

    const receipts: InboundReceipt[] = [];
    for (const receiptId of [...new Set(lines.map((line) => line.receiptId))].sort()) {
      receipts.push(await this.loadReceipt(receiptId, tx));
    }
    const warehouseId = this.requireSameWarehouse(receipts);

    const skuIds = [skuId, ...also.skuIds];
    await acquireStockAvailabilityLocks(
      tx,
      skuIds.map((id) => ({ skuId: id, warehouseId })),
    );
    await lockProductVariantsForSkus(tx, skuIds);
    if (also.locationIds.length > 0) {
      await lockWorkLocations(tx, also.locationIds, 'no key update');
    }

    await lockWorkLocations(tx, [
      ...lines.map((line) => this.requireOrigin(line)),
      ...inputs.map((input) => input.toLocationId),
    ]);

    const workLogIds: string[] = [];
    for (const input of inputs) {
      workLogIds.push((await this.putaway(input, tx)).workLogId);
    }

    return { skuId, warehouseId, workLogIds };
  }

  /** 적치할 자리에 있던 상품을 다른 선반으로 비킨다. 재고·판매 옵션·선반 잠금은 putawayLines 가 먼저 잡는다. */
  async moveAside(input: MoveAsideInput, tx: DbTx): Promise<{ eventId: string | null }> {
    const { skuId, warehouseId, fromLocationId, toLocationId, quantity } = input;
    const to = (await lockWorkLocations(tx, [toLocationId])).get(toLocationId);

    if (!to || to.warehouseId !== warehouseId || !to.isActive || to.isSystem) {
      throw new BadRequestError('이 선반으로는 옮길 수 없어요. 선반을 다시 골라 주세요');
    }

    if ((await this.onHandAt({ skuId, warehouseId, locationId: fromLocationId }, tx)) !== quantity) {
      throw new ConflictError('수량이 달라졌어요. 현재 수량을 확인하고 다시 해 주세요');
    }

    if (quantity === 0) return { eventId: null };

    return this.command.moveInternal(
      {
        skuId,
        warehouseId,
        fromLocationId,
        toLocationId,
        quantity,
        journalId: input.journalId,
        idempotencyKey: input.eventKey,
        requireNewEvent: true,
      },
      tx,
    );
  }

  private assertAllFound(rows: readonly unknown[], inputs: readonly PutawayInput[]): void {
    if (rows.length === 0 || rows.length !== inputs.length) {
      throw new NotFoundError('입고 줄을 찾을 수 없어요');
    }
  }

  private requireSameSku(rows: readonly { skuId: string }[]): string {
    const [skuId, ...others] = new Set(rows.map((row) => row.skuId));
    if (others.length > 0) {
      throw new BadRequestError('같은 상품만 한 번에 적치할 수 있어요');
    }

    return skuId;
  }

  private requireSameWarehouse(rows: readonly { warehouseId: string }[]): string {
    const [warehouseId, ...others] = new Set(rows.map((row) => row.warehouseId));
    if (others.length > 0) {
      throw new BadRequestError('같은 창고에 들어온 물건만 한 번에 적치할 수 있어요');
    }

    return warehouseId;
  }

  /** 오늘(KST) 한 적치를 통째로 되돌린다 — 선반의 물건을 입고존으로 다시 옮기고 적치 대기로 돌린다. */
  async cancelPutaway(input: CancelPutawayInput, tx: DbTx): Promise<{ skuId: string; warehouseId: string }> {
    const logs = wmsTables.inboundWorkLogs;
    const [found] = await tx
      .select({ lineId: logs.lineId })
      .from(logs)
      .where(and(eq(logs.id, input.workLogId), eq(logs.type, 'PUTAWAY')))
      .limit(1);
    if (!found?.lineId) throw new NotFoundError(`적치 기록을 찾을 수 없어요: ${input.workLogId}`);

    const line = await this.lockLine(found.lineId, tx);
    const [log] = await tx
      .select({
        id: logs.id,
        eventId: logs.eventId,
        quantity: logs.quantity,
        warehouseId: logs.warehouseId,
        toLocationId: logs.toLocationId,
        canceledAt: logs.canceledAt,
        today: sql<boolean>`(${logs.timestamp} AT TIME ZONE 'Asia/Seoul')::date = (now() AT TIME ZONE 'Asia/Seoul')::date`,
      })
      .from(logs)
      .where(eq(logs.id, input.workLogId))
      .limit(1)
      .for('update');
    if (!log?.eventId || !log.warehouseId || !log.toLocationId || !log.quantity) {
      throw new NotFoundError(`적치 기록을 찾을 수 없어요: ${input.workLogId}`);
    }
    if (log.canceledAt) throw new ConflictError('이미 취소한 적치예요');
    if (!log.today) throw new BadRequestError('오늘 적치한 것만 취소할 수 있어요');

    await this.lockEvent(log.eventId, tx);
    const onShelf = await this.onHandAt(
      { skuId: line.skuId, warehouseId: log.warehouseId, locationId: log.toLocationId },
      tx,
    );
    if (onShelf < log.quantity) {
      throw new ConflictError('선반에 남은 수량이 모자라요. 이미 출고했거나 옮긴 물건이에요');
    }

    await tx
      .update(wmsTables.inboundReceiptLines)
      .set({ putawayFromOriginQty: line.putawayFromOriginQty - log.quantity })
      .where(eq(wmsTables.inboundReceiptLines.id, line.id));
    const reversal = await this.eventStore.reverseEvent(log.eventId, 'PUTAWAY_CANCEL', tx);
    await tx
      .update(logs)
      .set({ canceledAt: new Date(), canceledBy: input.actorId ?? null, cancelEventId: reversal.id })
      .where(eq(logs.id, log.id));

    return { skuId: line.skuId, warehouseId: log.warehouseId };
  }

  /** 한 번에 한 적치들과 그때 비킨 상품들을 함께 되돌린다. 묶음 적치와 같은 순서로 입고 줄부터 모두 잠근다. */
  async undoPutaways(
    input: { workLogIds: readonly string[]; movedEventIds: readonly string[]; actorId?: string },
    tx: DbTx,
  ): Promise<void> {
    const logs = wmsTables.inboundWorkLogs;
    const lines = wmsTables.inboundReceiptLines;
    await tx
      .select({ id: lines.id })
      .from(lines)
      .where(
        inArray(
          lines.id,
          tx
            .select({ id: sql<string>`${logs.lineId}` })
            .from(logs)
            .where(inArray(logs.id, [...input.workLogIds])),
        ),
      )
      .orderBy(asc(lines.id))
      .for('update');

    const events = wmsTables.stockEvents;
    const moved = await tx
      .select({ skuId: events.skuId, warehouseId: events.toWarehouseId })
      .from(events)
      .where(inArray(events.id, [...input.movedEventIds]));
    const put = await tx
      .select({ skuId: logs.skuId, warehouseId: logs.warehouseId })
      .from(logs)
      .where(inArray(logs.id, [...input.workLogIds]));
    const pairs = [...moved, ...put].flatMap(({ skuId, warehouseId }) =>
      skuId && warehouseId ? [{ skuId, warehouseId }] : [],
    );
    await acquireStockAvailabilityLocks(tx, pairs);
    await lockProductVariantsForSkus(
      tx,
      pairs.map((pair) => pair.skuId),
    );

    for (const workLogId of input.workLogIds) {
      await this.cancelPutaway({ workLogId, actorId: input.actorId }, tx);
    }

    for (const eventId of input.movedEventIds) {
      await this.undoMoveAside(eventId, tx);
    }
  }

  private async undoMoveAside(eventId: string, tx: DbTx): Promise<void> {
    const events = wmsTables.stockEvents;
    const [moved] = await tx
      .select({
        skuId: events.skuId,
        warehouseId: events.toWarehouseId,
        locationId: events.toLocationId,
        quantity: events.quantity,
      })
      .from(events)
      .where(eq(events.id, eventId))
      .for('update');

    if (!moved?.warehouseId || !moved.locationId) {
      throw new NotFoundError(`옮긴 기록을 찾을 수 없어요: ${eventId}`);
    }

    const { skuId, warehouseId, locationId, quantity } = moved;
    const [reversal] = await tx
      .select({ id: events.id })
      .from(events)
      .where(eq(events.reversalOfEventId, eventId))
      .limit(1);

    if (reversal) {
      throw new ConflictError('함께 옮긴 상품을 이미 따로 취소해서 되돌릴 수 없어요');
    }

    if ((await this.onHandAt({ skuId, warehouseId, locationId }, tx)) < quantity) {
      throw new ConflictError('옮긴 상품을 이미 출고했거나 다시 옮겨서 되돌릴 수 없어요');
    }

    await this.eventStore.reverseEvent(eventId, 'PUTAWAY_CANCEL', tx);
  }

  /** 회송 — 원위치 잔량에서 차감(ADJUST_DOWN). 발주 정산은 바꾸지 않는다(스펙 §3.3). */
  async returnLine(input: ReturnLineInput, tx: DbTx): Promise<void> {
    const line = await this.lockLine(input.receiptLineId, tx);
    const receipt = await this.loadReceipt(line.receiptId, tx);
    this.assertExpectedWarehouse(receipt, input.expectedWarehouseId);
    const originLocationId = this.requireOrigin(line);

    if (input.quantity <= 0 || input.quantity > this.remainingAtOrigin(line)) {
      throw new BadRequestException('quantity exceeds origin available');
    }

    // 원장을 바로 줄이는 경로라 고정분 가드를 여기서 지킨다. draft 줄의 예약은 차감 뒤 맞추기가 뒤에서부터 놓는다 —
    // 그 상자를 재고 잠금보다 먼저 잠근다(상자 → 재고).
    await this.eventStore.lockAllocationBoxes(
      [{ skuId: line.skuId, warehouseId: receipt.warehouseId, delta: -input.quantity }],
      tx,
    );
    const onHand = await this.onHandAt(
      { skuId: line.skuId, warehouseId: receipt.warehouseId, locationId: originLocationId },
      tx,
    );
    if (onHand < input.quantity) {
      throw new BadRequestException('insufficient on-hand at origin');
    }
    await this.eventStore.assertRemovable(
      { skuId: line.skuId, warehouseId: receipt.warehouseId, quantity: input.quantity },
      tx,
    );

    await tx
      .update(wmsTables.inboundReceiptLines)
      .set({ returnedQty: line.returnedQty + input.quantity })
      .where(eq(wmsTables.inboundReceiptLines.id, line.id));

    const event = await this.eventStore.createEvent(
      {
        skuId: line.skuId,
        fromWarehouseId: receipt.warehouseId,
        fromLocationId: originLocationId,
        fromState: 'ON_HAND',
        transitionType: 'ADJUST_DOWN',
        quantity: input.quantity,
        occurredAt: new Date(),
        reason: 'RETURN',
        idempotencyKey: input.eventKey,
        requireNewEvent: true,
      },
      tx,
    );
    if (!event) throw new Error(`return event was not created for receipt line ${line.id}`);

    await tx.insert(wmsTables.inboundWorkLogs).values({
      type: 'RETURN',
      receiptId: receipt.id,
      lineId: line.id,
      skuId: line.skuId,
      warehouseId: receipt.warehouseId,
      fromLocationId: originLocationId,
      quantity: input.quantity,
      reason: input.reason,
      eventId: event.id,
    });
  }

  /** 줄마다 고른 선반을 잠그고 확인한다. 선반이 없는 줄은 null. 재고 잠금 뒤에 부른다. */
  private async lockLineShelves(input: RecordArrivalInput, tx: DbTx): Promise<(string | null)[]> {
    const requested = input.lines.map((line) => line.locationId?.toLowerCase() ?? null);
    const locations = await lockWorkLocations(
      tx,
      requested.filter((id) => id !== null),
    );

    for (const id of requested) {
      if (id === null) continue;

      const shelf = locations.get(id);
      const usable = shelf?.warehouseId === input.warehouseId.toLowerCase() && shelf.isActive && !shelf.isSystem;

      if (!usable) {
        throw new BadRequestError('이 선반에는 넣을 수 없어요. 선반을 다시 골라 주세요');
      }
    }

    return requested;
  }

  private async resolveLocation(warehouseId: string, locationId: string | null, tx: DbTx): Promise<string> {
    if (locationId) return locationId;
    await this.location.ensureSystemLocations(warehouseId, tx);
    const inboundZone = await this.location.getSystemLocationByRole(warehouseId, 'inbound_default', tx);
    if (!inboundZone) throw new BadRequestException('입고 기본존이 존재하지 않습니다.');
    return inboundZone.id;
  }

  private async lockEvent(eventId: string, tx: DbTx): Promise<void> {
    await tx
      .select({ id: wmsTables.stockEvents.id })
      .from(wmsTables.stockEvents)
      .where(eq(wmsTables.stockEvents.id, eventId))
      .for('update');
  }

  /** 커널 조작마다 **첫 DB 문장**이어야 한다(회차 라인 잠금 → 원장 잠금 순서; 뒤바뀌면 적치·취소가 교착할 수 있다). */
  private async lockLine(receiptLineId: string, tx: DbTx): Promise<InboundReceiptLine> {
    const [line] = await tx
      .select()
      .from(wmsTables.inboundReceiptLines)
      .where(eq(wmsTables.inboundReceiptLines.id, receiptLineId))
      .limit(1)
      .for('update');
    if (!line) throw new NotFoundException('inbound line not found');
    return line;
  }

  /**
   * 회차 헤더를 `FOR NO KEY UPDATE` 로 잠근다 — 형제 라인 두 건이 동시에 취소될 때 둘 다
   * 「아직 남은 형제가 있다」고 읽어 voided 를 놓치는 경합을 직렬화한다.
   * `FOR UPDATE` 가 아니다: 적치·작업 로그 insert 의 FK `KEY SHARE` 와 교착한다(스펙 §7.1).
   */
  private async loadReceipt(receiptId: string, tx: DbTx): Promise<InboundReceipt> {
    const [receipt] = await tx
      .select()
      .from(wmsTables.inboundReceipts)
      .where(eq(wmsTables.inboundReceipts.id, receiptId))
      .limit(1)
      .for('no key update');
    if (!receipt) throw new NotFoundException('inbound receipt not found');
    return receipt;
  }

  /** 현행 적치와 같은 문구. 회송·취소는 non-null 단언으로 통과시켰으나 도달 불가 경로라 거절로 통일한다(계획서 Global Constraints 3). */
  private requireOrigin(line: InboundReceiptLine): string {
    if (!line.originLocationId) throw new BadRequestException('origin location missing');
    return line.originLocationId;
  }

  private async onHandAt(grain: { skuId: string; warehouseId: string; locationId: string }, tx: DbTx): Promise<number> {
    await acquireStockAvailabilityLocks(tx, [grain]);
    // Read all receipt/custody protection before releasing this line's pending quantity.
    const availability = await this.stockAvailability.getAvailability(
      {
        skuId: grain.skuId,
        warehouseId: grain.warehouseId,
        sourceLocationId: grain.locationId,
      },
      tx,
      { lock: true },
    );
    return availability.onHandQty;
  }
}
