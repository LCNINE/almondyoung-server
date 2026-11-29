import { allocate } from '../stock-allocation/allocate';
import type { AllocationTier, DemandLine } from '../stock-allocation/allocate';
import type { AllocationInput } from '../stock-allocation/allocation-inputs.reader';

/**
 * 순위 변경 미리보기 — 지금 입력에서 순위만 바꾼 가상 입력으로 같은 `allocate` 를 다시 돌려 차이를 낸다.
 * 설계: docs/superpowers/specs/2026-11-29-stock-allocation-function-design.md §7
 *
 * DB·시계를 모른다. 미리보기와 적용이 다른 코드로 계산되면 안 되므로 규칙을 여기서 한 벌 더 쓰지 않는다 —
 * `fromQty` 는 «지금 저장된 배정», `toQty` 는 «순위를 바꾼 뒤 `allocate` 가 주는 값»이라 순위를 쓰고 맞춘 결과와 줄 단위로 같다.
 * 그래서 순위와 상관없이 저장된 배정이 함수 결과와 어긋나 있던 줄도 나온다(맞추면 함께 바로잡힌다).
 */

export interface TierChangeRequest {
  fulfillmentOrderItemId: string;
  tier: AllocationTier;
}

export interface LineEffect {
  lineId: string;
  shipmentId: string;
  skuId: string;
  warehouseId: string;
  fromQty: number;
  toQty: number;
}

export interface BoxEffect {
  shipmentId: string;
  /** 바꾸려는 항목의 줄이 든 상자면 'target', 재고만 움직이는 남의 상자면 'other' */
  role: 'target' | 'other';
  lines: LineEffect[];
  /** 그 상자의 모든 줄이 전량 배정 */
  readyBefore: boolean;
  readyAfter: boolean;
}

export interface TierChangePreview {
  /** 배정이 바뀌는 상자만, shipmentId 순 */
  boxes: BoxEffect[];
  /** 순위는 바뀌지만 작업에 들어가 예약이 안 움직이는 항목 */
  unaffected: Array<{ fulfillmentOrderItemId: string; reason: 'in_progress' | 'handed_over' | 'no_draft_line' }>;
  /** 순위를 바꿀 수 없는 항목 — 하나라도 있으면 적용은 거절 */
  rejected: Array<{ fulfillmentOrderItemId: string; reason: 'handed_over' | 'supplier_box' }>;
}

export interface TierChangeFacts {
  handedOverItemIds: ReadonlySet<string>;
  /** 줄이 수요 줄이 아닌 살아 있는 상자(작업 중)에 있는 항목 — 그 줄은 `inputs` 에 없다 */
  inProgressItemIds: ReadonlySet<string>;
  supplierItemIds: ReadonlySet<string>;
}

const compareText = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1);

/**
 * `inputs` 는 영향받는 키들의 지금 입력, `boxLines` 는 그 키의 줄이 든 상자의 **모든** 줄(다른 SKU 포함)이다 —
 * `qty` 는 줄의 수량(필요량)이고 지금 배정은 `current` 가 준다. 상자에 대한 `boxLines` 가 없으면 `inputs` 의 그 상자 줄만 쓴다.
 */
