import { allocate } from './allocate';
import type { AllocationInput } from './allocation-inputs.reader';

/** 저장된 배정이 함수 결과와 다른 줄 하나. */
export interface AllocationDrift {
  warehouseId: string;
  skuId: string;
  lineId: string;
  shipmentId: string;
  /** 지금 그 줄의 확정 예약 합 */
  currentQty: number;
  /** `allocate` 가 주는 수량 */
  targetQty: number;
}

export interface DriftSummary {
  checkedKeys: number;
  driftedKeys: number;
  driftedLines: number;
  /** 목표가 지금보다 적은 줄이 하나라도 있는 상자 수 */
  shipmentsLosing: number;
  /** 목표가 지금보다 많은 줄이 하나라도 있는 상자 수 */
  shipmentsGaining: number;
  /** 한 (창고, SKU)에서 배정이 바뀌는 상자 수의 최댓값 — 맞추기가 한 번에 잠가야 할 상자 수의 어림이다 */
  maxShipmentsPerKey: number;
  /** 잃는 줄들이 잃는 수량의 합 */
  qtyLosing: number;
  /** 얻는 줄들이 얻는 수량의 합 */
  qtyGaining: number;
  /**
   * 잃는 줄 없이 얻기만 하는 키 수. 순서가 바뀐 것이 아니라 «함수라면 줬을 재고를 아직 안 잡은» 것이다
   * (재시도 워커의 틱당 상한, 우선할당 몫 남겨 두기 등) — 전환 때 누구의 재고도 빼앗지 않는다.
   */
  gainOnlyKeys: number;
  /** 살아 있지 않은 상자의 줄에 남은 확정 예약 수 — 맞추기가 푼다. 판정자는 세기만 한다 */
  strayReservations: number;
  /** 앞 20건 */
  sample: AllocationDrift[];
}

const SAMPLE_SIZE = 20;

/** 한 키의 목표(`allocate`)와 지금 배정을 견줘 다른 줄만 줄 id 순으로 돌려준다. 예약이 없는 줄의 지금 값은 0 이다. */
export function diffAllocation(input: AllocationInput, current: ReadonlyMap<string, number>): AllocationDrift[] {
  const target = allocate(input.freeQty, input.lines);
  return input.lines
    .map((line) => ({
      warehouseId: input.warehouseId,
      skuId: input.skuId,
      lineId: line.lineId,
      shipmentId: line.shipmentId,
      currentQty: current.get(line.lineId) ?? 0,
      targetQty: target.get(line.lineId) ?? 0,
    }))
    .filter((drift) => drift.currentQty !== drift.targetQty)
    .sort((a, b) => (a.lineId < b.lineId ? -1 : a.lineId > b.lineId ? 1 : 0));
}

export function summarizeDrift(
  checkedKeys: number,
  drifts: readonly AllocationDrift[],
  strayReservations = 0,
): DriftSummary {
  const byKey = new Map<string, { shipments: Set<string>; loses: boolean }>();
  const losing = new Set<string>();
  const gaining = new Set<string>();
  let qtyLosing = 0;
  let qtyGaining = 0;
  for (const drift of drifts) {
    const key = `${drift.warehouseId}:${drift.skuId}`;
    const entry = byKey.get(key) ?? { shipments: new Set<string>(), loses: false };
    entry.shipments.add(drift.shipmentId);
    byKey.set(key, entry);
    if (drift.targetQty < drift.currentQty) {
      entry.loses = true;
      losing.add(drift.shipmentId);
      qtyLosing += drift.currentQty - drift.targetQty;
    } else {
      gaining.add(drift.shipmentId);
      qtyGaining += drift.targetQty - drift.currentQty;
    }
  }
  const entries = [...byKey.values()];
  return {
    checkedKeys,
    driftedKeys: entries.length,
    driftedLines: drifts.length,
    shipmentsLosing: losing.size,
    shipmentsGaining: gaining.size,
    maxShipmentsPerKey: Math.max(0, ...entries.map((entry) => entry.shipments.size)),
    qtyLosing,
    qtyGaining,
    gainOnlyKeys: entries.filter((entry) => !entry.loses).length,
    strayReservations,
    sample: drifts.slice(0, SAMPLE_SIZE),
  };
}
