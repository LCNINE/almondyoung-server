import { and, asc, desc, eq, gte, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import { salesOrderContacts } from '../../customer-service/schema/customer-service.schema';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { cancelledLineEvents } from '../line-quantities/line-quantities.sql';
import { OrderCsRecordDto, OrderCsRecordType } from './order-work-view.dto';

export type OrderCsRecord = OrderCsRecordDto & { salesOrderId: string };

const CANCEL_REASON_OUT_OF_STOCK = 'OUT_OF_STOCK';

const AMENDMENT_TYPE: Record<string, OrderCsRecordType> = {
  shipping_address_change: 'address',
  replace_product: 'product_change',
  add_product: 'order_edit',
  quantity_correction: 'order_edit',
  amount_correction: 'order_edit',
  unmatched_line: 'order_edit',
};

const EXTRA_SEND_NOTE: Record<string, string> = {
  missing: '누락 재발송',
  damaged: '파손 재발송',
  sample: '샘플 더 보내기',
  service: '서비스 더 보내기',
};
const LINE_COMPOSITION_MATCHING_REASON = 'LINE_COMPOSITION_MATCHING_APPLIED';

/** 주문에 남은 C/S 처리 기록을 시간 순으로. 자유 글(상담 내용·메모)은 싣지 않는다 */
export async function selectOrderCsRecords(tx: DbTx, ids: string[]): Promise<OrderCsRecord[]> {
  const groups = await Promise.all([
    contacts(tx, ids),
    amendments(tx, ids),
    recipientRevisions(tx, ids),
    waybillChanges(tx, ids),
    cancellations(tx, ids),
    returns(tx, ids),
  ]);

  return groups.flat().sort((a, b) => a.at.localeCompare(b.at) || a.key.localeCompare(b.key));
}

async function contacts(tx: DbTx, ids: string[]): Promise<OrderCsRecord[]> {
  const C = salesOrderContacts;
  const rows = await tx
    .select({
      id: C.id,
      salesOrderId: C.salesOrderId,
      followUpOn: C.followUpOn,
      authorId: C.authorId,
      createdAt: C.createdAt,
    })
    .from(C)
    .where(inArray(C.salesOrderId, ids))
    .orderBy(desc(C.createdAt), desc(C.id));
  const latest = new Set<string>();

  return rows.map((row) => {
    // 다시 연락할 날은 가장 최근 기록의 것만 유효하다
    const isLatest = !latest.has(row.salesOrderId);
    latest.add(row.salesOrderId);

    return {
      key: `contact:${row.id}`,
      salesOrderId: row.salesOrderId,
      type: 'consult',
      done: !isLatest || row.followUpOn === null,
      salesOrderLineId: null,
      shipmentIds: null,
      at: row.createdAt.toISOString(),
      actorId: row.authorId,
    };
  });
}

async function amendments(tx: DbTx, ids: string[]): Promise<OrderCsRecord[]> {
  const A = wmsTables.salesOrderAmendments;
  const rows = await tx
    .select({
      id: A.id,
      salesOrderId: A.salesOrderId,
      status: A.status,
      reasonCode: A.reasonCode,
      deltas: A.deltas,
      createdBy: A.createdBy,
      occurredAt: A.occurredAt,
    })
    .from(A)
    .where(and(inArray(A.salesOrderId, ids), inArray(A.status, ['applied', 'pending', 'dismissed', 'superseded'])));

  return rows.flatMap((row) => {
    const records = new Map<string, OrderCsRecord>();

    for (const delta of deltasOf(row.deltas)) {
      if (delta.type === 'line_composition') {
        if (
          row.status !== 'applied' ||
          row.reasonCode === LINE_COMPOSITION_MATCHING_REASON ||
          (delta.outcome !== null && delta.outcome !== 'applied') ||
          delta.salesOrderLineId === null
        ) {
          continue;
        }

        const key = `amendment:${row.id}:product_change:${delta.salesOrderLineId}`;
        records.set(key, {
          key,
          salesOrderId: row.salesOrderId,
          type: 'product_change',
          done: true,
          salesOrderLineId: delta.salesOrderLineId,
          shipmentIds: null,
          at: row.occurredAt.toISOString(),
          actorId: row.createdBy,
        });
        continue;
      }

      if (delta.type === 'extra_send') {
        if (row.status !== 'applied' || (delta.outcome !== null && delta.outcome !== 'applied')) {
          continue;
        }

        const label = delta.reason === null ? null : EXTRA_SEND_NOTE[delta.reason];
        if (!label) {
          continue;
        }

        for (const line of extraSendLinesOf(delta.lines)) {
          const key = `extra-send:${row.id}:${line.salesOrderLineId}`;
          records.set(key, {
            key,
            salesOrderId: row.salesOrderId,
            type: 'order_edit',
            done: true,
            salesOrderLineId: line.resendOfLineId ?? line.salesOrderLineId,
            shipmentIds: null,
            at: row.occurredAt.toISOString(),
            actorId: row.createdBy,
            note: `${label} ${line.quantity}개`,
          });
        }
        continue;
      }

      const type = AMENDMENT_TYPE[delta.type];
      const applied = delta.outcome === 'applied';

      // 다음 변경이 대체한 기록은 이미 적용된 것만 이력이다
      if (!type || (row.status === 'superseded' && !applied)) {
        continue;
      }

      const key = `amendment:${row.id}:${type}:${delta.salesOrderLineId ?? ''}`;
      const done = applied || row.status !== 'pending';

      records.set(key, {
        key,
        salesOrderId: row.salesOrderId,
        type,
        done: done && (records.get(key)?.done ?? true),
        salesOrderLineId: delta.salesOrderLineId,
        shipmentIds: null,
        at: row.occurredAt.toISOString(),
        actorId: row.createdBy,
      });
    }

    return [...records.values()];
  });
}

function deltasOf(deltas: unknown) {
  if (!Array.isArray(deltas)) {
    return [];
  }

  return deltas.flatMap((delta: unknown) => {
    if (typeof delta !== 'object' || delta === null || !('type' in delta) || typeof delta.type !== 'string') {
      return [];
    }

    return [
      {
        type: delta.type,
        outcome: 'outcome' in delta ? delta.outcome : null,
        salesOrderLineId:
          'salesOrderLineId' in delta && typeof delta.salesOrderLineId === 'string' ? delta.salesOrderLineId : null,
        reason: 'reason' in delta && typeof delta.reason === 'string' ? delta.reason : null,
        lines: 'lines' in delta ? delta.lines : null,
      },
    ];
  });
}

function extraSendLinesOf(lines: unknown) {
  if (!Array.isArray(lines)) {
    return [];
  }

  return lines.flatMap((line: unknown) => {
    if (
      typeof line !== 'object' ||
      line === null ||
      !('salesOrderLineId' in line) ||
      typeof line.salesOrderLineId !== 'string' ||
      !('quantity' in line) ||
      typeof line.quantity !== 'number' ||
      !Number.isSafeInteger(line.quantity) ||
      line.quantity <= 0
    ) {
      return [];
    }

    return [
      {
        salesOrderLineId: line.salesOrderLineId,
        resendOfLineId:
          'resendOfLineId' in line && typeof line.resendOfLineId === 'string' ? line.resendOfLineId : null,
        quantity: line.quantity,
      },
    ];
  });
}

type BoxChange = {
  operationId: string;
  type: string;
  status: string;
  operatorId: string;
  createdAt: Date;
  shipmentId: string;
  role: string;
  itemId: string;
};

/**
 * 상자를 나눈 뒤에도 남도록 지금 상자가 아니라 작업 당시 담겨 있던 줄로 잇는다.
 * 고친 상자에서 나중에 나뉘거나 합쳐진 상자도 그 줄이 옮겨 간 곳이므로 같이 본다.
 */
async function recipientRevisions(tx: DbTx, ids: string[]): Promise<OrderCsRecord[]> {
  const {
    fulfillmentOrders: FO,
    fulfillmentOrderItems: FOI,
    shipmentOperationMembers: OM,
    shipmentOperations: O,
  } = wmsTables;
  const items = await tx
    .select({
      id: FOI.id,
      salesOrderId: FO.salesOrderId,
      salesOrderLineId: FOI.salesOrderLineId,
      createdAt: FO.createdAt,
    })
    .from(FOI)
    .innerJoin(FO, eq(FO.id, FOI.fulfillmentOrderId))
    .where(inArray(FO.salesOrderId, ids));

  if (items.length === 0) {
    return [];
  }

  const itemById = new Map(items.map((item) => [item.id, item]));
  const since = new Date(Math.min(...items.map((item) => item.createdAt.getTime())));
  const packedItem = sql<string>`packed.line ->> 'fulfillmentOrderItemId'`;
  const changes: BoxChange[] = await tx
    .selectDistinct({
      operationId: O.id,
      type: O.type,
      status: O.status,
      operatorId: O.operatorId,
      createdAt: O.createdAt,
      shipmentId: OM.shipmentId,
      role: OM.role,
      itemId: packedItem,
    })
    .from(O)
    .innerJoin(OM, eq(OM.operationId, O.id))
    .innerJoin(
      sql`jsonb_array_elements(
        coalesce(${OM.beforeManifestSnapshot} -> 'lines', '[]') || coalesce(${OM.afterManifestSnapshot} -> 'lines', '[]')
      ) as packed(line)`,
      sql`true`,
    )
    .where(
      and(
        inArray(O.type, ['recipient_revision', 'split', 'consolidate']),
        gte(O.createdAt, since),
        inArray(packedItem, [...itemById.keys()]),
      ),
    );
  const moves = changes
    .filter((change) => change.type !== 'recipient_revision')
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const records = new Map<string, OrderCsRecord>();

  for (const change of changes) {
    const item = itemById.get(change.itemId);

    if (change.type !== 'recipient_revision' || !item?.salesOrderId) {
      continue;
    }

    const key = `revision:${change.operationId}:${item.salesOrderId}:${item.salesOrderLineId ?? ''}`;
    const boxes = new Set(records.get(key)?.shipmentIds ?? []);
    descendantBoxes(change, moves).forEach((box) => boxes.add(box));

    records.set(key, {
      key,
      salesOrderId: item.salesOrderId,
      type: 'address',
      done: change.status === 'completed',
      salesOrderLineId: item.salesOrderLineId,
      shipmentIds: [...boxes],
      at: change.createdAt.toISOString(),
      actorId: change.operatorId,
    });
  }

  return [...records.values()];
}

/** 고친 상자와, 그 뒤 거기서 나뉘거나 합쳐진 상자들 */
function descendantBoxes(revision: BoxChange, moves: BoxChange[]): Set<string> {
  const boxes = new Set([revision.shipmentId]);

  for (const move of moves) {
    const fromRevised = move.role === 'source' && move.createdAt > revision.createdAt && boxes.has(move.shipmentId);

    if (!fromRevised) {
      continue;
    }

    moves
      .filter((other) => other.operationId === move.operationId && other.role === 'target')
      .forEach((target) => boxes.add(target.shipmentId));
  }

  return boxes;
}

const BOX_OPERATION_LABEL: Record<string, string> = {
  consolidate: '묶음',
  split: '상자 나누기',
  recipient_revision: '배송지 수정',
};

/**
 * 무효된 송장마다 한 줄. 이 주문이 담겼던 상자의 다음 송장을 새 번호로 본다.
 * 상자 작업도 다음 송장도 없는 무효(주문 취소 등)는 번호가 바뀐 게 아니라 남기지 않는다.
 */
async function waybillChanges(tx: DbTx, ids: string[]): Promise<OrderCsRecord[]> {
  const {
    fulfillmentOrders: FO,
    fulfillmentOrderItems: FOI,
    shipmentLines: SL,
    shipmentOperationMembers: OM,
    shipmentOperations: O,
    waybills: W,
  } = wmsTables;
  const items = await tx
    .select({ id: FOI.id, salesOrderId: FO.salesOrderId, createdAt: FO.createdAt })
    .from(FOI)
    .innerJoin(FO, eq(FO.id, FOI.fulfillmentOrderId))
    .where(inArray(FO.salesOrderId, ids));

  if (items.length === 0) {
    return [];
  }

  const since = new Date(Math.min(...items.map((item) => item.createdAt.getTime())));
  const orderByItem = new Map(items.map((item) => [item.id, item.salesOrderId]));
  const itemIds = [...orderByItem.keys()];
  const packedItem = sql<string>`packed.line ->> 'fulfillmentOrderItemId'`;
  const [current, past] = await Promise.all([
    tx
      .selectDistinct({ shipmentId: SL.shipmentId, itemId: SL.fulfillmentOrderItemId })
      .from(SL)
      .where(inArray(SL.fulfillmentOrderItemId, itemIds)),
    tx
      .selectDistinct({ shipmentId: OM.shipmentId, itemId: packedItem })
      .from(OM)
      .innerJoin(O, eq(O.id, OM.operationId))
      .innerJoin(
        sql`jsonb_array_elements(
          coalesce(${OM.beforeManifestSnapshot} -> 'lines', '[]') || coalesce(${OM.afterManifestSnapshot} -> 'lines', '[]')
        ) as packed(line)`,
        sql`true`,
      )
      .where(and(gte(O.createdAt, since), inArray(packedItem, itemIds))),
  ]);
  const boxesByOrder = new Map<string, Set<string>>();

  for (const { shipmentId, itemId } of [...current, ...past]) {
    const orderId = itemId ? orderByItem.get(itemId) : undefined;

    if (!orderId) {
      continue;
    }

    boxesByOrder.set(orderId, (boxesByOrder.get(orderId) ?? new Set()).add(shipmentId));
  }

  const boxIds = [...new Set([...boxesByOrder.values()].flatMap((boxes) => [...boxes]))];

  if (boxIds.length === 0) {
    return [];
  }

  const waybills = await tx
    .select({
      id: W.id,
      shipmentId: W.shipmentId,
      status: W.status,
      trackingNo: W.trackingNo,
      issuedAt: sql<Date>`coalesce(${W.issuedAt}, ${W.createdAt})`.mapWith((value: string) => new Date(value)),
      voidedAt: W.voidedAt,
    })
    .from(W)
    .where(
      and(
        inArray(W.shipmentId, boxIds),
        isNotNull(W.trackingNo),
        inArray(W.status, ['allocated', 'registered', 'used', 'voided']),
      ),
    );
  const voided = waybills.filter((waybill) => waybill.status === 'voided' && waybill.voidedAt);

  if (voided.length === 0) {
    return [];
  }

  const operations = await tx
    .select({ shipmentId: OM.shipmentId, type: O.type, operatorId: O.operatorId, createdAt: O.createdAt })
    .from(O)
    .innerJoin(OM, eq(OM.operationId, O.id))
    .where(
      and(
        inArray(OM.shipmentId, [...new Set(voided.map((waybill) => waybill.shipmentId))]),
        inArray(O.type, ['consolidate', 'split', 'recipient_revision']),
      ),
    )
    .orderBy(desc(O.createdAt));
  const records: OrderCsRecord[] = [];

  for (const [salesOrderId, boxes] of boxesByOrder) {
    const own = waybills
      .filter((waybill) => boxes.has(waybill.shipmentId))
      .sort((a, b) => a.issuedAt.getTime() - b.issuedAt.getTime() || a.id.localeCompare(b.id));

    // ponytail: 새 송장은 무효된 뒤 이 주문 상자들에서 처음 발급된 것. 한 주문이 여러 상자로 나뉘어 함께 다시 뽑히면 먼저 뽑힌 쪽을 댄다
    for (const waybill of own) {
      const voidedAt = waybill.voidedAt;

      if (waybill.status !== 'voided' || !voidedAt) {
        continue;
      }

      const next = own.find((other) => other.id !== waybill.id && other.issuedAt.getTime() >= voidedAt.getTime());
      // 합포장은 작업 뒤에 무효하고, 나누기·배송지 수정은 무효한 뒤에 작업한다. 그래서 이 송장이 살아 있던 동안부터 다음 송장 전까지의 작업 중 무효 시각에 가장 가까운 것
      const operation = operations
        .filter(
          (op) =>
            op.shipmentId === waybill.shipmentId &&
            op.createdAt.getTime() >= waybill.issuedAt.getTime() &&
            (!next || op.createdAt.getTime() <= next.issuedAt.getTime()),
        )
        .sort(
          (a, b) =>
            Math.abs(a.createdAt.getTime() - voidedAt.getTime()) - Math.abs(b.createdAt.getTime() - voidedAt.getTime()),
        )[0];

      if (!operation && !next) {
        continue;
      }

      const label = operation ? BOX_OPERATION_LABEL[operation.type] : null;

      records.push({
        key: `waybill:${waybill.id}:${salesOrderId}`,
        salesOrderId,
        type: 'waybill_change',
        done: true,
        salesOrderLineId: null,
        shipmentIds: null,
        at: voidedAt.toISOString(),
        actorId: operation?.operatorId ?? null,
        note: `${waybill.trackingNo} → ${next?.trackingNo ?? '새 송장 대기'}${label ? ` (${label})` : ''}`,
      });
    }
  }

  return records;
}

async function cancellations(tx: DbTx, ids: string[]): Promise<OrderCsRecord[]> {
  const rows = await cancelledLineEvents(tx, ids);

  return rows.map((row) => ({
    key: `cancellation:${row.id}`,
    salesOrderId: row.salesOrderId,
    type: cancelTypeOf(row),
    done: true,
    salesOrderLineId: row.salesOrderLineId,
    shipmentIds: null,
    at: row.occurredAt.toISOString(),
    actorId: row.cancelledBy,
  }));
}

function cancelTypeOf(row: { shipmentPhase: string; reasonCode: string | null }): OrderCsRecordType {
  if (row.shipmentPhase === 'after_shipment') {
    return 'cancel_after';
  }

  return row.reasonCode === CANCEL_REASON_OUT_OF_STOCK ? 'soldout' : 'cancel_before';
}

async function returns(tx: DbTx, ids: string[]): Promise<OrderCsRecord[]> {
  const R = wmsTables.customerReturns;
  const RL = wmsTables.customerReturnLines;
  const rows = await tx
    .select({
      id: RL.id,
      salesOrderId: R.salesOrderId,
      salesOrderLineId: RL.salesOrderLineId,
      kind: R.kind,
      status: R.status,
      requestedAt: R.requestedAt,
    })
    .from(RL)
    .innerJoin(R, eq(R.id, RL.customerReturnId))
    .where(and(inArray(R.salesOrderId, ids), ne(R.status, 'cancelled')))
    .orderBy(asc(R.requestedAt));

  return rows.map((row) => ({
    key: `return:${row.id}`,
    salesOrderId: row.salesOrderId,
    type: row.kind,
    done: row.status === 'settled',
    salesOrderLineId: row.salesOrderLineId,
    shipmentIds: null,
    at: row.requestedAt.toISOString(),
    actorId: null,
  }));
}
