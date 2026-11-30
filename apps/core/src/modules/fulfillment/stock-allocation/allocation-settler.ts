import { HttpException, Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { StockAllocationPort, StockKeyRef } from '../../inventory/shared/ports/stock-allocation.port';
import { UnifiedReservationService } from '../../inventory/shared/services/unified-reservation.service';
import { ShipmentReservationService } from '../services/shipment-reservation.service';
import { diffAllocation } from './allocation-diff';
import {
  AllocationInput,
  readAllocationInputs,
  readCurrentAllocation,
  readPinnedQty,
  StockKey,
} from './allocation-inputs.reader';
import { assertStockAvailabilityLocksHeld } from '../../inventory/shared/locks/stock-availability-lock';
import { lockBoxesForStockChange, WidenLocks, withAllocationLocks } from './allocation-locks';
import { SettleCause, stateReasonOf } from './settle-cause';

/**
 * 재고 배정 맞추기 — 한 (창고, SKU)의 예약 행을 `allocate` 결과에 맞춘다 (설계 §4).
 * draft 상자 줄의 예약 행을 고치는 **유일한 길**이다(출고 소모·회수 복원은 작업 중인 상자의 일이라 예외).
 *
 * 두 걸음이 잠금 절차(§10, `withAllocationLocks`) 위에서 돈다:
 *  1) `planSettle` — 키들의 상태를 읽어 차이를 계산한다. 쓰지 않는다. 잠금 없이 한 번(어림), 잠금 아래에서 한 번 더 돈다.
 *     원장 경로에서 키 잠금을 쥐고 일관되게 읽은(`allocationReadsAgree`) 빈 계획이면 한 번으로 끝난다.
 *  2) `applySettle` — 계산된 차이를 쓴다. **잠금 아래에서 다시 계산한 계획에만 한다** — 바뀔 줄·떠돌이의 상자 묶음과 키의
 *     (SKU, 창고) 잠금을 쥐고 있으니 계획과 쓰는 순간 사이에 그 예약 행을 바꾸거나 그 줄에 확정 행을 더할 수 있는 명령이 없다.
 *     그래서 INSERT 앞에 «이미 생겼나»를 다시 보지 않는다. UPDATE 는 읽은 상태(확정·수량)를 조건으로 걸어, 그래도 어긋나면
 *     조용히 덮지 않고 `Error`(500) 로 끊는다 — 잠금이 깨졌다는 뜻이라 다시 시도할 일이 아니다.
 * 잠금 절차의 실패(넓히기 상한 초과, 교착)만 409 `STOCK_ALLOCATION_BUSY` 다. 원장 경로(`StockEventStore`)가 부른다.
 * 상자 쪽 명령은 뒤 태스크가 잇는다.
 *
 * 떠돌이 예약을 푼 상자(살아 있지 않은 상자)는 투영만 맞춘다(`syncReservationProjections`) — 불변식 검사도 버전 증가도 없다.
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
  /**
   * 부르는 쪽이 `keys` 의 (SKU, 창고) 잠금을 이미 쥐었다(원장 경로) — 쥐지 않았으면 던진다. 그러면 계획이 비었을 때(바꿀 줄·떠돌이 0)
   * savepoint·잠금 없이 끝낸다. 키 잠금을 쥐면 배정을 바꾸는 명령은 커밋하지 못하고, 키 잠금 없이 입력을 바꾸는 명령(`plan`·배치 시작·
   * 재계획 대기·미룬 합포장)은 상자를 고정분으로 굳히는 것뿐이다. 바꿀 것이 없던 키에서 고정되는 줄은 지금 배정 = 목표인 채로 빠지므로
   * (재계획 대기·미룬 합포장은 덜 예약된 상자도 굳히지만 결론은 같다) 남은 줄의 목표도 그대로다 — 그 뒤에도 바꿀 것이 없다.
   * 한 번의 읽기 안 문장 사이 찢김(합계는 굳기 전, 지금 배정은 굳은 뒤를 본 읽기)은 일치 검사(`allocationReadsAgree`)가 거른다 —
   * 어긋나면 빈 계획이어도 잠금 아래 다시 계산한다.
   * **비지 않은 계획은 믿지 않는다** — 그 상자가 그 사이 고정분이 될 수 있어 잠금 아래 다시 계산이 거른다(계획의 항목 id 를 어림으로 쓴다).
   */
  keyLocksHeldByCaller?: true;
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
  warehouseId: string;
  qty: number;
}

