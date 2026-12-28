import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { alias, type AnyPgColumn, type PgInsertValue } from 'drizzle-orm/pg-core';
import { ConflictError } from '@app/shared';
import { wmsTables, type DbTx } from '../../schema/inventory.schema';
import { UUID_PATTERN } from '../../stock-projection/dto/stock-summary-by-group.dto';
import { onHandChangesOf, type OnHandSides } from '../repositories/stock-event-on-hand-keys';

export type StockEventWork = '입고 취소' | '상자 입고 취소' | '적치 취소' | '선택 취소' | '출고 회수' | '수정';

export const EDITED_BY_OTHER_MESSAGE = '다른 사람이 먼저 고쳤어요. 새로 불러온 뒤 다시 해 주세요';

export interface StockEventSnapshot {
  eventId: string;
  warehouseId: string | null;
  /** 화면에 보이는 공급처 */
  supplierId: string | null;
  quantity: number;
  unitCost: number | null;
}

type TrackedEvent = StockEventSnapshot & OnHandSides & { storedSupplierId: string | null };

export const original = alias(wmsTables.stockEvents, 'e');
export const receiptLine = alias(wmsTables.inboundReceiptLines, 'irl');
const reversal = alias(wmsTables.stockEvents, 'reversal');
const earlierLine = alias(wmsTables.inboundReceiptLines, 'earlier_line');
const correction = alias(wmsTables.stockEvents, 'correction');

const sameSides = sql`(${correction.fromState} is null) = (${original.fromState} is null) and (${correction.toState} is null) = (${original.toState} is null)`;
const oppositeSides = sql`(${correction.fromState} is null) = (${original.toState} is null) and (${correction.toState} is null) = (${original.fromState} is null)`;

/** 기록과 회차 줄을 잇는 조건. 한 기록에 회차 줄이 둘인 옛 데이터는 먼저 생긴 줄만 쓴다 */
export const isReceiptLineOfEvent: SQL = sql`${receiptLine.eventId} = ${original.id} and not exists (
  select 1 from ${wmsTables.inboundReceiptLines} "earlier_line"
  where ${earlierLine.eventId} = ${original.id}
    and (${earlierLine.createdAt}, ${earlierLine.id}) < (${receiptLine.createdAt}, ${receiptLine.id})
)`;

/** 원래 기록 alias `e`, 회차 줄 alias `irl` 을 전제로 한 남은 수량 */
export const remainingQuantitySql: SQL<number> = sql<number>`(case
  when exists (select 1 from ${wmsTables.stockEvents} "reversal" where ${reversal.reversalOfEventId} = ${original.id}) then 0
  when ${receiptLine.id} is not null then ${receiptLine.quantity} - ${receiptLine.canceledQty}
  else ${original.quantity} + coalesce((
    select sum(case
      when ${sameSides} then ${correction.quantity}
      when ${oppositeSides} then -${correction.quantity}
      else 0 end)
    from ${wmsTables.stockEvents} "correction" where ${correction.correctsEventId} = ${original.id}
  ), 0)
end)::int`;

const { inboundReceiptLines, purchaseOrderReceiptLines, purchaseOrders, skuSuppliers } = wmsTables;

/** 화면에 보이는 공급처 id: 저장된 값, 없으면 발주 공급처, 없으면 상품의 하나뿐인 공급처. 원래 기록 alias `e` 를 전제로 한다 */
export const shownSupplierId = (stored: AnyPgColumn): SQL<string | null> => sql<string | null>`coalesce(${stored}, (
  select ${purchaseOrders.supplierId} from ${purchaseOrderReceiptLines}
  inner join ${purchaseOrders} on ${purchaseOrders.id} = ${purchaseOrderReceiptLines.poId}
  inner join ${inboundReceiptLines} on ${inboundReceiptLines.id} = ${purchaseOrderReceiptLines.receiptLineId}
  where ${inboundReceiptLines.eventId} = ${original.id}
  order by ${inboundReceiptLines.createdAt}, ${inboundReceiptLines.id} limit 1
), (
  select min(${skuSuppliers.supplierId}::text)::uuid from ${skuSuppliers}
  where ${skuSuppliers.skuId} = ${original.skuId} having count(*) = 1
))`;

