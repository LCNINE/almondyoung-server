import { and, eq, inArray, isNotNull, or } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { EXTRA_SEND_REASONS, ExtraSendReason } from '../../sales-order/lines/core-added-line';
import { uniqueInOrder } from '../services/consolidation-shipment-reads';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const LINE_LOOKUP_CHUNK = 5000;

// 별도인쇄건이 된 까닭. 추가 발송 사유 넷과 교환
export const APART_REASONS = [...EXTRA_SEND_REASONS, 'exchange'] as const;
export type ApartReason = (typeof APART_REASONS)[number];

export interface ApartShipment {
  reasons: ApartReason[];
  // 그 줄을 더한 가장 이른 때. 원래 주문일 대신 이 상자의 주문일이 된다
  addedAt: Date;
}

function apartReasonOf(line: { extraSendReason: ExtraSendReason | null }): ApartReason {
  return line.extraSendReason ?? 'exchange';
}

/**
 * 추가 발송·교환으로 core 가 더한 줄이 든 상자. 고객 주문과 따로 모아 뽑는다(별도인쇄건).
 * 판매주문 품목은 기본키로 찾는다 — 출고 품목의 참조는 문자열이라 조인하면 인덱스를 못 쓴다.
 */
export async function loadApartShipments(trx: DbTx, shipmentIds: string[]): Promise<Map<string, ApartShipment>> {
  const apart = new Map<string, ApartShipment>();

  if (shipmentIds.length === 0) {
    return apart;
  }

  const links = await trx
    .select({
      shipmentId: wmsTables.shipmentLines.shipmentId,
      salesOrderLineId: wmsTables.fulfillmentOrderItems.salesOrderLineId,
    })
    .from(wmsTables.shipmentLines)
    .innerJoin(
      wmsTables.fulfillmentOrderItems,
      eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
    )
    .where(inArray(wmsTables.shipmentLines.shipmentId, shipmentIds));
  const lineIds = uniqueInOrder(
    links.flatMap(({ salesOrderLineId }) =>
      salesOrderLineId && UUID.test(salesOrderLineId) ? [salesOrderLineId] : [],
    ),
  );
  const added = new Map<string, { reason: ApartReason; createdAt: Date }>();

  for (let start = 0; start < lineIds.length; start += LINE_LOOKUP_CHUNK) {
    const rows = await trx
      .select({
        id: wmsTables.salesOrderLines.id,
        extraSendReason: wmsTables.salesOrderLines.extraSendReason,
        createdAt: wmsTables.salesOrderLines.createdAt,
      })
      .from(wmsTables.salesOrderLines)
      .where(
        and(
          inArray(wmsTables.salesOrderLines.id, lineIds.slice(start, start + LINE_LOOKUP_CHUNK)),
          or(
            isNotNull(wmsTables.salesOrderLines.exchangeReturnLineId),
            isNotNull(wmsTables.salesOrderLines.extraSendReason),
          ),
        ),
      );

    for (const row of rows) {
      added.set(row.id, { reason: apartReasonOf(row), createdAt: row.createdAt });
    }
  }

  for (const { shipmentId, salesOrderLineId } of links) {
    const line = salesOrderLineId ? added.get(salesOrderLineId) : undefined;

    if (!line) {
      continue;
    }

    const current = apart.get(shipmentId);

    if (!current) {
      apart.set(shipmentId, { reasons: [line.reason], addedAt: line.createdAt });
      continue;
    }

    if (!current.reasons.includes(line.reason)) {
      current.reasons.push(line.reason);
    }

    if (line.createdAt < current.addedAt) {
      current.addedAt = line.createdAt;
    }
  }

  for (const shipment of apart.values()) {
    shipment.reasons.sort((a, b) => APART_REASONS.indexOf(a) - APART_REASONS.indexOf(b));
  }

  return apart;
}
