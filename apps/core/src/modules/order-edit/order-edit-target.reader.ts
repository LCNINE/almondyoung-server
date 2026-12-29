import { ConflictException, Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, ne, notInArray, sql } from 'drizzle-orm';
import { NotFoundError } from '@app/shared';
import { DbTx, wmsTables } from '../inventory/schema/inventory.schema';
import { isLivePrint } from '../print-order/services/print-order-board.rules';
import {
  assertShipmentHasNoActiveWaybill,
  assertShipmentHasNoCustodyOrActiveWork,
  loadShipmentAggregate,
} from '../fulfillment/services/shipment-aggregate';
import type { EligibilityLine } from '../fulfillment/services/consolidation-eligibility';
import { readLineQuantities } from '../sales-order/line-quantities/line-quantities.reader';
import { cancellationLineQuantities, lineRemainingSql } from '../sales-order/line-quantities/line-quantities.sql';
import { CHANNEL_CANCEL_REQUEST_REASON } from '../sales-order/channel-cancel-request/channel-cancel-request.types';
import { coreAddedLineSql } from '../sales-order/lines/core-added-line';
import type { OrderEditRefusal } from './order-edit.types';

/** 상자 줄 하나 — 편집 처리기가 읽는 모양 */
export interface ShipmentLineView {
  id: string;
  fulfillmentOrderItemId: string;
  /** 항목에 주문이 없으면 null — 그 줄은 어느 주문 것도 아니다 */
  salesOrderId: string | null;
  skuId: string;
  qty: number;
  reservedQty: number;
  lineVersion: number;
}

/** 커널의 상자 작업 판정 코드 → 현장 문구 */
const BOX_WORK_MESSAGES: Readonly<Record<string, string>> = {
  SHIPMENT_ACTIVE_INVOICE: '송장이 살아 있습니다. 송장을 무효로 한 뒤 다시 하세요',
  SHIPMENT_ACTIVE_WORK_ITEM: '배치 작업 중인 상자입니다. 출고 준비에서 작업에서 뺀 뒤 다시 하세요',
  SHIPMENT_CUSTODY_EXISTS: '집품된 수량이 있습니다. 집품을 되돌린 뒤 다시 하세요',
};

/** 취소 미리보기가 읽는 주문의 돈·줄 — 환불 추정(`calculatePartialCancellationRefund`)과 같은 칸 */
export interface CancelFacts {
  salesChannel: string;
  walletIntentId: string | null;
  /** 커널의 환불 방침(`effectFor`)과 같은 값을 넘기려고 null 을 그대로 둔다 — 계산기가 «총액 없음»으로 가른다 */
  totalAmount: number | null;
  shippingFee: number;
  /** id 순 */
  lines: {
    id: string;
    quantity: number;
    unitPrice: number | null;
    productName: string;
    channelOrderItemId: string | null;
  }[];
}

/** 수기 주문 취소가 그 키로 남긴 취소 — 판매 줄마다 합친 수량(줄 id 순) */
export interface CoreCancellationOfKey {
  id: string;
  lines: { salesOrderLineId: string; channelOrderItemId: string | null; quantity: number }[];
}

/** 그 주문에 이미 남은 취소 — 취소 미리보기의 지문 재료(상자 없는 일부 취소는 상자·인쇄·주문 상태를 바꾸지 않는다) */
export interface CancelHistory {
  /** 판매주문 취소 행 id — 정렬 */
  cancellationIds: string[];
  /** 채널 취소 요청 행(`CHANNEL_CANCEL_REQUEST`) id — 정렬 */
  cancelRequestIds: string[];
  /** 판매 줄마다 이미 취소된 수량 — 줄 id 순, 취소가 없는 줄은 빠진다 */
  cancelledByLine: [string, number][];
}

/** 송장번호 업로드로 올린 송장. `items` 가 비면 담긴 상품을 모르는 송장이다 */
export interface UploadedWaybill {
  id: string;
  items: { salesOrderLineId: string; quantity: number }[];
}

/** 아직 나가지 않은 상자 상태 */
const LIVE_SHIPMENT_STATUSES = ['draft', 'planned', 'recovery_required'] as const;
/** 물러난 상자 — 취소됐거나 합치기로 다른 상자가 대신한다 */
const RETIRED_SHIPMENT_STATUSES = ['canceled', 'superseded'] as const;

