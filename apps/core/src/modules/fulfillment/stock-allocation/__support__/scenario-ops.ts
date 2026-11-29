import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../../inventory/schema/inventory.schema';
import { confirmedReserved, onHand, receiveStock } from '../../services/__support__';
import type { AllocationTier } from '../allocate';
import { readPinnedQty } from '../allocation-inputs.reader';
import { intBetween, pickAny, pickOne } from './seeded-random';
import {
  attempt,
  Attempt,
  isDemandBox,
  isFullyReserved,
  loadBoxes,
  placeOrder,
  randomOrderLines,
  ScenarioBox,
  ScenarioOrder,
  ScenarioWorld,
} from './scenario-world';

/**
 * 무작위 시나리오의 동작들 — 전부 실제 서비스를 부른다. 예약 행·원장을 직접 고치지 않는다.
 * 예외 하나: `tier` 는 순위 명령이 생기기 전(Task 18)까지 `allocation_tier` 를 직접 쓰고 맞추기를 부른다.
 *
 * 이름은 고정이다 — 뒤 태스크가 스펙의 `ENABLED` 에 이름을 더해 하나씩 켠다.
 */
export const SCENARIO_OP_NAMES = [
  'order',
  'receive',
  'deduct',
  'stocktake-down',
  'tier',
  'split',
  'plan',
  'back-to-draft',
  'dispatch',
  'cancel-line',
  'amend',
] as const;
export type ScenarioOpName = (typeof SCENARIO_OP_NAMES)[number];

export interface OpOutcome {
  /** 지금 세계에서 할 수 있어 실행했다. 대상이 없으면 false */
  ran: boolean;
  /** 이 동작이 직접 다룬 상자 — 고정분 불변 확인에서 뺀다 */
  touchedShipmentIds: string[];
  /** 서비스가 도메인 거절(4xx)로 물리쳤으면 그 설명. 되돌렸으므로 세계는 그대로다 */
  rejection?: string;
}

export interface ScenarioOp {
  name: ScenarioOpName;
  /** 할 수 있으면 실행하고 ran=true. 도메인 거절은 savepoint 로 되돌리고 ran=true·rejection. 그 밖의 예외는 던진다 */
  run(tx: DbTx, world: ScenarioWorld, random: () => number): Promise<OpOutcome>;
}

const NOT_RUN: OpOutcome = { ran: false, touchedShipmentIds: [] };
const TIERS: AllocationTier[] = ['priority', 'normal', 'low', 'hold'];

function outcomeOf(result: Attempt<unknown>, touchedShipmentIds: string[]): OpOutcome {
  return result.ok ? { ran: true, touchedShipmentIds } : { ran: true, touchedShipmentIds, rejection: result.rejection };
}

/**
 * 정당한 도메인 거절이 없는 동작(입고·순위)의 결과 — 거절도 결함이라 삼키지 않고 던진다.
 * 삼키면 «늘 거절되는 동작»이 매 걸음 아무것도 바꾸지 않은 채 초록으로 지나간다.
 */
function mustApply(name: ScenarioOpName, result: Attempt<unknown>, touchedShipmentIds: string[]): OpOutcome {
  if (!result.ok) throw new Error(`${name}: 거절될 까닭이 없는 동작이 거절됐다 — ${result.rejection}`);
  return { ran: true, touchedShipmentIds };
}

const key = (name: string) => `scenario-${name}-${randomUUID()}`;
const totalQty = (box: ScenarioBox) => box.lines.reduce((sum, line) => sum + line.qty, 0);
/** 사람이 손댈 수 있는 상자 — 배치에 들어가지 않은 것 */
const idle = (box: ScenarioBox) => !box.inBatch;

/** 기존 주문들의 발견 시각 사이의 무작위 시각 — 늦게 만든 주문이 먼저 발견된 것일 수 있어야 함수와 옛 경로가 갈린다 */
function discoveryBetween(orders: readonly ScenarioOrder[], random: () => number): Date {
  if (orders.length === 0) return new Date('2026-01-01T00:00:00Z');
  const times = orders.map((order) => order.discoveredAt.getTime());
  const earliest = Math.min(...times);
  const latest = Math.max(...times);
  return new Date(earliest + Math.floor(random() * (latest - earliest + 1)));
}

