import { ConflictError } from '@app/shared';
import { ConflictException } from '@nestjs/common';
import { inArray } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { acquireStockAvailabilityLocks } from '../../inventory/shared/locks/stock-availability-lock';
import { lockShipmentConnectedComponentGraph } from '../services/shipment-reservation.service';
import { diffAllocation } from './allocation-diff';
import { readAllocationInputs, readCurrentAllocation, StockKey } from './allocation-inputs.reader';

/**
 * 재고 배정 맞추기의 잠금 절차 (설계 §10).
 *
 * 잠금 순서는 예약 명령과 같다 — 상자 묶음(출고주문 항목 → 상자 → 줄 → 확정 예약 행) → (SKU, 창고) advisory 잠금.
 * 맞추기는 한 키를 기다리는 여러 상자를 쓰는데 어느 상자가 바뀔지는 계산해 봐야 안다. 그래서 잠금 없이 어림하고,
 * savepoint 안에서 그 상자들 → 키 순으로 잠근 뒤 다시 계산한다. 잠근 상자 밖이 바뀌어야 하면 savepoint 를 되돌려
 * (그 안에서 잡은 행 잠금·advisory 잠금이 풀린다 — `allocation-lock-facts.integration.spec.ts`) 넓혀 다시 잠근다.
 *
 * 멈춰 서지 않는다: 이 절차가 기다리는 것은 Postgres 잠금뿐이라 서로 다른 명령이 각자 제 상자를 쥔 채 상대를 기다리면
 * Postgres 가 한쪽을 끊는다(40P01). 끊긴 쪽은 409 `STOCK_ALLOCATION_BUSY` 로 답한다(`busyReason` 으로 까닭을 가른다).
 *  - `withAllocationLocks`: 40P01 로 중단되는 것은 savepoint 뿐이다 — 바깥 트랜잭션은 `rollback to` 뒤 멀쩡하다.
 *    savepoint 를 되돌리면 그 안에서 잡은 잠금이 풀려 상대가 지나갈 수 있으니 같은 씨앗으로 `DEADLOCK_RETRIES` 번 다시 한다.
 *    다시 해도 같은 교착이 날 수 있다 — savepoint 밖에서 쥔 잠금(원장 경로의 (SKU, 창고) 잠금, 입고 커널이 미리 잠근 상자)은
 *    다시 하는 동안에도 그대로라 고리가 그것을 지나면 깨지지 않는다. 그때는 BUSY(`deadlock`) 다.
 *  - `lockBoxesForStockChange`: savepoint 가 없어 40P01 이 바깥 트랜잭션을 끝낸다 — 다시 시도하지 않고 BUSY(`deadlock`) 로 답한다.
 */

/** 잠금 아래에서 다시 계산하는 횟수의 상한 — 넓히기·묶음이 바뀐 재시도를 모두 센다. */
export const SETTLE_LOCK_ATTEMPTS = 3;

/** savepoint 안 교착(40P01)에 같은 씨앗으로 다시 하는 횟수 — 넓히기 상한(SETTLE_LOCK_ATTEMPTS)과 따로 센다. */
export const DEADLOCK_RETRIES = 1;

/** 잠근 집합 밖의 상자가 바뀌어야 한다 — savepoint 를 되돌리고 넓혀 다시 한다 */
export class WidenLocks extends Error {
  constructor(readonly fulfillmentOrderItemIds: string[]) {
    super(`stock allocation needs ${fulfillmentOrderItemIds.length} more fulfillment order items locked`);
    this.name = 'WidenLocks';
  }
}

/** 잠금을 다투다 진 명령 — 잠시 뒤 다시 하면 된다. */
export class StockAllocationBusyError extends ConflictError {
  /** 내부 표지 — 응답에는 싣지 않는다. 교착(40P01)으로 졌는지, 다시 잠그는 횟수를 다 썼는지. */
  constructor(readonly busyReason: 'deadlock' | 'lock-attempts') {
    super('잠시 뒤 다시 시도해 주세요');
  }

  getErrorCode(): string {
    return 'STOCK_ALLOCATION_BUSY';
  }
}

