import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '@app/db';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { UnifiedReservationService } from '../../inventory/shared/services/unified-reservation.service';
import { FulfillmentInvariantService } from './fulfillment-invariant.service';
import { FulfillmentProgressService } from './fulfillment-progress.service';
import { reprojectFulfillmentOrders } from '../fulfillment-order/fulfillment-order-projection';
import { warehouseIdOf } from '../shipment/shipment-owner';

/** 상자 묶음 잠금이 줄마다 보는 것 — 출고주문 항목. 창고는 입점사 상자를 창고 흐름에서 거절하는 데만 본다. */
type LineContext = {
  fulfillmentOrderItemId: string;
  warehouseId: string;
};

type ConfirmedReservation = typeof wmsTables.stockReservations.$inferSelect;

export type DispatchReservationLine = {
  shipmentLineId: string;
  quantity: number;
};

export type DispatchReservationConsumption = {
  shipmentId: string;
  attemptId: string;
  consumedQuantity: number;
  affectedReservationIds: string[];
  affectedSkuIds: string[];
};

export type RecallReservationRestoration = {
  shipmentId: string;
  dispatchAttemptId: string;
  recallOperationId: string;
  restoredQuantity: number;
  reservationIds: string[];
  affectedSkuIds: string[];
  reservationVersion: number;
  replayed: boolean;
};

type RecallReservationLineEvidence = {
  id: string;
  skuId: string;
  warehouseId: string;
  qty: number;
};

type RecallReservationRowEvidence = {
  id: string;
  targetType: string;
  targetId: string;
  shipmentLineId: string | null;
  skuId: string;
  warehouseId: string;
  quantity: number;
};

export function assertExactRecallReservationEvidence(
  evidenceLabel: string,
  lines: readonly RecallReservationLineEvidence[],
  reservations: readonly RecallReservationRowEvidence[],
): void {
  const linesById = new Map(lines.map((line) => [line.id, line]));
  const quantityByLine = new Map<string, number>();

  for (const reservation of reservations) {
    const line = reservation.shipmentLineId ? linesById.get(reservation.shipmentLineId) : undefined;
    if (
      !line ||
      reservation.targetType !== 'SHIPMENT_LINE' ||
      reservation.targetId !== line.id ||
      reservation.skuId !== line.skuId ||
      reservation.warehouseId !== line.warehouseId
    ) {
      throw new ConflictException(
        `${evidenceLabel} reservation ${reservation.id} ownership does not match its shipment line`,
      );
    }
    quantityByLine.set(line.id, (quantityByLine.get(line.id) ?? 0) + reservation.quantity);
  }

  for (const line of lines) {
    const actual = quantityByLine.get(line.id) ?? 0;
    if (actual !== line.qty) {
      throw new ConflictException(
        `${evidenceLabel} reservation quantity is not exact for shipment line ${line.id}: expected ${line.qty}, found ${actual}`,
      );
    }
  }
}

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new BadRequestException(`${name} must be a positive safe integer`);
  }
}

async function lockConfirmedShipmentReservations(shipmentLineIds: readonly string[], tx: DbTx): Promise<void> {
  // Canonical row-lock order is physical creation order then UUID.
  const ids = [...new Set(shipmentLineIds)].sort();
  if (ids.length === 0) return;
  const idList = sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  await tx.execute(sql`
    SELECT id
      FROM stock_reservations
     WHERE target_type = 'SHIPMENT_LINE'
       AND shipment_line_id IN (${idList})
       AND status = 'confirmed'
     ORDER BY created_at, id
     FOR UPDATE
  `);
}

/**
 * Locks the whole connected fulfillment/shipment graph for any command that
 * will subsequently lock a dispatch attempt. Callers may discover their seed
 * line optimistically, but must re-read and validate its identity after this
 * helper returns.
 *
 * Returns the locked fulfillment-order-item ids (sorted) — every item in the
 * connected component, not only the seeds. Their shipments, lines and confirmed
 * line reservations are locked too.
 */