/**
 * 계산된 차이. `lines` 는 키마다 «줄이는 줄 → 늘리는 줄» 순서다.
 * 수량은 그대로인데 확정 행이 여럿인 줄(옛 줄)도 들어 있다 — 행을 하나로 합친다.
 */
export interface SettlePlan {
  lines: LinePlan[];
  strays: StrayPlan[];
}

/** `planSettle` 이 읽은 것 — 계획과, 그 계획을 낸 문장들이 한 상태를 봤는지(`allocationReadsAgree`). */
interface PlanRead {
  plan: SettlePlan;
  readsAgree: boolean;
}

const NO_CHANGE: SettleResult = { changed: [], releasedStrays: 0 };

/**
 * 계획 읽기의 문장들(수요 줄 → … → 지금 배정 → 확정 행)이 한 상태를 봤는가. 한 문장 안은 한 스냅숏이지만 문장 사이에는
 * 키 잠금 없이 상자를 굳히는 명령(`plan`·배치 시작·재계획 대기·미룬 합포장)이나 빼기(배치에서 나와 수요 줄로 돌아옴)가 커밋할 수 있다.
 * 확정 행은 키 잠금 아래에서만 바뀌므로(원장 경로는 그 잠금을 쥐었다) 일관된 읽기에서는 늘 둘이 같다:
 *  - 수요 줄마다 확정 행 수량 합 = 지금 배정(없으면 0) — 수요 줄 읽기 뒤에 굳은 줄은 지금 배정에서 빠져 어긋난다.
 *  - 지금 배정의 줄은 모두 수요 줄 읽기에 있다 — 수요 줄 읽기 뒤에 빼기로 돌아온 줄은 지금 배정에만 있어 어긋난다.
 * 어긋남은 확정 행이 있는 줄에서만 보인다. 확정 행이 없는 줄은 굳든 풀리든 나눌 재고(고정분)를 바꾸지 않아 계획이 한 상태의 것과 같다.
 */
export function allocationReadsAgree(
  demandLineIds: readonly string[],
  current: ReadonlyMap<string, number>,
  rowsByLine: ReadonlyMap<string, readonly ConfirmedRow[]>,
): boolean {
  const demand = new Set(demandLineIds);
  for (const lineId of current.keys()) if (!demand.has(lineId)) return false;
  return demandLineIds.every((lineId) => {
    const rowsQty = (rowsByLine.get(lineId) ?? []).reduce((sum, row) => sum + row.quantity, 0);
    return rowsQty === (current.get(lineId) ?? 0);
  });
}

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

/** 확정 합이 바뀐 키의 SKU(정렬) — 줄 몫의 증감과 푼 떠돌이 수량을 키마다 더해 0 이 아닌 것. */
function skusWithChangedTotal(changed: readonly SettledLine[], strays: readonly StrayPlan[]): string[] {
  const deltaByKey = new Map<string, { skuId: string; delta: number }>();
  const add = (key: StockKey, delta: number) => {
    const id = `${key.warehouseId}:${key.skuId}`;
    const entry = deltaByKey.get(id) ?? { skuId: key.skuId, delta: 0 };
    entry.delta += delta;
    deltaByKey.set(id, entry);
  };
  for (const line of changed) add(line, line.toQty - line.fromQty);
  for (const stray of strays) add(stray, -stray.qty);
  const skuIds = [...deltaByKey.values()].filter((entry) => entry.delta !== 0).map((entry) => entry.skuId);
  return [...new Set(skuIds)].sort();
}

/** 위반 하나를 한 줄로 — `fulfillment-invariant.service.ts` 의 `{ kind, resourceId, message }`. */
function violationText(violation: unknown): string {
  if (typeof violation !== 'object' || violation === null) return String(violation);
  const kind = 'kind' in violation ? String(violation.kind) : '?';
  const resourceId = 'resourceId' in violation ? String(violation.resourceId) : '?';
  const message = 'message' in violation ? String(violation.message) : '';
  return `${kind}(${resourceId}) ${message}`.trim();
}

