import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNotNull, notInArray, sql } from 'drizzle-orm';
import { DbService, InjectTypedDb } from '@app/db';
import { BadRequestError, NotFoundError } from '@app/shared';
import { WAYBILL_TERMINAL_STATUSES } from '../../fulfillment/waybill/waybill.constants';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { maskEntranceCode } from '../delivery-message/mask-entrance-code';
import { readOrderFulfillmentPhases } from '../line-quantities/order-fulfillment-phase.reader';
import { SalesOrderExportRowsDto, SalesOrderExportSummaryDto } from './sales-order-export.dto';
import { SALES_ORDER_EXPORT_LIST_LIMIT, SALES_ORDER_EXPORT_PAGE_SIZE } from './sales-order-export.types';

const address = (key: 'recipientName' | 'phone' | 'postalCode' | 'roadAddress' | 'detailAddress' | 'deliveryNote') =>
  sql<string>`coalesce(${wmsTables.salesOrders.shippingAddress}->>${sql.raw(`'${key}'`)}, '')`;

interface LineTracking {
  trackingNos: Set<string>;
  carriers: Set<string>;
}

@Injectable()
export class SalesOrderExportReader {
  constructor(@InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>) {}

  async listMine(requestedBy: string, tx?: DbTx): Promise<SalesOrderExportSummaryDto[]> {
    return this.dbService.run(async (trx) => {
      const E = wmsTables.salesOrderExports;
      const rows = await trx
        .select({
          id: E.id,
          scope: E.scope,
          filter: E.filter,
          orderCount: E.orderCount,
          status: E.status,
          createdAt: E.createdAt,
          downloadedAt: E.downloadedAt,
        })
        .from(E)
        .where(eq(E.requestedBy, requestedBy))
        .orderBy(desc(E.createdAt), desc(E.id))
        .limit(SALES_ORDER_EXPORT_LIST_LIMIT);

      return rows.map((row) => ({
        ...row,
        createdAt: row.createdAt.toISOString(),
        downloadedAt: row.downloadedAt?.toISOString() ?? null,
      }));
    }, tx);
  }

  async rows(id: string, requestedBy: string, page: number, tx?: DbTx): Promise<SalesOrderExportRowsDto> {
    return this.dbService.run(async (trx) => {
      const { salesOrderIds, salesOrderLineIds, totalPages } = await this.pageIds(trx, id, requestedBy, page);

      if (salesOrderIds.length === 0) {
        return { page, totalPages, rows: [] };
      }

      const SO = wmsTables.salesOrders;
      const L = wmsTables.salesOrderLines;
      const [orders, lines, phases, tracking] = await Promise.all([
        trx
          .select({
            id: SO.id,
            orderDate: SO.orderDate,
            salesChannel: SO.salesChannel,
            channelOrderId: SO.channelOrderId,
            displayOrderNo: SO.displayOrderNo,
            status: SO.status,
            customerName: SO.customerName,
            customerPhone: SO.customerPhone,
            recipientName: address('recipientName'),
            phone: address('phone'),
            postalCode: address('postalCode'),
            roadAddress: address('roadAddress'),
            detailAddress: address('detailAddress'),
            deliveryNote: address('deliveryNote'),
            totalAmount: SO.totalAmount,
            shippingFee: SO.shippingFee,
            memo: SO.memo,
          })
          .from(SO)
          .where(inArray(SO.id, salesOrderIds)),
        trx
          .select({
            id: L.id,
            salesOrderId: L.salesOrderId,
            productName: L.productName,
            variantId: L.variantId,
            quantity: L.quantity,
            unitPrice: L.unitPrice,
            totalPrice: L.totalPrice,
          })
          .from(L)
          .where(
            and(
              inArray(L.salesOrderId, salesOrderIds),
              salesOrderLineIds ? inArray(L.id, salesOrderLineIds) : undefined,
            ),
          )
          .orderBy(asc(L.createdAt), asc(L.id)),
        readOrderFulfillmentPhases(trx, salesOrderIds),
        this.trackingByLine(trx, salesOrderIds),
      ]);

      const orderById = new Map(orders.map((order) => [order.id, order]));
      const linesByOrder = new Map<string, typeof lines>();

      for (const line of lines) {
        const list = linesByOrder.get(line.salesOrderId) ?? [];

        list.push(line);
        linesByOrder.set(line.salesOrderId, list);
      }

      const rows = salesOrderIds.flatMap((salesOrderId) => {
        const order = orderById.get(salesOrderId);

        if (!order) {
          return [];
        }

        return (linesByOrder.get(salesOrderId) ?? []).map((line) => {
          const lineTracking = tracking.get(line.id);

          return {
            salesOrderId,
            salesOrderLineId: line.id,
            orderDate: order.orderDate.toISOString(),
            salesChannel: order.salesChannel,
            orderNo: order.displayOrderNo ?? order.channelOrderId,
            channelOrderId: order.channelOrderId,
            displayOrderNo: order.displayOrderNo,
            status: order.status,
            shipmentPhase: phases.get(salesOrderId)?.adminPhase ?? 'preparing',
            customerName: order.customerName,
            recipientName: order.recipientName,
            phone: order.phone || (order.customerPhone ?? ''),
            postalCode: order.postalCode,
            roadAddress: order.roadAddress,
            detailAddress: order.detailAddress,
            deliveryNote: maskEntranceCode(order.deliveryNote).text,
            productName: line.productName,
            variantId: line.variantId,
            quantity: line.quantity,
            unitPrice: line.unitPrice,
            totalPrice: line.totalPrice,
            orderTotalAmount: order.totalAmount,
            shippingFee: order.shippingFee,
            memo: order.memo,
            trackingNos: [...(lineTracking?.trackingNos ?? [])].join(', '),
            carrier: [...(lineTracking?.carriers ?? [])].join(', '),
          };
        });
      });

      return { page, totalPages, rows };
    }, tx);
  }

