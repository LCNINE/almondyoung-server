import { warehouseEndpoint, warehouseRequest } from '../../core/services/warehouse-operation-contract';
import { Injectable } from '@nestjs/common';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { DbService, InjectTypedDb } from '@app/db';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { DbTx, wmsSchema, wmsTables } from '../../schema/inventory.schema';
import type { PurchaseOrder, PurchaseOrderLine } from '../../schema/inventory.schema';
import { InboundReceiptKernel, type RecordArrivalResult } from '../../inbound/kernel/inbound-receipt.kernel';
import { InventoryIdempotencyService } from '../../core/services/inventory-idempotency.service';
import { withStockEventEdits } from '../../core/services/stock-event-edits';
import { PurchaseOrderResponse } from '../dto/purchase-order.dto';
import { PurchaseOrderInspectionDto } from '../dto/purchase-order/purchase-order-response.dto';
import {
  CancelPurchaseOrderReceiptLineDto,
  InspectPurchaseOrderDto,
  PurchaseOrderInspectionResultDto,
  PurchaseOrderReceiptCancelResponseDto,
  PurchaseOrderReceiptResponseDto,
  ReceivePurchaseOrderDto,
  ShortClosePurchaseOrderLineDto,
  UpdateLineExpectedArrivalDto,
} from '../dto/purchase-order/receiving.dto';
import { PurchaseOrderHeaderDeriver } from './purchase-order-header.deriver';
import { PurchaseOrderReader } from './purchase-order.reader';
import { acceptsChanges, outstandingQty, overReceivableMessage, receivableQty } from './purchase-order-status.rules';
import { planInspection } from './purchase-order-inspection.rules';

const STATUS_LABEL = {
  created: '생성됨',
  confirmed: '확정됨',
  received: '입고완료',
  cancelled: '취소됨',
} as const;

import { ProductSellableQuantityService } from '../../product-sellable-quantity/services/product-sellable-quantity.service';

interface ReceiptLink {
  poId: string;
  skuId: string;
  eventId: string | null;
}

/**
 * 발주 수령 정산. 현장 작업(회차·원장)은 입고 커널에 맡기고 발주 라인 카운터와 링크를 원자적으로 갱신한다.
 *
 * 잠금 순서는 (취소면 재고 기록의 수정 잠금 →) 발주 행 FOR UPDATE → 요청 라인 FOR UPDATE(sku_id 오름차순) → 커널의 회차 라인 FOR UPDATE →
 * 회차 헤더 FOR NO KEY UPDATE다. 모든 public 메서드는 전달받은 tx를 마지막 인자로 전파한다.
 */
@Injectable()
export class PurchaseOrderReceivingManager {
  constructor(
    @InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>,
    private readonly kernel: InboundReceiptKernel,
    private readonly idempotency: InventoryIdempotencyService,
    private readonly headerDeriver: PurchaseOrderHeaderDeriver,
    private readonly reader: PurchaseOrderReader,
    private readonly productSellableQuantity: ProductSellableQuantityService,
  ) {}

  async receive(
    poId: string,
    dto: ReceivePurchaseOrderDto,
    tx?: DbTx,
    actorId?: string,
  ): Promise<PurchaseOrderReceiptResponseDto> {
    return this.idempotency.withIdempotency(
      warehouseEndpoint('purchase_order.receive', dto),
      dto.idempotencyKey,
      warehouseRequest({ poId, ...dto } as ReceivePurchaseOrderDto, actorId),
      async (trx) => {
        const po = await this.lockReceivableHeader(trx, poId, dto.warehouseId);

        const skuIds = [...new Set(dto.lines.map((line) => line.skuId))].sort();
        const lockedLines = await this.lockLines(trx, poId, skuIds);
        const lineBySku = new Map(lockedLines.map((line) => [line.skuId, line]));
        for (const requested of dto.lines) {
          const outstanding = this.assertReceivable(lineBySku.get(requested.skuId), requested.skuId);
          if (requested.quantity > outstanding) {
            throw new ConflictError(`남은 수량 ${outstanding}개를 넘습니다 — 넘는 분량은 간편입고로 받으세요`);
          }
        }

        const arrival = await this.receiveLocked(
          trx,
          poId,
          lineBySku,
          {
            warehouseId: dto.warehouseId,
            locationId: dto.locationId,
            supplierId: po.supplierId,
            lines: dto.lines,
            eventKeyBase: `${warehouseEndpoint('purchase_order.receive', dto)}:${dto.idempotencyKey}`,
          },
          actorId,
        );

        await this.headerDeriver.refresh(poId, trx);
        await this.productSellableQuantity.recalculateAndPublishForSkus(skuIds, trx);
        return {
          receiptId: arrival.receipt.id,
          poId,
          lines: arrival.lines.map((line) => ({
            receiptLineId: line.id,
            skuId: line.skuId,
            quantity: line.quantity,
          })),
        };
      },
      tx,
    );
  }