async function readTrackedEvents(tx: DbTx, eventIds: readonly string[]): Promise<TrackedEvent[]> {
  if (eventIds.length === 0) return [];

  const receipts = wmsTables.inboundReceipts;
  const details = wmsTables.stockEventDetails;

  return tx
    .select({
      eventId: original.id,
      skuId: original.skuId,
      warehouseId: sql<
        string | null
      >`coalesce(${receipts.warehouseId}, ${original.toWarehouseId}, ${original.fromWarehouseId})`,
      storedSupplierId: details.supplierId,
      supplierId: shownSupplierId(details.supplierId),
      quantity: remainingQuantitySql,
      unitCost: details.unitCost,
      fromWarehouseId: original.fromWarehouseId,
      fromState: original.fromState,
      toWarehouseId: original.toWarehouseId,
      toState: original.toState,
    })
    .from(original)
    .leftJoin(details, eq(details.eventId, original.id))
    .leftJoin(receiptLine, isReceiptLineOfEvent)
    .leftJoin(receipts, eq(receipts.id, receiptLine.receiptId))
    .where(inArray(original.id, [...eventIds]));
}

export async function readStockEventSnapshots(tx: DbTx, eventIds: readonly string[]): Promise<StockEventSnapshot[]> {
  const events = await readTrackedEvents(tx, eventIds);

  return events.map(({ eventId, warehouseId, supplierId, quantity, unitCost }) => ({
    eventId,
    warehouseId,
    supplierId,
    quantity,
    unitCost,
  }));
}

/** 공급처를 고치지 않았으면, 그 사이 상품이나 발주의 공급처가 바뀌었어도 고치기 전에 보이던 값을 쓴다. */
const withKeptSupplier = (before: TrackedEvent, after: TrackedEvent): TrackedEvent =>
  before.storedSupplierId === after.storedSupplierId ? { ...after, supplierId: before.supplierId } : after;

const isChanged = (before: StockEventSnapshot, after: StockEventSnapshot): boolean =>
  before.quantity !== after.quantity ||
  before.warehouseId !== after.warehouseId ||
  before.supplierId !== after.supplierId ||
  before.unitCost !== after.unitCost;

/** 이 기록 1개가 창고 ON_HAND 합을 바꾼 양: 들어옴 1, 나감 -1, 창고 안 이동 0 */
function onHandSign(event: TrackedEvent): number {
  const warehouseId = event.toWarehouseId ?? event.fromWarehouseId;

  return onHandChangesOf({ ...event, quantity: 1 }).find((change) => change.warehouseId === warehouseId)?.delta ?? 0;
}

const stockKey = ({ skuId, warehouseId }: Pick<TrackedEvent, 'skuId' | 'warehouseId'>) => `${skuId}:${warehouseId}`;

interface EventChange {
  previous: TrackedEvent;
  next: TrackedEvent;
}

/** 이 작업이 상품·창고마다 바꾼 재고. 한 작업에서 고친 기록을 모두 더한다. */
function stockChangesOf(changes: readonly EventChange[]): Map<string, number> {
  const totals = new Map<string, number>();
  const add = (event: TrackedEvent, delta: number) =>
    totals.set(stockKey(event), (totals.get(stockKey(event)) ?? 0) + delta);

  for (const { previous, next } of changes) {
    add(previous, -onHandSign(previous) * previous.quantity);
    add(next, onHandSign(next) * next.quantity);
  }

  return totals;
}

async function readOnHand(tx: DbTx, events: readonly TrackedEvent[]): Promise<Map<string, number>> {
  const ledgers = wmsTables.stockLedgers;
  const warehouseIds = events.flatMap(({ warehouseId }) => (warehouseId ? [warehouseId] : []));
  const rows = await tx
    .select({
      skuId: ledgers.skuId,
      warehouseId: ledgers.warehouseId,
      qty: sql<number>`sum(${ledgers.qty})::int`,
    })
    .from(ledgers)
    .where(
      and(
        inArray(
          ledgers.skuId,
          events.map(({ skuId }) => skuId),
        ),
        inArray(ledgers.warehouseId, warehouseIds),
        eq(ledgers.stockState, 'ON_HAND'),
      ),
    )
    .groupBy(ledgers.skuId, ledgers.warehouseId);

  return new Map(rows.map((row) => [stockKey(row), row.qty]));
}