export async function lockShipmentConnectedComponentGraph(
  tx: DbTx,
  seedFulfillmentOrderItemIds: readonly string[],
): Promise<string[]> {
  const seedIds = [...new Set(seedFulfillmentOrderItemIds)].sort();
  if (seedIds.length === 0) {
    throw new ConflictException('Reservation component has no fulfillment-order-item seed');
  }
  const seedList = sql.join(
    seedIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const loadConnectedFoiIds = async (): Promise<string[]> => {
    const result = await tx.execute<{ id: string }>(sql`
      WITH RECURSIVE connected_fois(id) AS (
        SELECT id FROM fulfillment_order_items WHERE id IN (${seedList})
        UNION
        SELECT neighbor.id
          FROM connected_fois connected
          JOIN fulfillment_order_items anchor ON anchor.id = connected.id
          JOIN LATERAL (
            SELECT sibling.id
              FROM fulfillment_order_items sibling
             WHERE sibling.fulfillment_order_id = anchor.fulfillment_order_id
            UNION
            SELECT shipment_sibling.fulfillment_order_item_id
              FROM shipment_lines member
              JOIN shipment_lines shipment_sibling ON shipment_sibling.shipment_id = member.shipment_id
             WHERE member.fulfillment_order_item_id = anchor.id
          ) neighbor ON true
      )
      SELECT id FROM connected_fois ORDER BY id
    `);
    return (result as unknown as Array<{ id: string }>).map((row) => row.id);
  };

  const fulfillmentOrderItemIds = await loadConnectedFoiIds();
  if (fulfillmentOrderItemIds.length === 0) {
    throw new ConflictException('Reservation component disappeared while acquiring locks; retry the command');
  }
  const loadFoiMembership = (ids: readonly string[]) =>
    tx
      .select({
        id: wmsTables.fulfillmentOrderItems.id,
        fulfillmentOrderId: wmsTables.fulfillmentOrderItems.fulfillmentOrderId,
      })
      .from(wmsTables.fulfillmentOrderItems)
      .where(inArray(wmsTables.fulfillmentOrderItems.id, [...ids]));
  const membershipSignature = (
    foiRows: Array<{ id: string; fulfillmentOrderId: string }>,
    lineRows: Array<{ id: string; shipmentId: string; fulfillmentOrderItemId: string }>,
  ): string =>
    JSON.stringify({
      fulfillmentOrderItems: foiRows.map((row) => `${row.id}:${row.fulfillmentOrderId}`).sort(),
      shipmentLines: lineRows.map((row) => `${row.id}:${row.shipmentId}:${row.fulfillmentOrderItemId}`).sort(),
    });
  const initialFoiMembership = await loadFoiMembership(fulfillmentOrderItemIds);
  const initialComponentLines = await tx
    .select({
      id: wmsTables.shipmentLines.id,
      shipmentId: wmsTables.shipmentLines.shipmentId,
      fulfillmentOrderItemId: wmsTables.shipmentLines.fulfillmentOrderItemId,
    })
    .from(wmsTables.shipmentLines)
    .where(inArray(wmsTables.shipmentLines.fulfillmentOrderItemId, fulfillmentOrderItemIds));
  const initialSignature = membershipSignature(initialFoiMembership, initialComponentLines);

  // 표마다 한 문장 — `ORDER BY id … FOR UPDATE` 라 id 오름차순으로 잠근다(계획은 Sort 또는 pkey 훑기 위 LockRows).
  await tx
    .select({ id: wmsTables.fulfillmentOrderItems.id })
    .from(wmsTables.fulfillmentOrderItems)
    .where(inArray(wmsTables.fulfillmentOrderItems.id, fulfillmentOrderItemIds))
    .orderBy(asc(wmsTables.fulfillmentOrderItems.id))
    .for('update');

  const componentLines = await tx
    .select({ id: wmsTables.shipmentLines.id, shipmentId: wmsTables.shipmentLines.shipmentId })
    .from(wmsTables.shipmentLines)
    .where(inArray(wmsTables.shipmentLines.fulfillmentOrderItemId, fulfillmentOrderItemIds));
  const shipmentIds = [...new Set(componentLines.map((row) => row.shipmentId))].sort();
  if (shipmentIds.length > 0) {
    await tx
      .select({ id: wmsTables.shipments.id })
      .from(wmsTables.shipments)
      .where(inArray(wmsTables.shipments.id, shipmentIds))
      .orderBy(asc(wmsTables.shipments.id))
      .for('update');
  }

  const lineIds = [...new Set(componentLines.map((row) => row.id))].sort();
  if (lineIds.length > 0) {
    await tx
      .select({ id: wmsTables.shipmentLines.id })
      .from(wmsTables.shipmentLines)
      .where(inArray(wmsTables.shipmentLines.id, lineIds))
      .orderBy(asc(wmsTables.shipmentLines.id))
      .for('update');
  }
  await lockConfirmedShipmentReservations(lineIds, tx);

  const stableFoiIds = await loadConnectedFoiIds();
  const stableFoiMembership = await loadFoiMembership(stableFoiIds);
  const stableComponentLines = await tx
    .select({
      id: wmsTables.shipmentLines.id,
      shipmentId: wmsTables.shipmentLines.shipmentId,
      fulfillmentOrderItemId: wmsTables.shipmentLines.fulfillmentOrderItemId,
    })
    .from(wmsTables.shipmentLines)
    .where(inArray(wmsTables.shipmentLines.fulfillmentOrderItemId, stableFoiIds));
  if (
    stableFoiIds.length !== fulfillmentOrderItemIds.length ||
    stableFoiIds.some((id, index) => id !== fulfillmentOrderItemIds[index]) ||
    membershipSignature(stableFoiMembership, stableComponentLines) !== initialSignature
  ) {
    throw new ConflictException('Reservation component changed while acquiring locks; retry the command');
  }
  return stableFoiIds;
}

/**
 * V2 reservation owner. Reservation truth is keyed only by shipment line; the
 * legacy FO-target facade is deliberately not consulted by any method here.
 */
@Injectable()
export class ShipmentReservationService {
  constructor(
    private readonly db: DbService<typeof wmsSchema>,
    private readonly unifiedReservation: UnifiedReservationService,
    private readonly progress: FulfillmentProgressService,
    private readonly invariant: FulfillmentInvariantService,
  ) {}

  /**
   * Acquire the shared FOI/shipment/line/reservation graph order used by every
   * V2 reservation mutation before a dispatch locks invoice/work/session rows.
   */
  async lockShipmentGraphForDispatch(shipmentId: string, tx: DbTx): Promise<void> {
    const lineIds = await tx
      .select({ id: wmsTables.shipmentLines.id })
      .from(wmsTables.shipmentLines)
      .where(eq(wmsTables.shipmentLines.shipmentId, shipmentId))
      .orderBy(asc(wmsTables.shipmentLines.id));
    if (lineIds.length === 0) throw new NotFoundException(`Shipment ${shipmentId} has no lines`);

    const contexts: LineContext[] = [];
    for (const line of lineIds) contexts.push(await this.loadLineContext(line.id, tx));
    await this.lockConnectedComponents(contexts, tx);
  }

  /**
   * Terminally consumes the exact shipment-line claims used by a dispatch.
   *
   * The dispatch owner must already hold the canonical shipment graph and
   * stock-availability locks. Sellable publication and fulfillment projection
   * are deliberately deferred until `finalizeDispatchConsumption`, after the
   * SHIP ledger events and progress writes have completed in the same tx.
   */
  async consumeForDispatch(
    shipmentId: string,
    attemptId: string,
    expectedLines: readonly DispatchReservationLine[],
    tx: DbTx,
  ): Promise<DispatchReservationConsumption> {
    if (!shipmentId || !attemptId) throw new BadRequestException('shipmentId and attemptId are required');
    if (expectedLines.length === 0) throw new BadRequestException('Dispatch reservation lines are required');

    const quantities = new Map<string, number>();
    for (const line of expectedLines) {
      assertPositiveInteger('dispatch quantity', line.quantity);
      if (quantities.has(line.shipmentLineId)) {
        throw new BadRequestException(`Duplicate dispatch reservation line ${line.shipmentLineId}`);
      }
      quantities.set(line.shipmentLineId, line.quantity);
    }

    const lineIds = [...quantities.keys()].sort();
    const lines = await tx
      .select({
        id: wmsTables.shipmentLines.id,
        shipmentId: wmsTables.shipmentLines.shipmentId,
        skuId: wmsTables.shipmentLines.skuId,
        qty: wmsTables.shipmentLines.qty,
        warehouseId: wmsTables.shipments.warehouseId,
      })
      .from(wmsTables.shipmentLines)
      .innerJoin(wmsTables.shipments, eq(wmsTables.shipments.id, wmsTables.shipmentLines.shipmentId))
      .where(inArray(wmsTables.shipmentLines.id, lineIds))
      .orderBy(asc(wmsTables.shipmentLines.id));
    if (lines.length !== lineIds.length || lines.some((line) => line.shipmentId !== shipmentId)) {
      throw new ConflictException(`Dispatch reservation lines do not exactly belong to shipment ${shipmentId}`);
    }

    await this.lockConfirmedReservations(lineIds, tx);
    const reservations = await tx
      .select()
      .from(wmsTables.stockReservations)
      .where(
        and(
          eq(wmsTables.stockReservations.targetType, 'SHIPMENT_LINE'),
          inArray(wmsTables.stockReservations.shipmentLineId, lineIds),
          eq(wmsTables.stockReservations.status, 'confirmed'),
          isNull(wmsTables.stockReservations.invalidatedAt),
        ),
      )
      .orderBy(asc(wmsTables.stockReservations.createdAt), asc(wmsTables.stockReservations.id));

    const reservationsByLine = new Map<string, ConfirmedReservation[]>();
    for (const reservation of reservations) {
      if (!reservation.shipmentLineId) continue;
      const bucket = reservationsByLine.get(reservation.shipmentLineId) ?? [];
      bucket.push(reservation);
      reservationsByLine.set(reservation.shipmentLineId, bucket);
    }

    for (const line of lines) {
      const expected = quantities.get(line.id)!;
      if (expected !== line.qty) {
        throw new ConflictException(
          `Dispatch must consume the full shipment line ${line.id}: expected ${line.qty}, received ${expected}`,
        );
      }
      const confirmed = (reservationsByLine.get(line.id) ?? []).reduce((total, row) => total + row.quantity, 0);
      if (confirmed !== expected) {
        throw new ConflictException(
          `Shipment line ${line.id} requires exactly ${expected} confirmed reservations; found ${confirmed}`,
        );
      }
      for (const reservation of reservationsByLine.get(line.id) ?? []) {
        if (
          reservation.targetId !== line.id ||
          reservation.skuId !== line.skuId ||
          reservation.warehouseId !== line.warehouseId
        ) {
          throw new ConflictException(
            `Reservation ${reservation.id} ownership does not match shipment line ${line.id}`,
          );
        }
      }
    }

    const now = new Date();
    const reservationIds = reservations.map((row) => row.id);
    if (reservationIds.length > 0) {
      await tx
        .update(wmsTables.stockReservations)
        .set({
          status: 'released',
          stateReason: `shipment-dispatch:${attemptId}`,
          invalidatedAt: now,
          updatedAt: now,
        })
        .where(inArray(wmsTables.stockReservations.id, reservationIds));
    }
    await tx
      .update(wmsTables.shipmentLines)
      .set({ reservedQty: 0, lineVersion: sql`${wmsTables.shipmentLines.lineVersion} + 1` })
      .where(inArray(wmsTables.shipmentLines.id, lineIds));
    await this.bumpReservationVersions([shipmentId], tx);

    return {
      shipmentId,
      attemptId,
      consumedQuantity: expectedLines.reduce((total, line) => total + line.quantity, 0),
      affectedReservationIds: reservationIds,
      affectedSkuIds: [...new Set(lines.map((line) => line.skuId))].sort(),
    };
  }

  /** Publish one final sellable state per SKU, then refresh progress/invariants. */
  // allocation-settle: 출고 지시가 같은 트랜잭션에서 그 키를 먼저 맞춘 뒤 부르는 끝맺음이다(shipment-dispatch.service.ts)
  async finalizeDispatchConsumption(shipmentId: string, affectedSkuIds: readonly string[], tx: DbTx): Promise<void> {
    for (const skuId of [...new Set(affectedSkuIds)].sort()) {
      await this.unifiedReservation.recalculateSellableForSku(skuId, tx);
    }
    await this.recompute(shipmentId, tx);
  }

  /**
   * Recreate the exact claims consumed by one dispatch attempt after its stock
   * has economically returned. The consumed rows remain immutable attempt-1
   * evidence; newly inserted rows become the claims for a later redispatch.
   * The caller owns the shipment graph and stock-availability locks.
   */
  async restoreForRecall(
    shipmentId: string,
    dispatchAttemptId: string,
    recallOperationId: string,
    tx: DbTx,
  ): Promise<RecallReservationRestoration> {
    if (!shipmentId || !dispatchAttemptId || !recallOperationId) {
      throw new BadRequestException('shipmentId, dispatchAttemptId and recallOperationId are required');
    }
    const consumedReason = `shipment-dispatch:${dispatchAttemptId}`;
    const restoredReason = `shipment-recall:${recallOperationId}`;
    const lineRows = await tx
      .select({
        id: wmsTables.shipmentLines.id,
        skuId: wmsTables.shipmentLines.skuId,
        qty: wmsTables.shipmentLines.qty,
        warehouseId: wmsTables.shipments.warehouseId,
      })
      .from(wmsTables.shipmentLines)
      .innerJoin(wmsTables.shipments, eq(wmsTables.shipments.id, wmsTables.shipmentLines.shipmentId))
      .where(eq(wmsTables.shipmentLines.shipmentId, shipmentId))
      .orderBy(asc(wmsTables.shipmentLines.id));
    if (lineRows.length === 0) throw new NotFoundException(`Shipment ${shipmentId} has no lines`);
    const lines = lineRows.map((line) => ({
      ...line,
      warehouseId: warehouseIdOf({ id: shipmentId, warehouseId: line.warehouseId }),
    }));
    const lineIds = lines.map((line) => line.id);
    await this.lockConfirmedReservations(lineIds, tx);
    await tx
      .select({ id: wmsTables.stockReservations.id })
      .from(wmsTables.stockReservations)
      .where(
        and(
          eq(wmsTables.stockReservations.status, 'released'),
          eq(wmsTables.stockReservations.stateReason, consumedReason),
        ),
      )
      .orderBy(asc(wmsTables.stockReservations.createdAt), asc(wmsTables.stockReservations.id))
      .for('update');

    const replay = await tx
      .select()
      .from(wmsTables.stockReservations)
      .where(
        and(
          eq(wmsTables.stockReservations.status, 'confirmed'),
          eq(wmsTables.stockReservations.stateReason, restoredReason),
        ),
      )
      .orderBy(asc(wmsTables.stockReservations.createdAt), asc(wmsTables.stockReservations.id))
      .for('update');
    if (replay.length > 0) {
      assertExactRecallReservationEvidence(`Recall operation ${recallOperationId} replay`, lines, replay);
      return {
        shipmentId,
        dispatchAttemptId,
        recallOperationId,
        restoredQuantity: replay.reduce((sum, row) => sum + row.quantity, 0),
        reservationIds: replay.map((row) => row.id),
        affectedSkuIds: [...new Set(replay.map((row) => row.skuId))].sort(),
        reservationVersion: await this.loadReservationVersion(shipmentId, tx),
        replayed: true,
      };
    }

    const consumed = await tx
      .select()
      .from(wmsTables.stockReservations)
      .where(
        and(
          eq(wmsTables.stockReservations.status, 'released'),
          eq(wmsTables.stockReservations.stateReason, consumedReason),
        ),
      )
      .orderBy(asc(wmsTables.stockReservations.createdAt), asc(wmsTables.stockReservations.id));
    assertExactRecallReservationEvidence(`Dispatch attempt ${dispatchAttemptId}`, lines, consumed);

    const inserted = await tx
      .insert(wmsTables.stockReservations)
      .values(
        consumed.map((row) => ({
          targetType: 'SHIPMENT_LINE',
          targetId: row.shipmentLineId!,
          shipmentLineId: row.shipmentLineId!,
          skuId: row.skuId,
          warehouseId: row.warehouseId,
          quantity: row.quantity,
          status: 'confirmed' as const,
          timeoutAt: row.timeoutAt,
          reason: `Shipment dispatch recall ${recallOperationId}`,
          stateReason: restoredReason,
        })),
      )
      .returning({ id: wmsTables.stockReservations.id, skuId: wmsTables.stockReservations.skuId });
    await tx
      .update(wmsTables.shipmentLines)
      .set({
        reservedQty: sql`${wmsTables.shipmentLines.qty}`,
        lineVersion: sql`${wmsTables.shipmentLines.lineVersion} + 1`,
      })
      .where(inArray(wmsTables.shipmentLines.id, lineIds));
    await this.bumpReservationVersions([shipmentId], tx);
    return {
      shipmentId,
      dispatchAttemptId,
      recallOperationId,
      restoredQuantity: consumed.reduce((sum, row) => sum + row.quantity, 0),
      reservationIds: inserted.map((row) => row.id),
      affectedSkuIds: [...new Set(inserted.map((row) => row.skuId))].sort(),
      reservationVersion: await this.loadReservationVersion(shipmentId, tx),
      replayed: false,
    };
  }

  /** Final publication after stock reversal, reservation restoration and FO reopen. */
  // allocation-settle: 회수가 같은 트랜잭션에서 그 키를 먼저 맞춘 뒤 부르는 끝맺음이다(shipment-recall.service.ts)
  async finalizeRecallRestoration(shipmentId: string, affectedSkuIds: readonly string[], tx: DbTx): Promise<void> {
    for (const skuId of [...new Set(affectedSkuIds)].sort()) {
      await this.unifiedReservation.recalculateSellableForSku(skuId, tx);
    }
    await this.recompute(shipmentId, tx);
  }

  /** Refresh V2 read models and run the locked-row invariant before commit. `at` = FO 투영·상자 last_updated 시각(기본 지금). */
  async recompute(shipmentId: string, tx: DbTx, at?: Date): Promise<void> {
    const fulfillmentOrderIds = await this.syncReservationProjection(shipmentId, tx, at);
    await this.invariant.assertFulfillmentOrders(fulfillmentOrderIds, tx);
  }

  /** `recompute` 를 상자 여럿에 한 번에 — 투영 한 번 + 그 출고주문 불변식 한 번. */
  async recomputeMany(shipmentIds: readonly string[], tx: DbTx): Promise<void> {
    const fulfillmentOrderIds = await this.syncReservationProjections(shipmentIds, tx);
    await this.invariant.assertFulfillmentOrders(fulfillmentOrderIds, tx);
  }

  /**
   * 불변식 검사 없이 투영만 맞춘다 — 줄 reserved_qty(확정 예약 합)·출고주문 재투영·상자 last_updated. 다시 투영한 출고주문 id 를 돌려준다.
   * `recompute` 의 앞부분이다. 단독으로는 재고 배정 맞추기가 살아 있지 않은 상자의 떠돌이 예약을 푼 뒤에만 부른다 —
   * 그 상자의 출고주문 불변식이 이미 깨져 있어도 그 SKU 의 맞추기를 막지 않게(불변식 위반은 야간 대사·판정자가 드러낸다).
   */
  async syncReservationProjection(shipmentId: string, tx: DbTx, at?: Date): Promise<string[]> {
    return this.syncReservationProjections([shipmentId], tx, at);
  }

  /**
   * `syncReservationProjection` 을 상자 여럿에 한 번에 한다 — 문장 수가 상자 수에 비례하지 않는다.
   * 상자 하나라도 줄이 없으면 NotFoundException. 다시 투영한 출고주문 id(정렬·중복 없음)를 돌려준다.
   * 쓰기 전에 상자·줄을 id 순 한 문장씩 먼저 잠근다(이미 쥔 행이면 바로 지난다). 상자가 하나면 상자 잠금 문장은 건너뛴다.
   */
  async syncReservationProjections(shipmentIds: readonly string[], tx: DbTx, at?: Date): Promise<string[]> {
    const uniqueShipmentIds = [...new Set(shipmentIds)].sort();
    if (uniqueShipmentIds.length === 0) return [];
    const lines = await tx
      .select({
        id: wmsTables.shipmentLines.id,
        shipmentId: wmsTables.shipmentLines.shipmentId,
        fulfillmentOrderItemId: wmsTables.shipmentLines.fulfillmentOrderItemId,
      })
      .from(wmsTables.shipmentLines)
      .where(inArray(wmsTables.shipmentLines.shipmentId, uniqueShipmentIds));
    const shipmentsWithLines = new Set(lines.map((line) => line.shipmentId));
    for (const shipmentId of uniqueShipmentIds) {
      if (!shipmentsWithLines.has(shipmentId)) throw new NotFoundException(`Shipment ${shipmentId} has no lines`);
    }

    const lineIds = lines.map((line) => line.id).sort();
    const confirmed = await tx
      .select({
        shipmentLineId: wmsTables.stockReservations.shipmentLineId,
        quantity: wmsTables.stockReservations.quantity,
      })
      .from(wmsTables.stockReservations)
      .where(
        and(
          inArray(wmsTables.stockReservations.shipmentLineId, lineIds),
          eq(wmsTables.stockReservations.status, 'confirmed'),
        ),
      );
    const reservedByLine = new Map<string, number>();
    for (const row of confirmed) {
      if (!row.shipmentLineId) continue;
      reservedByLine.set(row.shipmentLineId, (reservedByLine.get(row.shipmentLineId) ?? 0) + row.quantity);
    }
    // 잠금 순서: 출고주문 항목 → 상자 → 줄. 한 문장으로 쓰면 그 문장이 훑는 순서로 잠기므로 id 순 잠금을 먼저 잡는다.
    // 상자가 하나면 상자들 사이에 지킬 순서가 없어 건너뛴다 — 그 행은 끝의 last_updated 쓰기가 잠근다(develop 의 상자 하나짜리 투영과 같다).
    // 줄은 상자 하나에도 여럿일 수 있어 그대로 잠근다.
    if (uniqueShipmentIds.length > 1) await this.lockShipmentsInOrder(uniqueShipmentIds, tx);
    await tx
      .select({ id: wmsTables.shipmentLines.id })
      .from(wmsTables.shipmentLines)
      .where(inArray(wmsTables.shipmentLines.id, lineIds))
      .orderBy(asc(wmsTables.shipmentLines.id))
      .for('update');
    const values = sql.join(
      lineIds.map((id) => sql`(${id}::uuid, ${reservedByLine.get(id) ?? 0}::int)`),
      sql`, `,
    );
    await tx.execute(sql`
      UPDATE shipment_lines SET reserved_qty = v.qty
        FROM (VALUES ${values}) AS v(id, qty)
       WHERE shipment_lines.id = v.id
    `);

    const itemRows = await tx
      .select({
        fulfillmentOrderId: wmsTables.fulfillmentOrderItems.fulfillmentOrderId,
      })
      .from(wmsTables.fulfillmentOrderItems)
      .where(
        inArray(
          wmsTables.fulfillmentOrderItems.id,
          lines.map((line) => line.fulfillmentOrderItemId),
        ),
      );
    const fulfillmentOrderIds = [...new Set(itemRows.map((row) => row.fulfillmentOrderId))].sort();
    await reprojectFulfillmentOrders(tx, fulfillmentOrderIds, at);
    await tx
      .update(wmsTables.shipments)
      .set({ lastUpdated: at ?? new Date() })
      .where(inArray(wmsTables.shipments.id, uniqueShipmentIds));
    return fulfillmentOrderIds;
  }

  /**
   * 상자들을 id 오름차순 한 문장으로 잠근다 — `ORDER BY id … FOR UPDATE` 라 id 오름차순으로 잠근다(계획은 Sort 또는 pkey 훑기 위 LockRows).
   * 이미 쥔 행이면 바로 지난다.
   */
  private async lockShipmentsInOrder(sortedShipmentIds: readonly string[], tx: DbTx): Promise<void> {
    await tx
      .select({ id: wmsTables.shipments.id })
      .from(wmsTables.shipments)
      .where(inArray(wmsTables.shipments.id, [...sortedShipmentIds]))
      .orderBy(asc(wmsTables.shipments.id))
      .for('update');
  }

  private async loadLineContext(shipmentLineId: string, tx: DbTx): Promise<LineContext> {
    const [row] = await tx
      .select({
        shipmentId: wmsTables.shipmentLines.shipmentId,
        fulfillmentOrderItemId: wmsTables.shipmentLines.fulfillmentOrderItemId,
        warehouseId: wmsTables.shipments.warehouseId,
      })
      .from(wmsTables.shipmentLines)
      .innerJoin(wmsTables.shipments, eq(wmsTables.shipments.id, wmsTables.shipmentLines.shipmentId))
      .where(eq(wmsTables.shipmentLines.id, shipmentLineId))
      .limit(1);
    if (!row) throw new NotFoundException(`Shipment line ${shipmentLineId} not found`);
    return {
      fulfillmentOrderItemId: row.fulfillmentOrderItemId,
      warehouseId: warehouseIdOf({ id: row.shipmentId, warehouseId: row.warehouseId }),
    };
  }

  private async lockConfirmedReservations(shipmentLineIds: readonly string[], tx: DbTx): Promise<void> {
    await lockConfirmedShipmentReservations(shipmentLineIds, tx);
  }

  private async lockConnectedComponents(contexts: readonly LineContext[], tx: DbTx): Promise<void> {
    await lockShipmentConnectedComponentGraph(
      tx,
      contexts.map((row) => row.fulfillmentOrderItemId),
    );
  }

  /** 상자들의 reservationVersion 을 SQL 증가식으로 올린다(id 정렬). 분할의 통째 이동처럼 예약이 줄째 상자를 옮길 때도 부른다. */
  async bumpReservationVersions(shipmentIds: readonly string[], tx: DbTx): Promise<void> {
    const uniqueShipmentIds = [...new Set(shipmentIds)].sort();
    if (uniqueShipmentIds.length === 0) return;
    // 상자가 하나면 UPDATE 한 문장이 그 한 행만 잠근다 — 지킬 순서가 없어 id 순 잠금 문장을 건너뛴다.
    if (uniqueShipmentIds.length > 1) await this.lockShipmentsInOrder(uniqueShipmentIds, tx);
    await tx
      .update(wmsTables.shipments)
      .set({
        reservationVersion: sql`${wmsTables.shipments.reservationVersion} + 1`,
        lastUpdated: new Date(),
      })
      .where(inArray(wmsTables.shipments.id, uniqueShipmentIds));
  }

  private async loadReservationVersion(shipmentId: string, tx: DbTx): Promise<number> {
    const [shipment] = await tx
      .select({ reservationVersion: wmsTables.shipments.reservationVersion })
      .from(wmsTables.shipments)
      .where(eq(wmsTables.shipments.id, shipmentId))
      .limit(1);
    if (!shipment) throw new NotFoundException(`Shipment ${shipmentId} not found`);
    return shipment.reservationVersion;
  }
}