  async inspect(
    poId: string,
    dto: InspectPurchaseOrderDto,
    tx?: DbTx,
    actorId?: string,
  ): Promise<PurchaseOrderInspectionResultDto> {
    const endpoint = warehouseEndpoint('purchase_order.inspect', dto);

    return this.idempotency.withIdempotency(
      endpoint,
      dto.idempotencyKey,
      warehouseRequest({ poId, ...dto } as InspectPurchaseOrderDto, actorId),
      async (trx) => {
        const po = await this.lockReceivableHeader(trx, poId, dto.warehouseId);

        const skuIds = [...new Set(dto.lines.map((line) => line.skuId))].sort();
        const lockedLines = await this.lockLines(trx, poId, skuIds);
        const lineBySku = new Map(lockedLines.map((line) => [line.skuId, line]));
        const plan = planInspection(
          dto.lines.map((line) => ({
            skuId: line.skuId,
            outstanding: this.assertReceivable(lineBySku.get(line.skuId), line.skuId),
            countedQty: line.countedQty,
            reason: line.reason,
          })),
        );

        const arrival =
          plan.receive.length > 0
            ? await this.receiveLocked(
                trx,
                poId,
                lineBySku,
                {
                  warehouseId: dto.warehouseId,
                  supplierId: po.supplierId,
                  lines: plan.receive,
                  eventKeyBase: `${endpoint}:${dto.idempotencyKey}`,
                },
                actorId,
              )
            : null;
        const extraArrival =
          plan.extra.length > 0
            ? await this.kernel.recordArrival(
                {
                  source: 'direct',
                  method: 'simple',
                  actorId,
                  warehouseId: dto.warehouseId,
                  reason: 'po_inspection_extra',
                  lines: plan.extra.map((line, index) => ({
                    skuId: line.skuId,
                    quantity: line.quantity,
                    eventKey: `${warehouseEndpoint('purchase_order.inspect_extra', dto)}:${dto.idempotencyKey}:${index}`,
                  })),
                },
                trx,
              )
            : null;

        const [inspection] = await trx
          .insert(wmsTables.purchaseOrderInspections)
          .values({
            poId,
            warehouseId: dto.warehouseId,
            inspectedBy: actorId ?? null,
            inspectedAt: sql`clock_timestamp()`,
            receiptId: arrival?.receipt.id ?? null,
            extraReceiptId: extraArrival?.receipt.id ?? null,
          })
          .returning();
        if (plan.discrepancies.length > 0) {
          await trx
            .insert(wmsTables.purchaseOrderInspectionDiscrepancies)
            .values(plan.discrepancies.map((line) => ({ inspectionId: inspection.id, ...line })));
        }

        await this.headerDeriver.refresh(poId, trx);
        if (plan.receive.length > 0) {
          await this.productSellableQuantity.recalculateAndPublishForSkus(
            plan.receive.map((line) => line.skuId).sort(),
            trx,
          );
        }

        return {
          inspectionId: inspection.id,
          poId,
          receiptId: inspection.receiptId,
          extraReceiptId: inspection.extraReceiptId,
          lines: dto.lines.map((line) => {
            const discrepancy = plan.discrepancies.find((candidate) => candidate.skuId === line.skuId);

            return {
              skuId: line.skuId,
              receivedQty: plan.receive.find((candidate) => candidate.skuId === line.skuId)?.quantity ?? 0,
              extraQty: plan.extra.find((candidate) => candidate.skuId === line.skuId)?.quantity ?? 0,
              discrepancy: discrepancy
                ? { kind: discrepancy.kind, reason: discrepancy.reason, quantity: discrepancy.quantity }
                : null,
            };
          }),
        };
      },
      tx,
    );
  }