const order: ScenarioOp = {
  name: 'order',
  async run(tx, world, random) {
    const lines = randomOrderLines(world, random);
    const discoveredAt = discoveryBetween(world.orders, random);
    const result = await attempt(tx, (sp) => placeOrder(sp, world, { lines, discoveredAt }));
    if (result.ok) world.orders.push(result.value);
    return outcomeOf(result, []);
  },
};

const receive: ScenarioOp = {
  name: 'receive',
  async run(tx, world, random) {
    const skuId = pickAny(world.skuIds, random);
    const quantity = intBetween(random, 1, 6);
    const result = await attempt(tx, (sp) =>
      receiveStock(world.services.on(sp).logistics.command, sp, {
        skuId,
        warehouseId: world.warehouseId,
        locationId: world.locationId,
        quantity,
      }),
    );
    return mustApply('receive', result, []);
  },
};

/**
 * 차감(예약 가드를 지난다)의 세 갈래. 한 걸음에 할 수 있는 갈래 가운데 하나를 고른다 — 가용 안이 가장 자주 나온다.
 * - `within-available`: 가용(ON_HAND − 확정 예약 합) 안 → 적용되어야 한다. 거절되면 결함.
 * - `into-pinned`: 차감 뒤 ON_HAND 가 고정분보다 적어진다 → 거절되어야 한다(설계 §6). 적용되면 결함.
 * - `into-draft`: draft 줄의 예약까지 파고들되 고정분은 남긴다. 지금 가드는 확정 예약 합 기준이라 거절하고,
 *   Task 9 가 고정분 기준으로 바꾸면 적용된다 — 그때 `INTO_DRAFT_EXPECT` 한 줄을 'applied' 로 바꾼다.
 */
const DEDUCT_BRANCHES = ['within-available', 'into-pinned', 'into-draft'] as const;
type DeductBranch = (typeof DEDUCT_BRANCHES)[number];
type Expectation = 'applied' | 'rejected' | 'either';
// Task 9: 이 갈래는 적용되어야 한다 — 가드가 고정분 기준이 되면 'applied' 로 바꾼다
const INTO_DRAFT_EXPECT: Expectation = 'either';
const DEDUCT_EXPECT: Record<DeductBranch, Expectation> = {
  'within-available': 'applied',
  'into-pinned': 'rejected',
  'into-draft': INTO_DRAFT_EXPECT,
};
/** (SKU, 갈래) 후보의 무게 — 가용 안이 적용률을 받친다 */
const DEDUCT_WEIGHT: Record<DeductBranch, number> = { 'within-available': 3, 'into-pinned': 1, 'into-draft': 1 };

const deduct: ScenarioOp = {
  name: 'deduct',
  async run(tx, world, random) {
    // (SKU, 갈래)를 함께 고른다 — SKU 를 먼저 고르면 부족한 세계에서는 가용이 0 인 SKU 가 잦아 «거절 기대» 갈래만 남는다
    const candidates: Array<{ skuId: string; branch: DeductBranch; range: [number, number]; facts: string }> = [];
    for (const skuId of world.skuIds) {
      const stock = await onHand(tx, skuId, world.warehouseId);
      const reserved = await confirmedReserved(tx, skuId, world.warehouseId);
      const pinned = await readPinnedQty(tx, { warehouseId: world.warehouseId, skuId });
      // 갈래마다 차감 수량의 범위 [하한, 상한]. ON_HAND 를 넘기지 않는다 — 넘기면 다른 까닭(재고 부족)의 거절이 된다
      const ranges: Record<DeductBranch, [number, number]> = {
        'within-available': [1, Math.min(3, stock - reserved)],
        'into-pinned': [stock - pinned + 1, stock],
        'into-draft': [Math.max(1, stock - reserved + 1), stock - pinned],
      };
      for (const branch of DEDUCT_BRANCHES) {
        const range = ranges[branch];
        if (range[0] < 1 || range[0] > range[1]) continue;
        const facts = `ON_HAND ${stock}, 확정 ${reserved}, 고정분 ${pinned}`;
        for (let weight = 0; weight < DEDUCT_WEIGHT[branch]; weight += 1)
          candidates.push({ skuId, branch, range, facts });
      }
    }
    const picked = pickOne(candidates, random);
    if (!picked) return NOT_RUN;
    const { skuId, branch } = picked;
    const [low, high] = picked.range;
    const quantity = intBetween(random, low, Math.min(high, low + 2));
    const result = await attempt(tx, (sp) =>
      world.services
        .on(sp)
        .logistics.command.adjustDown(
          { skuId, warehouseId: world.warehouseId, quantity, reason: 'scenario-deduct', idempotencyKey: key('deduct') },
          sp,
        ),
    );
    const facts = `${picked.facts}, 차감 ${quantity}`;
    const expected = DEDUCT_EXPECT[branch];
    if (expected === 'applied' && !result.ok) {
      throw new Error(`deduct(${branch}): 적용되어야 하는데 거절됐다 (${facts}) — ${result.rejection}`);
    }
    if (expected === 'rejected' && result.ok) {
      throw new Error(`deduct(${branch}): 고정분까지 파고드는 차감이 거절되지 않았다 (${facts})`);
    }
    return outcomeOf(result, []);
  },
};