/** 새 상자의 받는 분 — 그 주문의 가장 최근 상자에서 */
export interface OrderBoxRecipient {
  shipmentId: string;
  recipientSnapshot: unknown;
  entrancePassword: string | null;
}

/** 보낼 것 더하기의 재발송 판정 재료 — 원래 줄 */
export interface ResendSourceLine {
  id: string;
  variantId: string;
  productName: string;
  quantity: number;
  exchangeReturnLineId: string | null;
  extraSendReason: string | null;
}

/** 편집 대상이 그 주문 것인지와 지문 재료를 읽는다 — 편집 종류 공통. 관문의 트랜잭션 안에서만 부른다 */
@Injectable()
export class OrderEditTargetReader {
  /** CS 단추를 열기 전 주문·줄·출고주문 존재를 한 번에 읽는다. 개인정보는 싣지 않는다. */
  async actionReadinessBase(
    tx: DbTx,
    salesOrderId: string,
  ): Promise<{
    status: string;
    hasLines: boolean;
    lineIds: string[];
    cancelLineIds: string[];
    fulfillmentOrderId: string | null;
    fulfillmentWarehouseId: string | null;
    fulfillmentOrderCount: number;
  } | null> {
    const orders = wmsTables.salesOrders;
    const lines = wmsTables.salesOrderLines;
    const fulfillmentOrders = wmsTables.fulfillmentOrders;
    const [row] = await tx
      .select({
        status: orders.status,
        hasLines: sql<boolean>`exists (
          select 1 from ${lines} where ${lines.salesOrderId} = ${orders.id}
        )`,
        lineIds: sql<string[]>`(
          select coalesce(array_agg(${lines.id} order by ${lines.createdAt}, ${lines.id}), '{}'::uuid[])
          from ${lines}
          where ${lines.salesOrderId} = ${orders.id}
            and ${lineRemainingSql(lines.quantity, lines.id)} > 0
        )`,
        cancelLineIds: sql<string[]>`(
          select coalesce(array_agg(${lines.id}), '{}'::uuid[])
          from ${lines}
          where ${lines.salesOrderId} = ${orders.id}
            and ${lines.exchangeReturnLineId} is null
        )`,
        fulfillmentOrderId: fulfillmentOrders.id,
        fulfillmentWarehouseId: fulfillmentOrders.warehouseId,
        fulfillmentOrderCount: sql<number>`(
          select count(*)::int from ${fulfillmentOrders}
          where ${fulfillmentOrders.salesOrderId} = ${orders.id}
        )`,
      })
      .from(orders)
      .leftJoin(fulfillmentOrders, eq(fulfillmentOrders.salesOrderId, orders.id))
      .where(eq(orders.id, salesOrderId))
      .orderBy(asc(fulfillmentOrders.id))
      .limit(1);

    return row ?? null;
  }

  /** 주문 상태와 그 출고주문 id(주문당 0..1). 주문이 없으면 null */
  async orderState(
    tx: DbTx,
    salesOrderId: string,
  ): Promise<{ status: string; fulfillmentOrderId: string | null } | null> {
    const [order] = await tx
      .select({ status: wmsTables.salesOrders.status })
      .from(wmsTables.salesOrders)
      .where(eq(wmsTables.salesOrders.id, salesOrderId))
      .limit(1);
    if (!order) return null;
    const [fulfillmentOrder] = await tx
      .select({ id: wmsTables.fulfillmentOrders.id })
      .from(wmsTables.fulfillmentOrders)
      .where(eq(wmsTables.fulfillmentOrders.salesOrderId, salesOrderId))
      .limit(1);
    return { status: order.status, fulfillmentOrderId: fulfillmentOrder?.id ?? null };
  }

  /** 출고주문 항목들이 모두 이 주문의 것인가(없는 id 도 «아니다») */
  async itemsInOrder(tx: DbTx, salesOrderId: string, itemIds: string[]): Promise<boolean> {
    const ids = [...new Set(itemIds)];
    if (ids.length === 0) return true;
    const rows = await tx
      .select({ id: wmsTables.fulfillmentOrderItems.id })
      .from(wmsTables.fulfillmentOrderItems)
      .where(
        and(
          inArray(wmsTables.fulfillmentOrderItems.id, ids),
          eq(wmsTables.fulfillmentOrderItems.salesOrderId, salesOrderId),
        ),
      );
    return rows.length === ids.length;
  }