  async setSupplierNotified(
    inspectionId: string,
    notified: boolean,
    userId: string,
    tx?: DbTx,
  ): Promise<PurchaseOrderInspectionDto> {
    return this.dbService.run(async (trx) => {
      const inspections = wmsTables.purchaseOrderInspections;
      const [exists] = await trx
        .select({ id: inspections.id })
        .from(inspections)
        .where(eq(inspections.id, inspectionId))
        .limit(1)
        .for('update');
      if (!exists) throw new NotFoundError(`검수를 찾을 수 없습니다: ${inspectionId}`);

      if (notified) {
        await trx
          .update(inspections)
          .set({ supplierNotifiedAt: new Date(), supplierNotifiedBy: userId })
          .where(and(eq(inspections.id, inspectionId), isNull(inspections.supplierNotifiedAt)));
      } else {
        await trx
          .update(inspections)
          .set({ supplierNotifiedAt: null, supplierNotifiedBy: null })
          .where(eq(inspections.id, inspectionId));
      }

      return this.reader.findInspection(inspectionId, trx);
    }, tx);
  }

  async cancelReceiptLine(
    receiptLineId: string,
    dto: CancelPurchaseOrderReceiptLineDto,
    tx?: DbTx,
    actorId?: string,
  ): Promise<PurchaseOrderReceiptCancelResponseDto> {
    const endpoint = warehouseEndpoint('purchase_order.receipt.cancel', dto);
    const { quantity, lastEditId, expectedWarehouseId } = dto;

    // 새로 생긴 선택값이 없으면 본문 모양이 예전과 같아야 배포 전에 보낸 요청의 재시도가 같은 요청으로 읽힌다.
    return this.idempotency.withIdempotency(
      endpoint,
      dto.idempotencyKey,
      dto.contractVersion === 2
        ? warehouseRequest({ ...dto, receiptLineId } as CancelPurchaseOrderReceiptLineDto, actorId)
        : {
            receiptLineId,
            ...(quantity !== undefined && { quantity }),
            ...(lastEditId !== undefined && { lastEditId }),
            ...(expectedWarehouseId !== undefined && { expectedWarehouseId }),
          },
      async (trx) => {
        const link = await this.findReceiptLink(receiptLineId, trx);
        const edit = { eventIds: link.eventId ? [link.eventId] : [], work: '입고 취소' as const, actorId, lastEditId };

        return withStockEventEdits(trx, edit, async () => {
          const { line } = await this.lockLinkedOrder(link, trx);
          const cancelled = await this.kernel.cancelLine(
            {
              receiptLineId,
              quantity,
              eventKey: `${endpoint}:${dto.idempotencyKey}`,
              expectedWarehouseId,
              expected: { source: 'purchase_order' },
            },
            trx,
          );
          await this.settleReceivedQty(line, -cancelled.quantity, trx);

          return { poId: link.poId, skuId: link.skuId, quantity: cancelled.quantity, receiptLineId };
        });
      },
      tx,
    );
  }

  /** 발주로 받은 줄의 수량을 고친다. 늘리면 발주에 남은 수량까지만 받는다. 재고 기록의 수정 잠금은 부르는 쪽이 잡는다. */
  async changeReceiptLineQuantity(
    { receiptLineId, delta, eventKey }: { receiptLineId: string; delta: number; eventKey: string },
    tx: DbTx,
  ): Promise<void> {
    const { po, line } = await this.lockLinkedOrder(await this.findReceiptLink(receiptLineId, tx), tx);
    const remaining = receivableQty(po.status, line);
    const change = {
      receiptLineId,
      quantity: Math.abs(delta),
      eventKey,
      expected: { source: 'purchase_order' as const },
    };

    if (delta > remaining) {
      throw new ConflictError(overReceivableMessage(remaining));
    }

    if (delta > 0) {
      await this.kernel.increaseLine(change, tx);
    } else {
      await this.kernel.cancelLine(change, tx);
    }

    await this.settleReceivedQty(line, delta, tx);
  }

  /** 발주로 받은 줄을 고치기 전에 발주와 발주 줄을 먼저 잠근다. */
  async lockReceiptLineOrder(receiptLineId: string, tx: DbTx): Promise<void> {
    await this.lockLinkedOrder(await this.findReceiptLink(receiptLineId, tx), tx);
  }

  /** 발주로 받은 줄을 앞으로 더 늘릴 수 있는 수량. 발주 입고가 아니면 null */
  async receivableForReceiptLine(receiptLineId: string, tx: DbTx): Promise<number | null> {
    const links = wmsTables.purchaseOrderReceiptLines;
    const orders = wmsTables.purchaseOrders;
    const lines = wmsTables.purchaseOrderLines;
    const [found] = await tx
      .select({ status: orders.status, line: lines })
      .from(links)
      .innerJoin(orders, eq(orders.id, links.poId))
      .innerJoin(lines, and(eq(lines.poId, links.poId), eq(lines.skuId, links.skuId)))
      .where(eq(links.receiptLineId, receiptLineId))
      .limit(1);

    return found ? receivableQty(found.status, found.line) : null;
  }