/** 상자 묶음이 잠그는 사이 바뀌었다(`lockShipmentConnectedComponentGraph` 의 ConflictException) — 같은 씨앗으로 다시 잠근다. */
class ComponentMoved extends Error {}

const DEADLOCK_DETECTED = '40P01';

/** 드라이버 오류 코드 — drizzle 이 드라이버 오류를 `cause` 로 감쌀 수 있다. */
function pgCodeOf(error: unknown): unknown {
  if (typeof error !== 'object' || error === null) return undefined;
  const cause = 'cause' in error ? error.cause : undefined;
  if (typeof cause === 'object' && cause !== null && 'code' in cause) return cause.code;
  return 'code' in error ? error.code : undefined;
}

function sortedUnique(ids: readonly string[]): string[] {
  return [...new Set(ids)].sort();
}

/** 씨앗 항목의 상자 묶음을 잠그고 잠긴 항목 전체를 돌려준다. 씨앗이 비면 잠그지 않는다. */
async function lockComponent(tx: DbTx, seeds: readonly string[]): Promise<string[]> {
  if (seeds.length === 0) return [];
  try {
    return await lockShipmentConnectedComponentGraph(tx, seeds);
  } catch (error) {
    if (error instanceof ConflictException) throw new ComponentMoved(error.message);
    throw error;
  }
}

/**
 * 절차(스펙 §10):
 *  1) estimate() — 잠금 없이 «바뀔 줄의 출고주문 항목 id» 를 어림한다
 *  2) savepoint 를 열고 그 항목들의 상자 묶음을 잠근 뒤 keys 의 (SKU, 창고) 잠금을 잡는다
 *  3) body(locked) — 잠금 아래에서 다시 계산한다. 잠근 집합 밖이 필요하면 WidenLocks 를 던진다
 *  4) WidenLocks 면 savepoint 가 되돌려지고(잠금이 풀린다) 넓힌 집합으로 2) 부터. SETTLE_LOCK_ATTEMPTS 를 넘기면
 *     ConflictError('잠시 뒤 다시 시도해 주세요', code STOCK_ALLOCATION_BUSY)
 * 드라이버가 40P01(교착)을 내면 같은 씨앗으로 DEADLOCK_RETRIES 번 다시 하고, 또 나면 같은 ConflictError 로 바꿔 던진다 — 500 이 아니라 409 다.
 *
 * `lockedItemIds` 는 실제로 잠긴 출고주문 항목 전체다 — 씨앗과 이어진 묶음(같은 출고주문의 형제 항목, 같은 상자의 다른 줄의 항목)까지.
 * 그 항목의 상자·줄·확정 예약 행도 잠겨 있다. 상자 묶음이 잠그는 사이 바뀌면(묶음 잠금의 «retry the command») 같은 씨앗으로
 * 다시 잠근다 — 횟수에 든다.
 *
 * body 는 두 번째 인자로 savepoint 트랜잭션을 받는다. 같은 연결이라 바깥 `tx` 로 써도 savepoint 안에 들지만, 오류가
 * 그 savepoint 에 묶이려면(되돌린 뒤 바깥 트랜잭션이 멀쩡하려면) savepoint 로 쓴다.
 */
export async function withAllocationLocks<T>(
  tx: DbTx,
  keys: readonly StockKey[],
  estimate: () => Promise<string[]>,
  body: (lockedItemIds: ReadonlySet<string>, savepoint: DbTx) => Promise<T>,
): Promise<T> {
  const pairs = keys.map((key) => ({ skuId: key.skuId, warehouseId: key.warehouseId }));
  let seeds = sortedUnique(await estimate());
  let attempt = 1;
  let deadlockRetries = 0;
  while (attempt <= SETTLE_LOCK_ATTEMPTS) {
    try {
      return await tx.transaction(async (savepoint) => {
        const locked = await lockComponent(savepoint, seeds);
        await acquireStockAvailabilityLocks(savepoint, pairs);
        return body(new Set(locked), savepoint);
      });
    } catch (error) {
      if (error instanceof WidenLocks) {
        seeds = sortedUnique([...seeds, ...error.fulfillmentOrderItemIds]);
        attempt += 1;
        continue;
      }
      if (error instanceof ComponentMoved) {
        attempt += 1;
        continue;
      }
      if (pgCodeOf(error) === DEADLOCK_DETECTED) {
        // savepoint 가 되돌려져 그 안에서 잡은 잠금은 풀렸다 — 상대가 지나갈 수 있으니 같은 씨앗으로 다시 한다(넓히기 횟수에 안 든다)
        if (deadlockRetries < DEADLOCK_RETRIES) {
          deadlockRetries += 1;
          continue;
        }
        throw new StockAllocationBusyError('deadlock');
      }
      throw error;
    }
  }
  throw new StockAllocationBusyError('lock-attempts');
}

