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

export function summarizeDrift(checkedKeys: number, drifts: readonly AllocationDrift[]): DriftSummary {
  const shipmentsByKey = new Map<string, Set<string>>();
  const losing = new Set<string>();
  const gaining = new Set<string>();
  for (const drift of drifts) {
    const key = `${drift.warehouseId}:${drift.skuId}`;
    const shipments = shipmentsByKey.get(key) ?? new Set<string>();
    shipments.add(drift.shipmentId);
    shipmentsByKey.set(key, shipments);
    (drift.targetQty < drift.currentQty ? losing : gaining).add(drift.shipmentId);
  }
  return {
    checkedKeys,
    driftedKeys: shipmentsByKey.size,
    driftedLines: drifts.length,
    shipmentsLosing: losing.size,
    shipmentsGaining: gaining.size,
    maxShipmentsPerKey: Math.max(0, ...[...shipmentsByKey.values()].map((shipments) => shipments.size)),
    sample: drifts.slice(0, SAMPLE_SIZE),
  };
}