export async function findLastStockEventEdit(
  eventId: string,
  tx: DbTx,
): Promise<{ id: string; createdAt: Date } | null> {
  const edits = wmsTables.stockEventEdits;
  const [last] = await tx
    .select({ id: edits.id, createdAt: edits.createdAt })
    .from(edits)
    .where(eq(edits.eventId, eventId))
    .orderBy(desc(edits.createdAt), desc(edits.id))
    .limit(1);

  return last ?? null;
}

async function assertLastEdit(eventIds: readonly string[], lastEditId: string | null, tx: DbTx): Promise<void> {
  for (const eventId of eventIds) {
    const last = await findLastStockEventEdit(eventId, tx);

    if ((last?.id ?? null) !== (lastEditId?.toLowerCase() ?? null)) {
      throw new ConflictError(EDITED_BY_OTHER_MESSAGE);
    }
  }
}

/**
 * 기록을 고치거나 취소하는 일을 감싸, 앞뒤 값이 달라졌으면 수정·삭제 내역을 한 줄씩 남긴다.
 * 같은 기록을 동시에 고치지 못하게 잠그므로, 다른 행이나 재고를 잠그기 전에 부른다.
 * 화면에서 본 마지막 수정(lastEditId)을 주면 그 뒤에 누가 고쳤을 때 거절한다.
 */
export async function withStockEventEdits<T>(
  tx: DbTx,
  input: { eventIds: readonly string[]; work: StockEventWork; actorId?: string; lastEditId?: string | null },
  fn: () => Promise<T>,
): Promise<T> {
  const eventIds = [...new Set(input.eventIds.map((id) => id.toLowerCase()))].sort();

  for (const id of eventIds) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`stock_event_edit:${id}`}, 0))`);
  }

  if (input.lastEditId !== undefined) {
    await assertLastEdit(eventIds, input.lastEditId, tx);
  }

  const before = await readTrackedEvents(tx, eventIds);
  const result = await fn();

  if (before.length === 0) return result;

  const after = new Map((await readTrackedEvents(tx, eventIds)).map((event) => [event.eventId, event]));
  const changes = before.flatMap((previous): EventChange[] => {
    const current = after.get(previous.eventId);

    if (!current) return [];

    const next = withKeptSupplier(previous, current);

    return isChanged(previous, next) ? [{ previous, next }] : [];
  });

  if (changes.length === 0) return result;

  const onHand = await readOnHand(
    tx,
    changes.map(({ previous }) => previous),
  );
  const stockChanges = stockChangesOf(changes);
  const actorId = input.actorId && UUID_PATTERN.test(input.actorId) ? input.actorId : null;

  await tx.insert(wmsTables.stockEventEdits).values(
    changes.map(({ previous, next }): PgInsertValue<typeof wmsTables.stockEventEdits> => {
      const stockQtyAfter = onHand.get(stockKey(previous)) ?? 0;

      return {
        eventId: previous.eventId,
        kind: next.quantity <= 0 ? 'delete' : 'edit',
        work: input.work,
        actorId,
        // 기본값은 트랜잭션을 시작한 때라, 잠금을 기다린 수정이 먼저 끝난 수정보다 앞선 것으로 보인다.
        createdAt: sql`clock_timestamp()`,
        warehouseIdBefore: previous.warehouseId,
        warehouseIdAfter: next.warehouseId,
        supplierIdBefore: previous.supplierId,
        supplierIdAfter: next.supplierId,
        quantityBefore: previous.quantity,
        quantityAfter: next.quantity,
        unitCostBefore: previous.unitCost,
        unitCostAfter: next.unitCost,
        stockQtyBefore: stockQtyAfter - (stockChanges.get(stockKey(previous)) ?? 0),
        stockQtyAfter,
      };
    }),
  );

  return result;
}