/**
 * 실사 차감 — 예약 가드를 건너뛴다. 고정분 아래로는 내리지 않는다(그건 이 프로젝트가 바꾸지 않는 거절·경고 갈래다, 설계 §6).
 */
const stocktakeDown: ScenarioOp = {
  name: 'stocktake-down',
  async run(tx, world, random) {
    const skuId = pickAny(world.skuIds, random);
    const room =
      (await onHand(tx, skuId, world.warehouseId)) -
      (await readPinnedQty(tx, { warehouseId: world.warehouseId, skuId }));
    if (room <= 0) return NOT_RUN;
    const quantity = intBetween(random, 1, Math.min(3, room));
    const result = await attempt(tx, (sp) =>
      world.services.on(sp).logistics.command.adjustDown(
        {
          skuId,
          warehouseId: world.warehouseId,
          quantity,
          reason: 'scenario-stocktake',
          idempotencyKey: key('stocktake'),
          bypassReservationGuard: true,
        },
        sp,
      ),
    );
    return outcomeOf(result, []);
  },
};

/** 순위 바꾸기 — 실제 순위 명령은 Task 18 에서 생긴다. 그때까지는 항목의 순위를 직접 쓰고 그 (창고, SKU)를 맞춘다 */
const tier: ScenarioOp = {
  name: 'tier',
  async run(tx, world, random) {
    const lines = (await loadBoxes(tx, world)).flatMap((box) => box.lines);
    const line = pickOne(lines, random);
    if (!line) return NOT_RUN;
    const next = pickAny(
      TIERS.filter((candidate) => candidate !== line.tier),
      random,
    );
    const result = await attempt(tx, async (sp) => {
      await sp
        .update(wmsTables.fulfillmentOrderItems)
        .set({ allocationTier: next })
        .where(eq(wmsTables.fulfillmentOrderItems.id, line.itemId));
      await world.services
        .on(sp)
        .settler.settle(
          [{ warehouseId: world.warehouseId, skuId: line.skuId }],
          { kind: 'tier-change', changeId: randomUUID() },
          sp,
        );
    });
    // 순위만 바꿨다 — 작업 중 상자의 예약은 움직이면 안 되므로 다룬 상자로 치지 않는다
    return mustApply('tier', result, []);
  },
};

/** 분할 — Task 12 가 `newBoxFillsFirst`(무작위)를 싣는다. 지금 API 는 예약 몫을 받으므로 기본값(최소)으로 둔다 */
const split: ScenarioOp = {
  name: 'split',
  async run(tx, world, random) {
    const box = pickOne(
      (await loadBoxes(tx, world)).filter((candidate) => isDemandBox(candidate) && totalQty(candidate) >= 2),
      random,
    );
    if (!box) return NOT_RUN;
    const line = pickOne(
      box.lines.filter((candidate) => candidate.qty >= 1),
      random,
    );
    if (!line) return NOT_RUN;
    const qty = intBetween(random, 1, Math.min(line.qty, totalQty(box) - 1));
    const result = await attempt(tx, (sp) =>
      world.services.on(sp).outbound.planning.split(
        box.id,
        {
          expectedManifestVersion: box.manifestVersion,
          reason: '시나리오 분할',
          moves: [{ shipmentLineId: line.id, expectedLineVersion: line.lineVersion, qty }],
        },
        key('split'),
        world.actor,
        sp,
      ),
    );
    return outcomeOf(result, result.ok ? [box.id, result.value.target.shipmentId] : [box.id]);
  },
};