  private async pageIds(tx: DbTx, id: string, requestedBy: string, page: number) {
    const E = wmsTables.salesOrderExports;
    const [job] = await tx
      .select({ orderCount: E.orderCount, salesOrderLineIds: E.salesOrderLineIds })
      .from(E)
      .where(and(eq(E.id, id), eq(E.requestedBy, requestedBy)))
      .limit(1);

    if (!job) {
      throw new NotFoundError(`Sales order export not found: ${id}`);
    }

    const totalPages = Math.ceil(job.orderCount / SALES_ORDER_EXPORT_PAGE_SIZE);

    if (page > totalPages) {
      throw new BadRequestError(`Page ${page} is out of range (total ${totalPages})`);
    }

    // 2만 건 배열을 쪽마다 통째로 읽지 않게 DB 에서 잘라 온다
    const start = (page - 1) * SALES_ORDER_EXPORT_PAGE_SIZE + 1;
    const end = page * SALES_ORDER_EXPORT_PAGE_SIZE;
    const [slice] = await tx
      .select({
        ids: sql<string[]>`${E.salesOrderIds}[${start}::int:${end}::int]`.mapWith(E.salesOrderIds),
      })
      .from(E)
      .where(eq(E.id, id));

    return { salesOrderIds: slice?.ids ?? [], salesOrderLineIds: job.salesOrderLineIds, totalPages };
  }

  private async trackingByLine(tx: DbTx, salesOrderIds: string[]): Promise<Map<string, LineTracking>> {
    const W = wmsTables.waybills;
    const S = wmsTables.shipments;
    const SL = wmsTables.shipmentLines;
    const FOI = wmsTables.fulfillmentOrderItems;
    const FO = wmsTables.fulfillmentOrders;
    const P = wmsTables.printOrders;
    const [boxed, printed] = await Promise.all([
      tx
        .selectDistinct({ salesOrderLineId: FOI.salesOrderLineId, trackingNo: W.trackingNo, carrier: W.carrier })
        .from(FO)
        .innerJoin(FOI, eq(FOI.fulfillmentOrderId, FO.id))
        .innerJoin(SL, eq(SL.fulfillmentOrderItemId, FOI.id))
        .innerJoin(S, eq(S.id, SL.shipmentId))
        .innerJoin(W, eq(W.shipmentId, S.id))
        .where(
          and(
            inArray(FO.salesOrderId, salesOrderIds),
            notInArray(S.status, ['canceled', 'superseded']),
            notInArray(W.status, [...WAYBILL_TERMINAL_STATUSES]),
            isNotNull(W.trackingNo),
          ),
        )
        .orderBy(asc(W.trackingNo)),
      tx
        .select({ salesOrderLineId: P.salesOrderLineId, trackingNo: P.trackingNumber, carrier: P.carrier })
        .from(P)
        .where(and(inArray(P.salesOrderId, salesOrderIds), isNotNull(P.trackingNumber))),
    ]);
    const byLine = new Map<string, LineTracking>();

    for (const row of [...boxed, ...printed]) {
      if (row.salesOrderLineId === null || row.trackingNo === null) {
        continue;
      }

      const entry = byLine.get(row.salesOrderLineId) ?? { trackingNos: new Set(), carriers: new Set() };

      entry.trackingNos.add(row.trackingNo);

      if (row.carrier) {
        entry.carriers.add(row.carrier);
      }

      byLine.set(row.salesOrderLineId, entry);
    }

    return byLine;
  }
}