  /** 상품 바꾸기 미리보기의 대상과 취소 뒤 남은 판매 수량을 한 번에 읽는다. */
  async lineRemainingForComposition(tx: DbTx, salesOrderId: string, salesOrderLineId: string): Promise<number | null> {
    const lines = wmsTables.salesOrderLines;
    const [row] = await tx
      .select({ remaining: lineRemainingSql(lines.quantity, lines.id) })
      .from(lines)
      .where(and(eq(lines.id, salesOrderLineId), eq(lines.salesOrderId, salesOrderId)))
      .limit(1);

    return row?.remaining ?? null;
  }

  /** 상자가 이 주문의 것인가 — 줄이 이 주문의 출고주문 항목에 달렸거나, 이 주문의 출고주문을 위해 열린 상자 */
  async shipmentInOrder(tx: DbTx, salesOrderId: string, shipmentId: string): Promise<boolean> {
    const [byLine] = await tx
      .select({ id: wmsTables.shipmentLines.id })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .where(
        and(
          eq(wmsTables.shipmentLines.shipmentId, shipmentId),
          eq(wmsTables.fulfillmentOrderItems.salesOrderId, salesOrderId),
        ),
      )
      .limit(1);
    if (byLine) return true;
    const [byOpened] = await tx
      .select({ id: wmsTables.shipments.id })
      .from(wmsTables.shipments)
      .innerJoin(
        wmsTables.fulfillmentOrders,
        eq(wmsTables.fulfillmentOrders.id, wmsTables.shipments.openedForFulfillmentOrderId),
      )
      .where(and(eq(wmsTables.shipments.id, shipmentId), eq(wmsTables.fulfillmentOrders.salesOrderId, salesOrderId)))
      .limit(1);
    return Boolean(byOpened);
  }

  /**
   * 합치기 출발 상자의 판정 재료 — 상태·입점사 상자 여부·줄 별 «창고 직접 출고 여부»(커널 `consolidate` 의 첫 판정이 보는 값).
   * 상자가 없으면 null, 줄이 없으면 lines 가 빈 배열이다.
   */
  async consolidationEntryFacts(
    tx: DbTx,
    shipmentId: string,
  ): Promise<{
    status: string;
    supplierId: string | null;
    shippingProfileId: string | null;
    lines: EligibilityLine[];
  } | null> {
    const [shipment] = await tx
      .select({
        status: wmsTables.shipments.status,
        supplierId: wmsTables.shipments.supplierId,
        shippingProfileId: wmsTables.shipments.shippingProfileId,
      })
      .from(wmsTables.shipments)
      .where(eq(wmsTables.shipments.id, shipmentId))
      .limit(1);
    if (!shipment) return null;
    const lines = await tx
      .select({
        salesOrderId: wmsTables.fulfillmentOrders.salesOrderId,
        fulfillmentMode: wmsTables.fulfillmentOrders.fulfillmentMode,
        skuStockType: wmsTables.skus.stockType,
        skuProfileId: wmsTables.skus.deliveryProfileId,
      })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .innerJoin(
        wmsTables.fulfillmentOrders,
        eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
      )
      .innerJoin(wmsTables.skus, eq(wmsTables.skus.id, wmsTables.shipmentLines.skuId))
      .where(eq(wmsTables.shipmentLines.shipmentId, shipmentId));
    return { ...shipment, lines };
  }