/** 계획 — 전량 예약된 draft 상자를 planned 로. 작업에 들어가 고정분이 된다 */
const plan: ScenarioOp = {
  name: 'plan',
  async run(tx, world, random) {
    const box = pickOne(
      (await loadBoxes(tx, world)).filter((candidate) => isDemandBox(candidate) && isFullyReserved(candidate)),
      random,
    );
    if (!box) return NOT_RUN;
    const result = await attempt(tx, (sp) =>
      world.services.on(sp).outbound.planning.plan(
        box.id,
        {
          shippingProfileId: world.profileId,
          expectedManifestVersion: box.manifestVersion,
          expectedReservationVersion: box.reservationVersion,
        },
        key('plan'),
        world.actor,
        sp,
      ),
    );
    return outcomeOf(result, [box.id]);
  },
};

/**
 * planned → draft. 송장이 없고 배치에도 없는 planned 상자를 draft 로 돌리는 길(`WaybillManager.returnIdleToDraft`)을 쓴다 —
 * 시나리오의 planned 상자는 송장이 없다(출고 동작은 송장 등록부터 출고까지 한 savepoint 에서 끝낸다).
 * 돌리지 못했으면(false) 거절로 친다.
 */
const backToDraft: ScenarioOp = {
  name: 'back-to-draft',
  async run(tx, world, random) {
    const box = pickOne(
      (await loadBoxes(tx, world)).filter((candidate) => candidate.status === 'planned' && idle(candidate)),
      random,
    );
    if (!box) return NOT_RUN;
    const result = await attempt(tx, (sp) =>
      world.services.on(sp).waybillManager.returnIdleToDraft(box.id, new Date(), sp),
    );
    if (result.ok && !result.value) {
      return { ran: true, touchedShipmentIds: [box.id], rejection: 'returnIdleToDraft 가 상자를 돌리지 않았다' };
    }
    return outcomeOf(result, [box.id]);
  },
};

/**
 * 출고 — 송장 등록 → 배치 만들기·담기 → 작업 시작 → 단순출고 스캔(줄마다 전량). 마지막 스캔이 출고 지시까지 간다.
 * 한 savepoint 에서 끝낸다. 스캔이 끝났는데 출고되지 않았으면 하네스가 틀린 것이라 던진다.
 */
const dispatch: ScenarioOp = {
  name: 'dispatch',
  async run(tx, world, random) {
    const box = pickOne(
      (await loadBoxes(tx, world)).filter((candidate) => candidate.status === 'planned' && idle(candidate)),
      random,
    );
    if (!box) return NOT_RUN;
    const result = await attempt(tx, async (sp) => {
      const { outbound } = world.services.on(sp);
      await outbound.waybills.registerManual(
        box.id,
        { carrier: 'HANJIN', trackingNo: `scenario-${randomUUID()}`, expectedManifestVersion: box.manifestVersion },
        key('waybill'),
        world.actor,
        sp,
      );
      const { batchId } = await outbound.batches.createBatch(
        { warehouseId: world.warehouseId, pickingMethod: 'individual', name: `scenario-${randomUUID()}` },
        key('batch'),
        world.actor,
        sp,
      );
      await outbound.batches.addShipment(batchId, box.id, key('batch-add'), world.actor, sp);
      await outbound.picking.start({ batchId, actorId: world.actor.id, idempotencyKey: key('start') }, sp);
      for (const line of box.lines.filter((candidate) => candidate.qty > 0)) {
        await outbound.simple.scan(
          box.id,
          { barcode: world.barcodes[line.skuId], quantity: line.qty, actor: world.actor, idempotencyKey: key('scan') },
          sp,
        );
      }
      const [shipped] = await sp
        .select({ status: wmsTables.shipments.status })
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, box.id));
      if (shipped?.status !== 'shipped') {
        throw new Error(`출고 동작이 끝났는데 상자 ${box.id} 가 ${shipped?.status ?? '없음'} 이다`);
      }
    });
    return outcomeOf(result, [box.id]);
  },
};