/** 재계산 실패의 내용 — HttpException 이면 응답의 `code` 와 위반 목록, 아니면 오류 이름·메시지. */
function failureDetailOf(error: unknown): string {
  if (error instanceof HttpException) {
    const response = error.getResponse();
    if (typeof response === 'object' && response !== null) {
      const code =
        'code' in response && typeof response.code === 'string' ? response.code : `HTTP ${error.getStatus()}`;
      const violations = 'violations' in response && Array.isArray(response.violations) ? response.violations : [];
      return violations.length > 0 ? `${code}: ${violations.map(violationText).join('; ')}` : code;
    }
  }
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

@Injectable()
export class StockAllocationSettler implements StockAllocationPort {
  private readonly logger = new Logger(StockAllocationSettler.name);

  constructor(
    private readonly reservations: ShipmentReservationService,
    private readonly unifiedReservation: UnifiedReservationService,
  ) {}

  lockBoxes(changes: readonly (StockKeyRef & { delta: number })[], tx: DbTx): Promise<void> {
    return lockBoxesForStockChange(tx, changes);
  }

  pinnedQty(key: StockKeyRef, tx: DbTx): Promise<number> {
    return readPinnedQty(tx, key);
  }

  async settleAfterLedger(keys: readonly StockKeyRef[], eventId: string, tx: DbTx): Promise<void> {
    await this.settle(keys, { kind: 'ledger', eventId }, tx, {
      sellableByCaller: true,
      keyLocksHeldByCaller: true,
    });
  }

  /**
   * 주어진 키들을 `allocate` 결과에 맞춘다. 반드시 부르는 쪽 트랜잭션 안에서 돈다. 키가 비면 아무것도 하지 않는다.
   * 잠금 아래에서 다시 계산한 계획이 잠근 항목 밖을 건드리면 `WidenLocks` 로 넓혀 다시 한다.
   * 끝내 못 잠그거나 교착이면 `StockAllocationBusyError`(409 `STOCK_ALLOCATION_BUSY`).
   */
  async settle(
    keys: readonly StockKey[],
    cause: SettleCause,
    tx: DbTx,
    options: SettleOptions = {},
  ): Promise<SettleResult> {
    if (keys.length === 0) return NO_CHANGE;
    let estimated: SettlePlan | undefined;
    if (options.keyLocksHeldByCaller) {
      await assertStockAvailabilityLocksHeld(
        tx,
        keys.map(({ skuId, warehouseId }) => ({ skuId, warehouseId })),
      );
      const { plan, readsAgree } = await this.planSettle(keys, tx);
      if (readsAgree && plan.lines.length === 0 && plan.strays.length === 0) return NO_CHANGE;
      estimated = plan;
    }
    return withAllocationLocks(
      tx,
      keys,
      async () => fulfillmentOrderItemIdsOf(estimated ?? (await this.planSettle(keys, tx)).plan),
      (lockedItemIds, savepoint) => this.settleLocked(keys, cause, lockedItemIds, savepoint, options),
    );
  }

  /**
   * 이미 잠금을 쥔 채 맞춘다 — `withAllocationLocks` 의 body 안에서만 부른다. `keys` 의 (SKU, 창고) 잠금과
   * `lockedItemIds` 의 상자 묶음을 그 savepoint 가 쥐고 있어야 한다. 잠금 아래에서 다시 계산한 계획이 잠근 항목 밖을
   * 건드리면 `WidenLocks` 를 던진다 — 부르는 쪽의 `withAllocationLocks` 가 savepoint 를 되돌리고 넓혀 다시 한다.
   *
   * 맞추기 앞에 같은 잠금 아래서 입력을 더 바꾸는 명령(순위 명령: 토큰 확인 → 순위 쓰기 → 맞추기)이 «확인한 것 = 맞춘 것»을
   * 지키려고 쓴다 — `settle` 을 따로 부르면 잠금을 한 번 놓았다 다시 잡는 틈이 생긴다.
   */
  async settleLocked(
    keys: readonly StockKey[],
    cause: SettleCause,
    lockedItemIds: ReadonlySet<string>,
    savepoint: DbTx,
    options: SettleOptions = {},
  ): Promise<SettleResult> {
    if (keys.length === 0) return NO_CHANGE;
    const { plan } = await this.planSettle(keys, savepoint);
    const outside = fulfillmentOrderItemIdsOf(plan).filter((id) => !lockedItemIds.has(id));
    if (outside.length > 0) throw new WidenLocks(outside);
    return this.applySettle(plan, cause, options, savepoint);
  }

  /**
   * 걸음 1 — 키들의 상태를 읽어 차이를 계산한다. 쓰지 않는다. 읽은 문장들이 한 상태를 봤는지도 함께 낸다 —
   * 빈 출구(원장 경로)만 그것을 본다. 잠금 아래 계획은 계획만 쓴다.
   */
  private async planSettle(keys: readonly StockKey[], tx: DbTx): Promise<PlanRead> {
    const inputs = (await readAllocationInputs(tx, keys)).sort(keyOrder);
    const current = await readCurrentAllocation(tx, keys);
    const demandLineIds = inputs.flatMap((input) => input.lines.map((line) => line.lineId));
    const rowsByLine = await this.loadConfirmedRows(tx, demandLineIds);
    const lines = inputs.flatMap((input) => this.planKey(input, current, rowsByLine));
    const strays = await this.planStrays(tx, inputs);
    return { plan: { lines, strays }, readsAgree: allocationReadsAgree(demandLineIds, current, rowsByLine) };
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
    const strays = inputs.flatMap((input) =>
      input.strays.map((stray) => ({ ...stray, skuId: input.skuId, warehouseId: input.warehouseId })),
    );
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
        warehouseId: stray.warehouseId,
        qty: stray.qty,
      };
    });
  }

  /**
   * 걸음 2 — 계산된 차이를 쓴다. 예약 행 → 배정이 바뀐 draft 상자(id 순, 한 번에: 버전 → 투영·불변식) → 떠돌이를 푼 상자(id 순, 한 번에: 투영만)
   * → 판매 가능 수량. 한 상자가 둘 다일 수는 없다(수요 줄은 draft 상자, 떠돌이는 살아 있지 않은 상자).
   * 판매 가능 수량은 확정 합이 실제로 바뀐 키의 SKU 만 다시 계산한다 — 줄 사이에 옮기기만 한 키는 합이 그대로다.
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
    const changedShipmentIds = [...new Set(changed.map((line) => line.shipmentId))].sort();
    if (changedShipmentIds.length > 0) {
      await this.reservations.bumpReservationVersions(changedShipmentIds, tx);
      try {
        await this.reservations.recomputeMany(changedShipmentIds, tx);
      } catch (error) {
        this.reportRecomputeFailure(changedShipmentIds, changed, error);
        throw error;
      }
    }
    await this.reservations.syncReservationProjections([...new Set(plan.strays.map((stray) => stray.shipmentId))], tx);

    if (!options.sellableByCaller) {
      for (const skuId of skusWithChangedTotal(changed, plan.strays)) {
        await this.unifiedReservation.recalculateSellableForSku(skuId, tx);
      }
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

  /**
   * 배정이 바뀐 상자의 재계산. 그 출고주문의 불변식이 이미 깨져 있으면(예: 셀메이트 출고 반영이 항목만 채우고 상자를 draft 로
   * 둔 채 `close-shipped-shipments` 전) 409 `FULFILLMENT_INVARIANT_VIOLATION` 이 그 키의 맞추기를 통째로 막는다. 응답만으로는
   * 어느 상자인지 모르므로 키·상자·위반 내용을 남긴다 — 부르는 쪽이 그대로 다시 던진다(동작은 그대로).
   */
  private reportRecomputeFailure(
    shipmentIds: readonly string[],
    changed: readonly SettledLine[],
    error: unknown,
  ): void {
    const keys = [...new Set(changed.map((line) => `${line.warehouseId}:${line.skuId}`))];
    this.logger.error(
      `재고 배정 맞추기: 상자 ${shipmentIds.join(', ')} 의 재계산이 실패했다 — 키(창고:SKU) ${keys.join(', ')} · ${failureDetailOf(error)}`,
    );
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
        .where(
          and(
            eq(wmsTables.stockReservations.id, kept.id),
            eq(wmsTables.stockReservations.status, 'confirmed'),
            eq(wmsTables.stockReservations.quantity, kept.quantity),
          ),
        )
        .returning({ id: wmsTables.stockReservations.id });
      if (updated.length !== 1) {
        throw new Error(
          `reservation ${kept.id} is no longer confirmed with quantity ${kept.quantity} — ` +
            'it changed between plan and apply, which must not happen under the allocation locks',
        );
      }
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
        `reservations changed between plan and apply, which must not happen under the allocation locks: ` +
          `expected ${reservationIds.length} confirmed, released ${released.length}`,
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