  /** 상자들의 상태·버전 — 지문 재료. id 순으로 정렬한다 */
  async shipmentVersions(
    tx: DbTx,
    shipmentIds: string[],
  ): Promise<{ id: string; status: string; manifestVersion: number; reservationVersion: number }[]> {
    if (shipmentIds.length === 0) return [];
    const rows = await tx
      .select({
        id: wmsTables.shipments.id,
        status: wmsTables.shipments.status,
        manifestVersion: wmsTables.shipments.manifestVersion,
        reservationVersion: wmsTables.shipments.reservationVersion,
      })
      .from(wmsTables.shipments)
      .where(inArray(wmsTables.shipments.id, [...new Set(shipmentIds)]));
    return rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /** SKU 코드 — 효과 문구용. 없는 id 는 빠진다 */
  async skuCodes(tx: DbTx, skuIds: string[]): Promise<Map<string, string>> {
    const ids = [...new Set(skuIds)];
    if (ids.length === 0) return new Map();
    const rows = await tx
      .select({ id: wmsTables.skus.id, code: wmsTables.skus.code })
      .from(wmsTables.skus)
      .where(inArray(wmsTables.skus.id, ids));
    return new Map(rows.map((row) => [row.id, row.code]));
  }

  /**
   * 상자가 송장·배치 작업·집품 중이면 거절, 아니면 null — 커널의 판정을 그대로 부른다(새 규칙 없음).
   * 커널이 던지는 것은 앱 예외라 트랜잭션을 망가뜨리지 않는다.
   */
  async boxWorkRefusal(tx: DbTx, shipmentId: string): Promise<OrderEditRefusal | null> {
    try {
      const aggregate = await loadShipmentAggregate(tx, shipmentId);
      await assertShipmentHasNoActiveWaybill(tx, shipmentId);
      await assertShipmentHasNoCustodyOrActiveWork(tx, aggregate);
      return null;
    } catch (error) {
      if (error instanceof ConflictException) {
        const body = error.getResponse();
        const code = typeof body === 'object' && body !== null && 'code' in body ? String(body.code) : '';
        const message = BOX_WORK_MESSAGES[code];
        if (message) return { code: 'ORDER_EDIT_BOX_IN_WORK', message };
      }
      throw error;
    }
  }

  /** 상자들의 줄이 닿는 판매주문 id — 정렬·중복 제거 */
  async ordersOfShipments(tx: DbTx, shipmentIds: string[]): Promise<string[]> {
    if (shipmentIds.length === 0) return [];
    const rows = await tx
      .selectDistinct({ salesOrderId: wmsTables.fulfillmentOrderItems.salesOrderId })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .where(
        and(
          inArray(wmsTables.shipmentLines.shipmentId, [...new Set(shipmentIds)]),
          isNotNull(wmsTables.fulfillmentOrderItems.salesOrderId),
        ),
      );
    return rows.flatMap((row) => (row.salesOrderId ? [row.salesOrderId] : [])).sort();
  }

  /**
   * 상자들의 줄이 닿는 판매주문의 주문서 주소(`sales_orders.shipping_address`) — 합치기 커널의 «줄의 주문 받는 분»과 같은 값.
   * 줄마다 한 값(커널이 줄마다 비교한다). 주문이 없는 줄은 null. 읽기만 한다
   */
  async orderAddressesOfShipments(tx: DbTx, shipmentIds: string[]): Promise<unknown[]> {
    if (shipmentIds.length === 0) return [];
    const rows = await tx
      .select({ address: wmsTables.salesOrders.shippingAddress })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .innerJoin(
        wmsTables.fulfillmentOrders,
        eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
      )
      .leftJoin(wmsTables.salesOrders, eq(wmsTables.salesOrders.id, wmsTables.fulfillmentOrders.salesOrderId))
      .where(inArray(wmsTables.shipmentLines.shipmentId, [...new Set(shipmentIds)]));
    return rows.map((row) => row.address);
  }

  /** 상자의 줄 — id 순 */
  async linesOfShipment(tx: DbTx, shipmentId: string): Promise<ShipmentLineView[]> {
    const rows = await tx
      .select({
        id: wmsTables.shipmentLines.id,
        fulfillmentOrderItemId: wmsTables.shipmentLines.fulfillmentOrderItemId,
        salesOrderId: wmsTables.fulfillmentOrderItems.salesOrderId,
        skuId: wmsTables.shipmentLines.skuId,
        qty: wmsTables.shipmentLines.qty,
        reservedQty: wmsTables.shipmentLines.reservedQty,
        lineVersion: wmsTables.shipmentLines.lineVersion,
      })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .where(eq(wmsTables.shipmentLines.shipmentId, shipmentId))
      .orderBy(asc(wmsTables.shipmentLines.id));
    return rows;
  }

  /** 그 주문의 줄이 든 상자 중 아직 나가지 않은 것(draft·planned·recovery_required) — id 순 */
  async liveShipmentsOfOrder(
    tx: DbTx,
    salesOrderId: string,
  ): Promise<{ id: string; status: string; supplierHandoffId: string | null }[]> {
    return tx
      .selectDistinct({
        id: wmsTables.shipments.id,
        status: wmsTables.shipments.status,
        supplierHandoffId: wmsTables.shipments.supplierHandoffId,
      })
      .from(wmsTables.shipments)
      .innerJoin(wmsTables.shipmentLines, eq(wmsTables.shipmentLines.shipmentId, wmsTables.shipments.id))
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .where(
        and(
          eq(wmsTables.fulfillmentOrderItems.salesOrderId, salesOrderId),
          inArray(wmsTables.shipments.status, LIVE_SHIPMENT_STATUSES),
        ),
      )
      .orderBy(asc(wmsTables.shipments.id));
  }

  /** 그 주문의 인쇄 발주 중 취소되지 않은 것의 수 — 읽기만 한다(행을 잠그지 않는다) */
  async livePrintCount(tx: DbTx, salesOrderId: string): Promise<number> {
    const [row] = await tx
      .select({ total: count() })
      .from(wmsTables.printOrders)
      .where(and(eq(wmsTables.printOrders.salesOrderId, salesOrderId), ne(wmsTables.printOrders.status, 'cancelled')));
    return row?.total ?? 0;
  }

  /** 취소 미리보기의 재료 — 채널·결제·총액·배송비와 줄. 주문이 없으면 404. 읽기만 한다 */
  async cancelFacts(tx: DbTx, salesOrderId: string): Promise<CancelFacts> {
    const [order] = await tx
      .select({
        salesChannel: wmsTables.salesOrders.salesChannel,
        walletIntentId: wmsTables.salesOrders.walletIntentId,
        totalAmount: wmsTables.salesOrders.totalAmount,
        shippingFee: wmsTables.salesOrders.shippingFee,
      })
      .from(wmsTables.salesOrders)
      .where(eq(wmsTables.salesOrders.id, salesOrderId))
      .limit(1);
    if (!order) throw new NotFoundError(`Sales order not found: ${salesOrderId}`);
    const lines = await tx
      .select({
        id: wmsTables.salesOrderLines.id,
        quantity: wmsTables.salesOrderLines.quantity,
        unitPrice: wmsTables.salesOrderLines.unitPrice,
        productName: wmsTables.salesOrderLines.productName,
        channelOrderItemId: wmsTables.salesOrderLines.channelOrderItemId,
      })
      .from(wmsTables.salesOrderLines)
      .where(eq(wmsTables.salesOrderLines.salesOrderId, salesOrderId))
      .orderBy(asc(wmsTables.salesOrderLines.id));
    return { ...order, lines };
  }

  /**
   * 주어진 줄 중 이 주문에서 core 가 더한 0원 줄(교환 대체 줄·보낼 것 더하기 줄)의 id — 커널의 돈 없는 판정
   * (`OrderCancellationReader.coreAddedLineIds`)과 같은 술어·같은 0원 조건·같은 모양. 둘을 함께 고친다. 읽기만 한다(행을 잠그지 않는다)
   */
  async coreAddedLineIds(tx: DbTx, salesOrderId: string, lineIds: string[]): Promise<Set<string>> {
    if (lineIds.length === 0) return new Set();
    const t = wmsTables.salesOrderLines;
    // 요청 줄 id 는 SQL 에 넣지 않는다 — uuid 가 아닌 값이 와도 22P02(500)가 아니라 «더한 줄 아님»이 되어 미리보기의 줄 판정으로 간다
    const rows = await tx
      .select({ id: t.id })
      .from(t)
      .where(and(eq(t.salesOrderId, salesOrderId), coreAddedLineSql(sql`${t}`), sql`coalesce(${t.totalPrice}, 0) = 0`));
    const coreAdded = new Set(rows.map((row) => row.id));
    return new Set(lineIds.filter((id) => coreAdded.has(id)));
  }

  /**
   * 이 주문의 보낼 것 더하기 줄 id — 취소 미리보기가 «더한 줄을 따로 취소하라»고 알릴 때만 쓴다. 교환 줄은 빠진다(교환 줄은 취소할 수
   * 없어 따로 취소하라는 안내가 틀리다 — 커널의 교환 줄 거절로 간다). 돈 없는 갈래의 판정은 `coreAddedLineIds` 다. 읽기만 한다
   */
  async extraSendLineIds(tx: DbTx, salesOrderId: string): Promise<Set<string>> {
    const t = wmsTables.salesOrderLines;
    const rows = await tx
      .select({ id: t.id })
      .from(t)
      .where(and(eq(t.salesOrderId, salesOrderId), isNotNull(t.extraSendReason)));
    return new Set(rows.map((row) => row.id));
  }

  /** 살아 있는 인쇄 행(isLivePrint)의 판매 줄 id — 행마다 하나, 정렬. 읽기만 한다 */
  async livePrintLineIds(tx: DbTx, salesOrderId: string): Promise<string[]> {
    const rows = await tx
      .select({
        salesOrderLineId: wmsTables.printOrders.salesOrderLineId,
        status: wmsTables.printOrders.status,
        almondDesignId: wmsTables.printOrders.almondDesignId,
        printFileId: wmsTables.printOrders.printFileId,
      })
      .from(wmsTables.printOrders)
      .where(eq(wmsTables.printOrders.salesOrderId, salesOrderId));
    return rows
      .filter(isLivePrint)
      .map((row) => row.salesOrderLineId)
      .sort();
  }

  /**
   * 인쇄 gate 가 «일부 수량만 취소할 수 없다»로 막는 판매 줄 id — 커널(`PrintOrderCancellationManager.partialLineIds`)과 같은 기준:
   * 인쇄 행이 있고, 운영자가 취소를 마무리한 행(`cancelled` + `cancel_resolved_at`)도 시안·파일이 없는 행도 아니다. 정렬·중복 없음.
   * 읽기만 한다
   */
  async printWholeLineIds(tx: DbTx, salesOrderId: string): Promise<string[]> {
    const rows = await tx
      .select({
        salesOrderLineId: wmsTables.printOrders.salesOrderLineId,
        status: wmsTables.printOrders.status,
        cancelResolvedAt: wmsTables.printOrders.cancelResolvedAt,
        almondDesignId: wmsTables.printOrders.almondDesignId,
        printFileId: wmsTables.printOrders.printFileId,
      })
      .from(wmsTables.printOrders)
      .where(eq(wmsTables.printOrders.salesOrderId, salesOrderId));
    const ids = rows
      .filter((row) => !(row.status === 'cancelled' && row.cancelResolvedAt !== null))
      .filter((row) => row.almondDesignId !== null || row.printFileId !== null)
      .map((row) => row.salesOrderLineId);
    return [...new Set(ids)].sort();
  }

  /** 그 주문에 이미 남은 취소 행·취소 요청 행과 줄마다 취소된 수량. 읽기만 한다(행을 잠그지 않는다) */
  async cancelHistory(tx: DbTx, salesOrderId: string): Promise<CancelHistory> {
    const cancellations = await tx
      .select({ id: wmsTables.salesOrderCancellations.id })
      .from(wmsTables.salesOrderCancellations)
      .where(eq(wmsTables.salesOrderCancellations.salesOrderId, salesOrderId))
      .orderBy(asc(wmsTables.salesOrderCancellations.id));
    const requests = await tx
      .select({ id: wmsTables.salesOrderAmendments.id })
      .from(wmsTables.salesOrderAmendments)
      .where(
        and(
          eq(wmsTables.salesOrderAmendments.salesOrderId, salesOrderId),
          eq(wmsTables.salesOrderAmendments.reasonCode, CHANNEL_CANCEL_REQUEST_REASON),
        ),
      )
      .orderBy(asc(wmsTables.salesOrderAmendments.id));
    const quantities = await readLineQuantities(tx, salesOrderId);
    const cancelledByLine: [string, number][] = [...quantities.values()]
      .filter((line) => line.canceled > 0)
      .map((line): [string, number] => [line.salesOrderLineId, line.canceled])
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return {
      cancellationIds: cancellations.map((row) => row.id),
      cancelRequestIds: requests.map((row) => row.id),
      cancelledByLine,
    };
  }

  /** 임시: WMS 출고가 시작되면 지운다. 이 주문의 무효가 아닌 업로드 송장과 담긴 상품 — id 순. 읽기만 한다 */
  async uploadedWaybills(tx: DbTx, salesOrderId: string): Promise<UploadedWaybill[]> {
    const U = wmsTables.sellmateWaybills;
    const I = wmsTables.sellmateWaybillItems;
    const rows = await tx
      .select({ id: U.id, salesOrderLineId: I.salesOrderLineId, quantity: I.quantity })
      .from(U)
      .leftJoin(I, eq(I.waybillId, U.id))
      .where(and(eq(U.salesOrderId, salesOrderId), isNull(U.voidedAt)))
      .orderBy(asc(U.id), asc(I.salesOrderLineId));
    const byId = new Map<string, UploadedWaybill>();
    for (const { id, salesOrderLineId, quantity } of rows) {
      const waybill = byId.get(id) ?? { id, items: [] };
      if (salesOrderLineId !== null && quantity !== null) waybill.items.push({ salesOrderLineId, quantity });
      byId.set(id, waybill);
    }
    return [...byId.values()];
  }

  /** 그 판매 줄들이 담긴, 아직 나가지 않은 상자(draft·planned·recovery_required) — id 순. 읽기만 한다 */
  async liveShipmentsOfLines(tx: DbTx, salesOrderLineIds: string[]): Promise<{ id: string; status: string }[]> {
    const ids = [...new Set(salesOrderLineIds)];
    if (ids.length === 0) return [];
    return tx
      .selectDistinct({ id: wmsTables.shipments.id, status: wmsTables.shipments.status })
      .from(wmsTables.shipments)
      .innerJoin(wmsTables.shipmentLines, eq(wmsTables.shipmentLines.shipmentId, wmsTables.shipments.id))
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .where(
        and(
          inArray(wmsTables.fulfillmentOrderItems.salesOrderLineId, ids),
          inArray(wmsTables.shipments.status, LIVE_SHIPMENT_STATUSES),
        ),
      )
      .orderBy(asc(wmsTables.shipments.id));
  }

  /**
   * 수기 주문 취소 커널이 그 키(`fulfillmentCommandSourceKey`)로 남긴 취소와 그 줄 — 판매 줄마다 수량을 합친다(상자 단계별 줄이 여럿일 수
   * 있다). 없으면 null. 읽기만 한다
   */
  async coreCancellationOfKey(
    tx: DbTx,
    salesOrderId: string,
    sourceKey: string,
  ): Promise<CoreCancellationOfKey | null> {
    const cancellations = wmsTables.salesOrderCancellations;
    const [cancellation] = await tx
      .select({ id: cancellations.id })
      .from(cancellations)
      .where(
        and(
          eq(cancellations.salesOrderId, salesOrderId),
          sql`${cancellations.metadata}->>'fulfillmentCommandSourceKey' = ${sourceKey}`,
        ),
      )
      .limit(1);
    if (!cancellation) return null;
    const rows = await cancellationLineQuantities(tx, cancellation.id);
    const itemIds = rows.length
      ? await tx
          .select({
            id: wmsTables.salesOrderLines.id,
            channelOrderItemId: wmsTables.salesOrderLines.channelOrderItemId,
          })
          .from(wmsTables.salesOrderLines)
          .where(
            inArray(
              wmsTables.salesOrderLines.id,
              rows.map((row) => row.salesOrderLineId),
            ),
          )
      : [];
    const channelItemOf = new Map(itemIds.map((row) => [row.id, row.channelOrderItemId]));
    const byLine = new Map<string, { salesOrderLineId: string; channelOrderItemId: string | null; quantity: number }>();
    for (const row of rows) {
      byLine.set(row.salesOrderLineId, {
        salesOrderLineId: row.salesOrderLineId,
        channelOrderItemId: channelItemOf.get(row.salesOrderLineId) ?? null,
        quantity: row.quantity,
      });
    }
    const lines = [...byLine.values()].sort((a, b) =>
      a.salesOrderLineId < b.salesOrderLineId ? -1 : a.salesOrderLineId > b.salesOrderLineId ? 1 : 0,
    );
    return { id: cancellation.id, lines };
  }

  /**
   * 이 주문 줄이 담긴, 취소되지 않은 가장 최근 상자(created_at desc, id desc)의 받는 분 — 없으면 null.
   * 합치기로 물러난 상자(superseded)도 빼고, 받는 분이 비어 있는 상자는 받는 분이 될 수 없어 뺀다. 읽기만 한다
   */
  async latestRecipientOfOrder(tx: DbTx, salesOrderId: string): Promise<OrderBoxRecipient | null> {
    const [row] = await tx
      .select({
        shipmentId: wmsTables.shipments.id,
        recipientSnapshot: wmsTables.shipments.recipientSnapshot,
        entrancePassword: wmsTables.shipments.entrancePassword,
      })
      .from(wmsTables.shipments)
      .innerJoin(wmsTables.shipmentLines, eq(wmsTables.shipmentLines.shipmentId, wmsTables.shipments.id))
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .where(
        and(
          eq(wmsTables.fulfillmentOrderItems.salesOrderId, salesOrderId),
          notInArray(wmsTables.shipments.status, [...RETIRED_SHIPMENT_STATUSES]),
          isNotNull(wmsTables.shipments.recipientSnapshot),
        ),
      )
      .orderBy(desc(wmsTables.shipments.createdAt), desc(wmsTables.shipments.id))
      .limit(1);
    return row ?? null;
  }

  /** 주문서의 받는 분 — 주문서 주소·주문일·공동현관 비밀번호. 주문이 없으면 404. 읽기만 한다 */
  async orderRecipient(
    tx: DbTx,
    salesOrderId: string,
  ): Promise<{ shippingAddress: unknown; orderDate: Date; entrancePassword: string | null }> {
    const [order] = await tx
      .select({
        shippingAddress: wmsTables.salesOrders.shippingAddress,
        orderDate: wmsTables.salesOrders.orderDate,
        entrancePassword: wmsTables.salesOrders.entrancePassword,
      })
      .from(wmsTables.salesOrders)
      .where(eq(wmsTables.salesOrders.id, salesOrderId))
      .limit(1);
    if (!order) throw new NotFoundError(`Sales order not found: ${salesOrderId}`);
    return order;
  }

  /** 그 주문의 FO(0..1) — 없으면 null. 읽기만 한다 */
  async fulfillmentOrderOf(tx: DbTx, salesOrderId: string): Promise<{ id: string; warehouseId: string | null } | null> {
    const [row] = await tx
      .select({ id: wmsTables.fulfillmentOrders.id, warehouseId: wmsTables.fulfillmentOrders.warehouseId })
      .from(wmsTables.fulfillmentOrders)
      .where(eq(wmsTables.fulfillmentOrders.salesOrderId, salesOrderId))
      .limit(1);
    return row ?? null;
  }

  /** 그 주문의 줄 중 주어진 id — 재발송 판정용. 다른 주문의 줄·없는 id 는 빠진다. id 순. 읽기만 한다 */
  async orderLinesForResend(tx: DbTx, salesOrderId: string, lineIds: string[]): Promise<ResendSourceLine[]> {
    const ids = [...new Set(lineIds)];
    if (ids.length === 0) return [];
    return tx
      .select({
        id: wmsTables.salesOrderLines.id,
        variantId: wmsTables.salesOrderLines.variantId,
        productName: wmsTables.salesOrderLines.productName,
        quantity: wmsTables.salesOrderLines.quantity,
        exchangeReturnLineId: wmsTables.salesOrderLines.exchangeReturnLineId,
        extraSendReason: wmsTables.salesOrderLines.extraSendReason,
      })
      .from(wmsTables.salesOrderLines)
      .where(and(inArray(wmsTables.salesOrderLines.id, ids), eq(wmsTables.salesOrderLines.salesOrderId, salesOrderId)))
      .orderBy(asc(wmsTables.salesOrderLines.id));
  }

  /** SKU 중 직배(stock_type 'drop_shipped')인 것. 읽기만 한다 */
  async dropShippedSkuIds(tx: DbTx, skuIds: string[]): Promise<Set<string>> {
    const ids = [...new Set(skuIds)];
    if (ids.length === 0) return new Set();
    const rows = await tx
      .select({ id: wmsTables.skus.id })
      .from(wmsTables.skus)
      .where(and(inArray(wmsTables.skus.id, ids), eq(wmsTables.skus.stockType, 'drop_shipped')));
    return new Set(rows.map((row) => row.id));
  }
}