/**
 * 원장 명령이 (SKU, 창고) 잠금을 잡기 **전에** 부른다 — 그 변화로 배정이 바뀔 상자를 미리 잠가 순서를 지킨다.
 *
 * `freeQty + delta` 로 `allocate` 를 돌려 지금 배정과 다른 줄의 항목을, 그리고 맞추기가 풀 떠돌이 예약이 붙은 줄의 항목을
 * 잠근다(savepoint 없이 — 잠금은 그 트랜잭션 끝까지 간다). 어림이 비면 아무것도 잠그지 않는다.
 * 어림이 빗나가 맞추기가 더 잠가야 하면 맞추기가 (SKU, 창고) 잠금을 쥔 채 잠근다 — 그때 교착은 40P01 → 409 로 끝난다.
 * 수량은 맞지만 확정 행이 여럿인 옛 줄(맞추기가 하나로 합친다)은 어림하지 않는다 — 처음 맞출 때 한 번 생기는 일이다.
 *
 * 부르는 쪽 주의: `STOCK_ALLOCATION_BUSY` 를 받으면 그 트랜잭션은 버린다 — 잡고 계속하면 커밋 때 드라이버가 같은 오류를 다시 던진다.
 */
export async function lockBoxesForStockChange(
  tx: DbTx,
  changes: readonly { warehouseId: string; skuId: string; delta: number }[],
): Promise<void> {
  if (changes.length === 0) return;
  const deltaByKey = new Map<string, number>();
  const keyOf = (key: StockKey) => `${key.warehouseId}:${key.skuId}`;
  for (const change of changes) deltaByKey.set(keyOf(change), (deltaByKey.get(keyOf(change)) ?? 0) + change.delta);
  const keys = changes.map(({ warehouseId, skuId }) => ({ warehouseId, skuId }));

  const inputs = await readAllocationInputs(tx, keys);
  const current = await readCurrentAllocation(tx, keys);
  const itemIds: string[] = [];
  const strayLineIds: string[] = [];
  for (const input of inputs) {
    const itemByLine = new Map(input.lines.map((line) => [line.lineId, line.fulfillmentOrderItemId]));
    const shifted = { ...input, freeQty: input.freeQty + (deltaByKey.get(keyOf(input)) ?? 0) };
    for (const drift of diffAllocation(shifted, current)) {
      const itemId = itemByLine.get(drift.lineId);
      if (itemId) itemIds.push(itemId);
    }
    strayLineIds.push(...input.strays.map((stray) => stray.lineId));
  }
  if (strayLineIds.length > 0) {
    const strayLines = await tx
      .select({ itemId: wmsTables.shipmentLines.fulfillmentOrderItemId })
      .from(wmsTables.shipmentLines)
      .where(inArray(wmsTables.shipmentLines.id, strayLineIds));
    itemIds.push(...strayLines.map((line) => line.itemId));
  }

  const seeds = sortedUnique(itemIds);
  for (let attempt = 1; attempt <= SETTLE_LOCK_ATTEMPTS; attempt += 1) {
    try {
      await lockComponent(tx, seeds);
      return;
    } catch (error) {
      // 묶음이 바뀐 것은 SQL 오류가 아니라 트랜잭션이 멀쩡하다 — 이미 잡은 잠금은 그대로 두고 다시 잠근다
      if (error instanceof ComponentMoved) continue;
      if (pgCodeOf(error) === DEADLOCK_DETECTED) throw new StockAllocationBusyError('deadlock');
      throw error;
    }
  }
  throw new StockAllocationBusyError('lock-attempts');
}