  async shortCloseLine(
    poId: string,
    skuId: string,
    dto: ShortClosePurchaseOrderLineDto,
    userId: string,
    tx?: DbTx,
  ): Promise<PurchaseOrderResponse> {
    return this.dbService.run(async (trx) => {
      const po = await this.lockHeader(trx, poId);
      if (po.status === 'cancelled') throw new ConflictError('취소된 발주입니다');
      const [line] = await this.lockLines(trx, poId, [skuId]);
      if (!line) throw new NotFoundError(`발주에 없는 품목입니다: ${skuId}`);
      if (line.status === 'requested') throw new ConflictError('아직 주문 전인 품목입니다');
      if (line.status === 'unavailable') throw new ConflictError('발주 불가로 종결된 품목입니다');
      if (line.closedAt !== null) throw new ConflictError('이미 잔량 포기된 품목입니다');
      if (outstandingQty(line) === 0) throw new ConflictError('이미 전량 입고된 품목입니다');

      await trx
        .update(wmsTables.purchaseOrderLines)
        .set({ closedReason: dto.reason, closedAt: new Date(), closedBy: userId })
        .where(and(eq(wmsTables.purchaseOrderLines.poId, poId), eq(wmsTables.purchaseOrderLines.skuId, skuId)));
      await this.headerDeriver.refresh(poId, trx);
      await this.productSellableQuantity.recalculateAndPublishForSkus([skuId], trx);

      return this.reader.findById(poId, trx);
    }, tx);
  }

  async updateLineExpectedArrival(
    poId: string,
    skuId: string,
    dto: UpdateLineExpectedArrivalDto,
    tx?: DbTx,
  ): Promise<PurchaseOrderResponse> {
    return this.dbService.run(async (trx) => {
      const po = await this.lockHeader(trx, poId);
      if (!acceptsChanges(po.status)) {
        throw new ConflictError(`${STATUS_LABEL[po.status]} 발주는 예정일을 수정할 수 없습니다`);
      }
      const [line] = await this.lockLines(trx, poId, [skuId]);
      if (!line) throw new NotFoundError(`발주에 없는 품목입니다: ${skuId}`);
      if (line.status !== 'requested' && outstandingQty(line) === 0) {
        throw new ConflictError('더 받을 것이 없는 품목은 예정일을 수정할 수 없습니다');
      }

      if (line.expectedArrival === dto.expectedArrival) {
        return this.reader.findById(poId, trx);
      }

      await trx
        .update(wmsTables.purchaseOrderLines)
        .set({ expectedArrival: dto.expectedArrival })
        .where(and(eq(wmsTables.purchaseOrderLines.poId, poId), eq(wmsTables.purchaseOrderLines.skuId, skuId)));
      await this.productSellableQuantity.recalculateAndPublishForSkus([skuId], trx);

      return this.reader.findById(poId, trx);
    }, tx);
  }

  private async findReceiptLink(receiptLineId: string, tx: DbTx): Promise<ReceiptLink> {
    const links = wmsTables.purchaseOrderReceiptLines;
    const receiptLines = wmsTables.inboundReceiptLines;
    const [link] = await tx
      .select({ poId: links.poId, skuId: links.skuId, eventId: receiptLines.eventId })
      .from(links)
      .innerJoin(receiptLines, eq(receiptLines.id, links.receiptLineId))
      .where(eq(links.receiptLineId, receiptLineId))
      .limit(1);
    if (!link) throw new NotFoundError('발주 입고 라인이 아닙니다');

    return link;
  }

  private async lockLinkedOrder({ poId, skuId }: ReceiptLink, tx: DbTx) {
    const po = await this.lockHeader(tx, poId);
    const [line] = await this.lockLines(tx, poId, [skuId]);
    if (!line) throw new Error(`linked purchase order line vanished: ${poId}/${skuId}`);

    return { po, line };
  }