export function previewTierChange(
  inputs: readonly AllocationInput[],
  current: ReadonlyMap<string, number>,
  boxLines: ReadonlyMap<string, ReadonlyArray<{ lineId: string; qty: number }>>,
  requests: readonly TierChangeRequest[],
  facts: TierChangeFacts,
): TierChangePreview {
  const itemsInInputs = new Set<string>();
  const handedOverInInputs = new Set<string>();
  for (const input of inputs) {
    for (const line of input.lines) {
      itemsInInputs.add(line.fulfillmentOrderItemId);
      if (line.handedOver) handedOverInInputs.add(line.fulfillmentOrderItemId);
    }
  }

  const requestedItems = new Set(requests.map((request) => request.fulfillmentOrderItemId));
  const applied = new Map<string, AllocationTier>();
  const unaffected: TierChangePreview['unaffected'] = [];
  const rejected: TierChangePreview['rejected'] = [];
  for (const itemId of [...requestedItems].sort(compareText)) {
    if (facts.handedOverItemIds.has(itemId) || handedOverInInputs.has(itemId)) {
      rejected.push({ fulfillmentOrderItemId: itemId, reason: 'handed_over' });
      continue;
    }
    if (facts.supplierItemIds.has(itemId)) {
      rejected.push({ fulfillmentOrderItemId: itemId, reason: 'supplier_box' });
      continue;
    }
    if (facts.inProgressItemIds.has(itemId)) {
      unaffected.push({ fulfillmentOrderItemId: itemId, reason: 'in_progress' });
    } else if (!itemsInInputs.has(itemId)) {
      unaffected.push({ fulfillmentOrderItemId: itemId, reason: 'no_draft_line' });
      continue;
    }
    // 같은 항목을 두 번 요청하면 뒤의 것이 이긴다
    const last = [...requests].reverse().find((request) => request.fulfillmentOrderItemId === itemId);
    if (last) applied.set(itemId, last.tier);
  }

  const lineMeta = new Map<string, { shipmentId: string; skuId: string; warehouseId: string; itemId: string }>();
  const inputLinesByShipment = new Map<string, Array<{ lineId: string; qty: number }>>();
  const afterQty = new Map<string, number>();
  const changed: LineEffect[] = [];

  for (const input of inputs) {
    const virtual: DemandLine[] = input.lines.map((line) => ({
      ...line,
      tier: applied.get(line.fulfillmentOrderItemId) ?? line.tier,
    }));
    const target = allocate(input.freeQty, virtual);
    for (const line of input.lines) {
      const toQty = target.get(line.lineId) ?? 0;
      const fromQty = current.get(line.lineId) ?? 0;
      afterQty.set(line.lineId, toQty);
      lineMeta.set(line.lineId, {
        shipmentId: line.shipmentId,
        skuId: input.skuId,
        warehouseId: input.warehouseId,
        itemId: line.fulfillmentOrderItemId,
      });
      const siblings = inputLinesByShipment.get(line.shipmentId) ?? [];
      siblings.push({ lineId: line.lineId, qty: line.qty });
      inputLinesByShipment.set(line.shipmentId, siblings);
      if (fromQty !== toQty) {
        changed.push({
          lineId: line.lineId,
          shipmentId: line.shipmentId,
          skuId: input.skuId,
          warehouseId: input.warehouseId,
          fromQty,
          toQty,
        });
      }
    }
  }

  const changedByShipment = new Map<string, LineEffect[]>();
  for (const effect of changed) {
    const list = changedByShipment.get(effect.shipmentId) ?? [];
    list.push(effect);
    changedByShipment.set(effect.shipmentId, list);
  }

  const boxes: BoxEffect[] = [...changedByShipment.keys()].sort(compareText).map((shipmentId) => {
    const lines = (changedByShipment.get(shipmentId) ?? []).sort((a, b) => compareText(a.lineId, b.lineId));
    const all = boxLines.get(shipmentId) ?? inputLinesByShipment.get(shipmentId) ?? [];
    const isTarget = [...lineMeta.entries()].some(
      ([, meta]) => meta.shipmentId === shipmentId && requestedItems.has(meta.itemId),
    );
    return {
      shipmentId,
      role: isTarget ? 'target' : 'other',
      lines,
      readyBefore: all.every((line) => (current.get(line.lineId) ?? 0) >= line.qty),
      readyAfter: all.every((line) => (afterQty.get(line.lineId) ?? current.get(line.lineId) ?? 0) >= line.qty),
    };
  });

  const byItem = (a: { fulfillmentOrderItemId: string }, b: { fulfillmentOrderItemId: string }) =>
    compareText(a.fulfillmentOrderItemId, b.fulfillmentOrderItemId);
  return { boxes, unaffected: unaffected.sort(byItem), rejected: rejected.sort(byItem) };
}
