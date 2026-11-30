import { and, eq, inArray, ne } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../../inventory/schema/inventory.schema';
import {
  assertFulfillmentInvariantsFor,
  assertStockConsistent,
  availableFromView,
  confirmedReserved,
  onHand,
} from '../../services/__support__';
import { readAllocationInputs } from '../allocation-inputs.reader';
import { describeError, isDemandBox, loadBoxes, ScenarioWorld, worldKeys } from './scenario-world';

/** 작업에 들어간 상자(draft 가 아니거나 배치에 든 상자)의 줄마다 확정 수량 */
export type PinnedSnapshot = ReadonlyMap<string, { shipmentId: string; confirmedQty: number }>;

export async function snapshotPinned(tx: DbTx, world: ScenarioWorld): Promise<PinnedSnapshot> {
  const snapshot = new Map<string, { shipmentId: string; confirmedQty: number }>();
  for (const box of await loadBoxes(tx, world)) {
    if (isDemandBox(box)) continue;
    for (const line of box.lines) snapshot.set(line.id, { shipmentId: box.id, confirmedQty: line.confirmedQty });
  }
  return snapshot;
}

/**
 * 매 걸음 뒤 부른다 — 판정자가 오라클이다. 깨진 것을 모두 모아 `context`(씨앗·걸음·동작 이름)와 함께 문자열 하나로 던진다.
 *
 * 1. 저장된 배정 = 함수 결과 (판정자: 다른 줄 0, 떠돌이 0)
 * 2. 고정분 불변 — 이 걸음의 동작이 직접 다루지 않은 작업 중 상자의 줄별 확정 수량이 그대로
 * 3. 판매 가능 수량 — SKU 마다 뷰의 가용 = ON_HAND − 확정 합 ≥ 0, 원장 = 이벤트 합
 * 4. 수요 줄마다 확정 행 하나 이하, 줄 `reserved_qty` = 확정 합, 출고 불변식
 */
export async function assertAllocationHolds(
  tx: DbTx,
  world: ScenarioWorld,
  before: PinnedSnapshot,
  context: string,
  touchedShipmentIds: readonly string[] = [],
): Promise<void> {
  const problems: string[] = [];

  // 판정자를 세계의 (창고, SKU) 키로만 잰다 — 세계 SKU 의 확정 예약이 다른 창고에 있으면 그 몫을 못 본다
  const elsewhere = await tx
    .select({ id: wmsTables.stockReservations.id, warehouseId: wmsTables.stockReservations.warehouseId })
    .from(wmsTables.stockReservations)
    .where(
      and(
        inArray(wmsTables.stockReservations.skuId, world.skuIds),
        eq(wmsTables.stockReservations.status, 'confirmed'),
        ne(wmsTables.stockReservations.warehouseId, world.warehouseId),
      ),
    );
  if (elsewhere.length > 0) {
    problems.push(
      `세계 SKU 의 확정 예약 ${elsewhere.length}개가 세계 창고 밖에 있다 ${JSON.stringify(elsewhere.slice(0, 5))}`,
    );
  }

  const summary = await world.services.on(tx).judge.judgeIn(tx, worldKeys(world));
  if (summary.driftedLines !== 0 || summary.strayReservations !== 0) {
    problems.push(`저장된 배정이 함수 결과와 다르다 ${JSON.stringify(summary)}`);
  }

  const boxes = await loadBoxes(tx, world);
  const lines = boxes.flatMap((box) => box.lines);
  const confirmedByLine = new Map(lines.map((line) => [line.id, line.confirmedQty]));
  const touched = new Set(touchedShipmentIds);
  for (const [lineId, pinned] of before) {
    if (touched.has(pinned.shipmentId)) continue;
    const now = confirmedByLine.get(lineId) ?? 0;
    if (now !== pinned.confirmedQty) {
      problems.push(`고정분이 움직였다: 상자 ${pinned.shipmentId} 줄 ${lineId} ${pinned.confirmedQty} → ${now}`);
    }
  }

  for (const skuId of world.skuIds) {
    const stock = await onHand(tx, skuId, world.warehouseId);
    const reserved = await confirmedReserved(tx, skuId, world.warehouseId);
    const available = await availableFromView(tx, skuId, world.warehouseId);
    if (available !== stock - reserved || available < 0) {
      problems.push(`판매 가능 수량: SKU ${skuId} 가용 ${available}, ON_HAND ${stock} − 확정 ${reserved}`);
    }
    try {
      await assertStockConsistent(tx, { skuId, warehouseId: world.warehouseId, onHand: stock, reserved });
    } catch (error) {
      problems.push(`재고 일관성: SKU ${skuId} ${describeError(error)}`);
    }
  }

  for (const box of boxes) {
    for (const line of box.lines) {
      if (isDemandBox(box) && line.confirmedRows > 1) {
        problems.push(`수요 줄 ${line.id} 에 확정 행이 ${line.confirmedRows}개`);
      }
      if (line.reservedQty !== line.confirmedQty) {
        problems.push(`줄 ${line.id} reserved_qty ${line.reservedQty} ≠ 확정 합 ${line.confirmedQty}`);
      }
    }
  }
  if (boxes.length > 0) {
    try {
      await assertFulfillmentInvariantsFor(
        tx,
        boxes.map((box) => box.id),
      );
    } catch (error) {
      problems.push(`출고 불변식: ${describeError(error)}`);
    }
  }

  if (problems.length > 0) throw new Error(`${context}\n- ${problems.join('\n- ')}`);
}

/** 한 걸음 뒤 세계의 모양 — 시나리오가 빈 세계로 통과하지 않는지 세는 데 쓴다 */
export interface StepShape {
  /** 받을 자격이 있는 수요가 나눌 재고보다 많은 키가 있다 */
  shortage: boolean;
  /** 고정분이 있는 키가 있다 */
  pinned: boolean;
  /** 수요 줄의 순위가 둘 이상 섞여 있다 */
  tierMix: boolean;
}

export async function shapeOf(tx: DbTx, world: ScenarioWorld): Promise<StepShape> {
  const inputs = await readAllocationInputs(tx, worldKeys(world));
  const shortage = inputs.some((input) => {
    const wanted = input.lines
      .filter((line) => line.handedOver || line.tier !== 'hold')
      .reduce((sum, line) => sum + line.qty, 0);
    return wanted > Math.max(0, input.freeQty);
  });
  const tiers = new Set(inputs.flatMap((input) => input.lines.map((line) => line.tier)));
  return { shortage, pinned: inputs.some((input) => input.pinnedQty > 0), tierMix: tiers.size >= 2 };
}