/** 미처리분 취소 — draft 나 planned 상자(배치 밖)의 줄 하나를 일부 또는 전부 */
const cancelLine: ScenarioOp = {
  name: 'cancel-line',
  async run(tx, world, random) {
    const box = pickOne(
      (await loadBoxes(tx, world)).filter(
        (candidate) => (candidate.status === 'draft' || candidate.status === 'planned') && idle(candidate),
      ),
      random,
    );
    const line =
      box &&
      pickOne(
        box.lines.filter((candidate) => candidate.qty >= 1),
        random,
      );
    if (!box || !line) return NOT_RUN;
    const qty = random() < 0.5 ? line.qty : intBetween(random, 1, line.qty);
    const result = await attempt(tx, (sp) =>
      world.services.on(sp).outbound.planning.cancelOutstanding(
        box.id,
        {
          expectedManifestVersion: box.manifestVersion,
          reason: '시나리오 취소',
          lines: [{ shipmentLineId: line.id, expectedLineVersion: line.lineVersion, qty }],
        },
        key('cancel'),
        world.actor,
        null,
        sp,
      ),
    );
    return outcomeOf(result, [box.id]);
  },
};

/** 라인 구성 바꾸기 — 판매 1개당 수량 늘리기·줄이기, 또는 SKU 교체. 박스 맞추기는 구성 편집 서비스가 한다 */
const amend: ScenarioOp = {
  name: 'amend',
  async run(tx, world, random) {
    const boxes = await loadBoxes(tx, world);
    const line = pickOne(
      boxes
        .filter(isDemandBox)
        .flatMap((box) => box.lines)
        .filter((candidate) => candidate.salesOrderId !== null && candidate.salesOrderLineId !== null),
      random,
    );
    if (!line?.salesOrderId || !line.salesOrderLineId) return NOT_RUN;
    const salesOrderId = line.salesOrderId;
    const salesOrderLineId = line.salesOrderLineId;
    const before = await tx
      .select({
        skuId: wmsTables.salesOrderLineCompositions.skuId,
        qtyPerUnit: wmsTables.salesOrderLineCompositions.qtyPerUnit,
      })
      .from(wmsTables.salesOrderLineCompositions)
      .where(eq(wmsTables.salesOrderLineCompositions.salesOrderLineId, salesOrderLineId));
    if (before.length === 0) return NOT_RUN;
    const items = amendedComposition(before, world.skuIds, random);
    // 그 판매 줄이 든 상자는 전부 다룬 상자다 — 구성 편집이 그 상자들의 줄을 고친다
    const holding = boxes
      .filter((box) => box.lines.some((candidate) => candidate.salesOrderLineId === salesOrderLineId))
      .map((box) => box.id);
    const result = await attempt(tx, (sp) =>
      world.services.on(sp).compositionEdit.assignToLine(salesOrderId, salesOrderLineId, { items }, world.actor, sp),
    );
    return outcomeOf(result, result.ok ? [...new Set([...holding, ...result.value.changedShipmentIds])] : holding);
  },
};

function amendedComposition(
  before: ReadonlyArray<{ skuId: string; qtyPerUnit: number }>,
  skuIds: readonly string[],
  random: () => number,
): Array<{ skuId: string; qtyPerUnit: number }> {
  const [first, ...rest] = before;
  const others = skuIds.filter((skuId) => !before.some((item) => item.skuId === skuId));
  const roll = random();
  if (roll < 1 / 3 && others.length > 0) {
    return [{ skuId: pickAny(others, random), qtyPerUnit: first.qtyPerUnit }, ...rest];
  }
  if (roll < 2 / 3 && first.qtyPerUnit > 1) {
    return [{ skuId: first.skuId, qtyPerUnit: first.qtyPerUnit - 1 }, ...rest];
  }
  return [{ skuId: first.skuId, qtyPerUnit: Math.min(first.qtyPerUnit + 1, 3) }, ...rest];
}

export const SCENARIO_OPS: ScenarioOp[] = [
  order,
  receive,
  deduct,
  stocktakeDown,
  tier,
  split,
  plan,
  backToDraft,
  dispatch,
  cancelLine,
  amend,
];
