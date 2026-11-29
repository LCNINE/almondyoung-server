import { Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { UnifiedReservationService } from '../../inventory/shared/services/unified-reservation.service';
import { ShipmentReservationService } from '../services/shipment-reservation.service';
import { diffAllocation } from './allocation-diff';
import { AllocationInput, readAllocationInputs, readCurrentAllocation, StockKey } from './allocation-inputs.reader';
import { SettleCause, stateReasonOf } from './settle-cause';

/**
 * 재고 배정 맞추기 — 한 (창고, SKU)의 예약 행을 `allocate` 결과에 맞춘다 (설계 §4).
 * draft 상자 줄의 예약 행을 고치는 **유일한 길**이다(출고 소모·회수 복원은 작업 중인 상자의 일이라 예외).
 *
 * 두 걸음으로 갈라 둔다 — 잠금 절차(§10)가 «어림 → 잠금 → 다시 계산 → 적용» 사이에 끼어들 수 있게:
 *  1) `planSettle` — 키들의 상태를 읽어 차이를 계산한다. 쓰지 않는다.
 *  2) `applySettle` — 계산된 차이를 쓴다.
 * 아직 잠금 없이 두 걸음을 잇는다 — 잠금 절차는 다음 걸음이 이 사이에 넣는다. 그때까지 운영 경로는 이것을 부르지 않는다(휴면).
 *
 * 떠돌이 예약을 푼 상자(살아 있지 않은 상자)는 투영만 맞춘다(`syncReservationProjection`) — 불변식 검사도 버전 증가도 없다.
 * 그 출고주문의 불변식이 이미 깨져 있어도(예: 상자만 canceled 이고 항목 취소 수량은 그대로) 그 SKU 의 맞추기를 막지 않기 위해서다.
 * 떠돌이를 푸는 것은 줄 수량·항목 진행을 바꾸지 않고 일관된 쪽으로만 움직인다. 위반은 야간 대사·판정자가 따로 드러낸다.
 * 살아 있지 않은 상자의 reservation_version 은 읽는 곳이 없다.
 *
 * 예약 행을 읽는 것은 지금 배정을 세고 어느 행을 고칠지 찾기 위해서다. 목표 수량은 `allocate` 만 정한다 —
 * 행의 시각·사유는 목표에 끼어들지 않는다. 한 줄의 여러 확정 행 가운데 «남길 하나»를 고를 때만 만든 시각을 본다.
 */

export interface SettledLine {
  lineId: string;
  shipmentId: string;
  skuId: string;
  warehouseId: string;
  fromQty: number;
  toQty: number;
}
export interface SettleResult {
  changed: SettledLine[];
  releasedStrays: number;
}
export interface SettleOptions {
  /** 부르는 쪽이 곧 판매 가능 수량을 다시 계산한다(원장 경로) */
  sellableByCaller?: boolean;
}

/** 확정 예약 행 하나 — 고칠 행을 찾는 데만 쓴다. */
export interface ConfirmedRow {
  id: string;
  quantity: number;
  createdAt: Date;
}

/** 쓸 일이 있는 수요 줄 하나. `rows` 는 가장 오래된 행이 먼저다. */
export interface LinePlan extends SettledLine {
  fulfillmentOrderItemId: string;
  rows: ConfirmedRow[];
}

/** 풀 떠돌이 예약 하나 — 살아 있지 않은 상자의 줄에 남은 확정 예약. */
export interface StrayPlan {
  reservationId: string;
  lineId: string;
  shipmentId: string;
  fulfillmentOrderItemId: string;
  skuId: string;
}

/**
 * 계산된 차이. `lines` 는 키마다 «줄이는 줄 → 늘리는 줄» 순서다.
 * 수량은 그대로인데 확정 행이 여럿인 줄(옛 줄)도 들어 있다 — 행을 하나로 합친다.
 */
export interface SettlePlan {
  lines: LinePlan[];
  strays: StrayPlan[];
}

const NO_CHANGE: SettleResult = { changed: [], releasedStrays: 0 };

/** 이 차이를 쓰려면 잠가야 할 출고주문 항목 id(정렬·중복 없음) — 바뀔 줄과 떠돌이가 붙은 줄의 항목이다. */
export function fulfillmentOrderItemIdsOf(plan: SettlePlan): string[] {
  const ids = [...plan.lines, ...plan.strays].map((entry) => entry.fulfillmentOrderItemId);
  return [...new Set(ids)].sort();
}

function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** 남길 행 — 가장 오래된 행(만든 시각, 같으면 id). 배정을 정하지 않는다(수량은 목표가 정한다). */
function oldestFirst(a: ConfirmedRow, b: ConfirmedRow): number {
  return a.createdAt.getTime() - b.createdAt.getTime() || compareText(a.id, b.id);
}

function keyOrder(a: StockKey, b: StockKey): number {
  return compareText(a.warehouseId, b.warehouseId) || compareText(a.skuId, b.skuId);
}

function isAllocationChange(line: SettledLine): boolean {
  return line.fromQty !== line.toQty;
}

@Injectable()
export class StockAllocationSettler {
  constructor(
    private readonly reservations: ShipmentReservationService,
    private readonly unifiedReservation: UnifiedReservationService,
  ) {}

  /** 주어진 키들을 `allocate` 결과에 맞춘다. 반드시 부르는 쪽 트랜잭션 안에서 돈다. 키가 비면 아무것도 하지 않는다. */
  async settle(
    keys: readonly StockKey[],
    cause: SettleCause,
    tx: DbTx,
    options: SettleOptions = {},
  ): Promise<SettleResult> {
    if (keys.length === 0) return NO_CHANGE;
    const plan = await this.planSettle(keys, tx);
    return this.applySettle(plan, cause, options, tx);
  }

  /** 걸음 1 — 키들의 상태를 읽어 차이를 계산한다. 쓰지 않는다. */
  private async planSettle(keys: readonly StockKey[], tx: DbTx): Promise<SettlePlan> {
    const inputs = (await readAllocationInputs(tx, keys)).sort(keyOrder);
    const current = await readCurrentAllocation(tx, keys);
    const rowsByLine = await this.loadConfirmedRows(
      tx,
      inputs.flatMap((input) => input.lines.map((line) => line.lineId)),
    );
    const lines = inputs.flatMap((input) => this.planKey(input, current, rowsByLine));
    const strays = await this.planStrays(tx, inputs);
    return { lines, strays };
  }

  /** 한 키 — 목표와 다른 줄, 그리고 수량은 맞지만 확정 행이 여럿인 줄. 줄이는 줄(합치기 포함)이 먼저다. */
  private planKey(
    input: AllocationInput,
    current: ReadonlyMap<string, number>,
    rowsByLine: ReadonlyMap<string, ConfirmedRow[]>,
  ): LinePlan[] {
    const targets = new Map(diffAllocation(input, current).map((drift) => [drift.lineId, drift.targetQty]));
    const planned: LinePlan[] = [];
    for (const line of input.lines) {
      const rows = rowsByLine.get(line.lineId) ?? [];
      const fromQty = current.get(line.lineId) ?? 0;
      const toQty = targets.get(line.lineId) ?? fromQty;
      if (fromQty === toQty && rows.length <= 1) continue;
      planned.push({
        lineId: line.lineId,
        shipmentId: line.shipmentId,
        fulfillmentOrderItemId: line.fulfillmentOrderItemId,
        skuId: input.skuId,
        warehouseId: input.warehouseId,
        fromQty,
        toQty,
        rows,
      });
    }
    return [
      ...planned.filter((line) => line.toQty <= line.fromQty),
      ...planned.filter((line) => line.toQty > line.fromQty),
    ];
  }

  private async planStrays(tx: DbTx, inputs: readonly AllocationInput[]): Promise<StrayPlan[]> {
    const strays = inputs.flatMap((input) => input.strays.map((stray) => ({ ...stray, skuId: input.skuId })));
    if (strays.length === 0) return [];
    const itemRows = await tx
      .select({ id: wmsTables.shipmentLines.id, itemId: wmsTables.shipmentLines.fulfillmentOrderItemId })
      .from(wmsTables.shipmentLines)
      .where(
        inArray(
          wmsTables.shipmentLines.id,
          strays.map((stray) => stray.lineId),
        ),
      );
    const itemByLine = new Map(itemRows.map((row) => [row.id, row.itemId]));
    return strays.map((stray) => {
      const fulfillmentOrderItemId = itemByLine.get(stray.lineId);
      if (!fulfillmentOrderItemId) throw new Error(`stray reservation ${stray.reservationId} has no shipment line`);
      return {
        reservationId: stray.reservationId,
        lineId: stray.lineId,
        shipmentId: stray.shipmentId,
        fulfillmentOrderItemId,
        skuId: stray.skuId,
      };
    });
  }

  /**
   * 걸음 2 — 계산된 차이를 쓴다. 예약 행 → 배정이 바뀐 draft 상자(id 순: 버전 → 재계산) → 떠돌이를 푼 상자(id 순: 투영만)
   * → 판매 가능 수량. 한 상자가 둘 다일 수는 없다(수요 줄은 draft 상자, 떠돌이는 살아 있지 않은 상자).
   */
  private async applySettle(
    plan: SettlePlan,
    cause: SettleCause,
    options: SettleOptions,
    tx: DbTx,
  ): Promise<SettleResult> {
    if (plan.lines.length === 0 && plan.strays.length === 0) return NO_CHANGE;
    const stateReason = stateReasonOf(cause);
    const now = new Date();

    await this.release(
      tx,
      plan.strays.map((stray) => stray.reservationId),
      stateReason,
      now,
    );
    for (const line of plan.lines) await this.applyLine(tx, line, stateReason, now);

    const changed = plan.lines.filter(isAllocationChange);
    for (const shipmentId of [...new Set(changed.map((line) => line.shipmentId))].sort()) {
      await this.reservations.bumpReservationVersions([shipmentId], tx);
      await this.reservations.recompute(shipmentId, tx);
    }
    for (const shipmentId of [...new Set(plan.strays.map((stray) => stray.shipmentId))].sort()) {
      await this.reservations.syncReservationProjection(shipmentId, tx);
    }

    if (!options.sellableByCaller) {
      const skuIds = [...new Set([...changed.map((line) => line.skuId), ...plan.strays.map((stray) => stray.skuId)])];
      for (const skuId of skuIds.sort()) await this.unifiedReservation.recalculateSellableForSku(skuId, tx);
    }

    return {
      changed: changed.map(({ lineId, shipmentId, skuId, warehouseId, fromQty, toQty }) => ({
        lineId,
        shipmentId,
        skuId,
        warehouseId,
        fromQty,
        toQty,
      })),
      releasedStrays: plan.strays.length,
    };
  }

  /** draft 줄의 확정 행은 줄당 하나 — 목표 0 이면 전부 풀고, 아니면 가장 오래된 행을 목표로 고치고 나머지는 푼다. 없으면 만든다. */
  private async applyLine(tx: DbTx, line: LinePlan, stateReason: string, now: Date): Promise<void> {
    if (line.toQty === 0) {
      await this.release(
        tx,
        line.rows.map((row) => row.id),
        stateReason,
        now,
      );
      return;
    }
    const [kept, ...rest] = line.rows;
    if (!kept) {
      await tx.insert(wmsTables.stockReservations).values({
        targetType: 'SHIPMENT_LINE',
        targetId: line.lineId,
        shipmentLineId: line.lineId,
        skuId: line.skuId,
        warehouseId: line.warehouseId,
        quantity: line.toQty,
        status: 'confirmed',
        reason: 'stock-allocation',
      });
      return;
    }
    await this.release(
      tx,
      rest.map((row) => row.id),
      stateReason,
      now,
    );
    if (kept.quantity !== line.toQty) {
      const updated = await tx
        .update(wmsTables.stockReservations)
        .set({ quantity: line.toQty, updatedAt: now })
        .where(and(eq(wmsTables.stockReservations.id, kept.id), eq(wmsTables.stockReservations.status, 'confirmed')))
        .returning({ id: wmsTables.stockReservations.id });
      if (updated.length !== 1) throw new Error(`reservation ${kept.id} changed while settling`);
    }
  }

  private async release(tx: DbTx, reservationIds: readonly string[], stateReason: string, now: Date): Promise<void> {
    if (reservationIds.length === 0) return;
    const released = await tx
      .update(wmsTables.stockReservations)
      .set({ status: 'released', stateReason, invalidatedAt: now, updatedAt: now })
      .where(
        and(
          inArray(wmsTables.stockReservations.id, [...reservationIds]),
          eq(wmsTables.stockReservations.status, 'confirmed'),
        ),
      )
      .returning({ id: wmsTables.stockReservations.id });
    if (released.length !== reservationIds.length) {
      throw new Error(
        `reservations changed while settling: expected ${reservationIds.length}, released ${released.length}`,
      );
    }
  }

  /** 줄마다 확정 행 — 가장 오래된 행이 먼저. 정렬은 여기(TS)서 한다 — 입력 쿼리는 정렬하지 않는다. */
  private async loadConfirmedRows(tx: DbTx, lineIds: readonly string[]): Promise<Map<string, ConfirmedRow[]>> {
    const byLine = new Map<string, ConfirmedRow[]>();
    if (lineIds.length === 0) return byLine;
    const rows = await tx
      .select({
        id: wmsTables.stockReservations.id,
        lineId: wmsTables.stockReservations.shipmentLineId,
        quantity: wmsTables.stockReservations.quantity,
        createdAt: wmsTables.stockReservations.createdAt,
      })
      .from(wmsTables.stockReservations)
      .where(
        and(
          inArray(wmsTables.stockReservations.shipmentLineId, [...lineIds]),
          eq(wmsTables.stockReservations.status, 'confirmed'),
        ),
      );
    for (const row of rows) {
      const list = byLine.get(row.lineId) ?? [];
      list.push({ id: row.id, quantity: row.quantity, createdAt: row.createdAt });
      byLine.set(row.lineId, list);
    }
    for (const list of byLine.values()) list.sort(oldestFirst);
    return byLine;
  }
}