  private async settleReceivedQty(line: PurchaseOrderLine, delta: number, tx: DbTx): Promise<void> {
    const lines = wmsTables.purchaseOrderLines;
    await tx
      .update(lines)
      .set({ receivedQty: line.receivedQty + delta })
      .where(and(eq(lines.poId, line.poId), eq(lines.skuId, line.skuId)));
    await this.headerDeriver.refresh(line.poId, tx);
    await this.productSellableQuantity.recalculateAndPublishForSkus([line.skuId], tx);
  }

  private async lockReceivableHeader(tx: DbTx, poId: string, warehouseId: string): Promise<PurchaseOrder> {
    const po = await this.lockHeader(tx, poId);
    if (po.status === 'cancelled') throw new ConflictError('취소된 발주입니다');
    if (po.sourceWarehouseId === warehouseId) return po;

    const [warehouse] = await tx
      .select({ name: wmsTables.warehouses.name })
      .from(wmsTables.warehouses)
      .where(eq(wmsTables.warehouses.id, po.sourceWarehouseId))
      .limit(1);
    throw new BadRequestError(`이 발주는 ${warehouse?.name ?? po.sourceWarehouseId}에서 받습니다`);
  }

  /** 받을 수 있는 실발주 라인인지 보고 남은 수량을 돌려준다. */
  private assertReceivable(line: PurchaseOrderLine | undefined, skuId: string): number {
    if (!line) throw new NotFoundError(`발주에 없는 품목입니다: ${skuId}`);
    if (line.status === 'requested') throw new ConflictError(`아직 주문 전인 품목입니다: ${skuId}`);
    if (line.status === 'unavailable') throw new ConflictError(`발주 불가로 종결된 품목입니다: ${skuId}`);
    if (line.closedAt !== null) throw new ConflictError(`잔량 포기된 품목입니다: ${skuId}`);

    const outstanding = outstandingQty(line);
    if (outstanding === 0) throw new ConflictError(`이미 전량 입고된 품목입니다: ${skuId}`);

    return outstanding;
  }

  private async receiveLocked(
    tx: DbTx,
    poId: string,
    lineBySku: Map<string, PurchaseOrderLine>,
    input: {
      warehouseId: string;
      locationId?: string;
      supplierId: string | null;
      lines: { skuId: string; quantity: number; memo?: string }[];
      eventKeyBase: string;
    },
    actorId?: string,
  ): Promise<RecordArrivalResult> {
    const arrival = await this.kernel.recordArrival(
      {
        source: 'purchase_order',
        actorId,
        warehouseId: input.warehouseId,
        locationId: input.locationId,
        reason: 'planned_inbound',
        lines: input.lines.map((line, index) => ({
          skuId: line.skuId,
          quantity: line.quantity,
          memo: line.memo,
          eventKey: `${input.eventKeyBase}:${index}`,
          unitCost: lineBySku.get(line.skuId)?.unitPrice ?? undefined,
          supplierId: input.supplierId,
        })),
      },
      tx,
    );

    await tx
      .insert(wmsTables.purchaseOrderReceiptLines)
      .values(arrival.lines.map((line) => ({ poId, skuId: line.skuId, receiptLineId: line.id })));
    for (const received of arrival.lines) {
      const line = lineBySku.get(received.skuId);
      if (!line) throw new Error(`validated purchase order line vanished under lock: ${poId}/${received.skuId}`);

      await tx
        .update(wmsTables.purchaseOrderLines)
        .set({ receivedQty: line.receivedQty + received.quantity })
        .where(
          and(eq(wmsTables.purchaseOrderLines.poId, poId), eq(wmsTables.purchaseOrderLines.skuId, received.skuId)),
        );
    }

    return arrival;
  }

  private async lockHeader(tx: DbTx, poId: string) {
    const [po] = await tx
      .select()
      .from(wmsTables.purchaseOrders)
      .where(eq(wmsTables.purchaseOrders.id, poId))
      .limit(1)
      .for('update');
    if (!po) throw new NotFoundError(`발주를 찾을 수 없습니다: ${poId}`);
    return po;
  }

  /** 같은 발주의 여러 요청이 SKU 배열 순서가 달라도 같은 순서로 잠근다. */
  private lockLines(tx: DbTx, poId: string, skuIds: string[]): Promise<PurchaseOrderLine[]> {
    if (skuIds.length === 0) return Promise.resolve([]);
    return tx
      .select()
      .from(wmsTables.purchaseOrderLines)
      .where(and(eq(wmsTables.purchaseOrderLines.poId, poId), inArray(wmsTables.purchaseOrderLines.skuId, skuIds)))
      .orderBy(wmsTables.purchaseOrderLines.skuId)
      .for('update');
  }
}
