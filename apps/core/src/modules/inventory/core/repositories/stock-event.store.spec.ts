import { getTableName, type Table } from 'drizzle-orm';
import { wmsTables } from '../../schema/inventory.schema';
import { StockEventStore } from './stock-event.store';

const SKU = '10000000-0000-4000-8000-000000000001';
const WAREHOUSE = '10000000-0000-4000-8000-000000000002';
const LOCATION = '10000000-0000-4000-8000-000000000003';
const SUPPLIER = '10000000-0000-4000-8000-000000000004';
const ORIGINAL = '10000000-0000-4000-8000-000000000005';
const EVENT_ID = '10000000-0000-4000-8000-000000000006';
const JOURNAL = '10000000-0000-4000-8000-000000000007';
const SOURCE = '10000000-0000-4000-8000-000000000008';

function build(
  state: {
    supplyPrices?: { skuId: string; unitCost: number | null }[];
    replay?: boolean;
    dispatchSource?: Record<string, unknown>;
  } = {},
) {
  const inserts: { table: string; values: Record<string, unknown> }[] = [];
  const supplyPriceLookup = jest.fn(() => Promise.resolve(state.supplyPrices ?? []));
  const settleAfterLedger = jest.fn();
  const recalculateAndPublishForSku = jest.fn();
  const rowsOf = () => {
    const rows = Promise.resolve(state.dispatchSource ? [state.dispatchSource] : []);
    const limited = Object.assign(rows, { for: () => rows });

    return Object.assign(limited, { limit: () => limited, groupBy: supplyPriceLookup });
  };
  const joined = { innerJoin: () => joined, where: rowsOf };
  const trx = {
    execute: () => Promise.resolve([{ on_hand_qty: 10, pending_qty: 0, invalid_receipt: false }]),
    select: () => ({ from: () => joined }),
    update: () => ({ set: () => ({ where: () => ({ returning: () => Promise.resolve([{ id: 'updated' }]) }) }) }),
    insert: (table: Table) => ({
      values: (values: Record<string, unknown>) => {
        inserts.push({ table: getTableName(table), values });

        return {
          onConflictDoNothing: () => ({
            returning: () => Promise.resolve(state.replay ? [] : [{ id: EVENT_ID, ...values }]),
          }),
          onConflictDoUpdate: () => Promise.resolve(),
        };
      },
    }),
    query: { stockEvents: { findFirst: () => Promise.resolve({ id: EVENT_ID }) } },
  };
  const store = new StockEventStore(
    { run: (work: (tx: unknown) => unknown) => work(trx) } as never,
    { recalculateAndPublishForSku } as never,
    { lockBoxes: jest.fn(), settleAfterLedger } as never,
    { getAvailability: () => Promise.resolve({ onHandQty: 10, batchControlledQty: 3 }) } as never,
  );
  const create = (extra: Partial<Parameters<StockEventStore['createEvent']>[0]> = {}) =>
    store.createEvent(
      {
        skuId: SKU,
        toWarehouseId: WAREHOUSE,
        toLocationId: LOCATION,
        toState: 'ON_HAND',
        transitionType: 'RECEIVE',
        quantity: 3,
        occurredAt: new Date('2026-12-28T03:00:00.000Z'),
        idempotencyKey: 'k',
        ...extra,
      },
      trx as never,
    );

  return { create, inserts, supplyPriceLookup, settleAfterLedger, recalculateAndPublishForSku };
}

const EVENTS = getTableName(wmsTables.stockEvents);
const LEDGERS = getTableName(wmsTables.stockLedgers);
const DETAILS = 'stock_event_details';

describe('StockEventStore.createEvent 기록의 단가와 공급처', () => {
  it('정정이 아닌 이벤트는 단가와 공급처를 함께 저장한다', async () => {
    const { create, inserts, supplyPriceLookup, settleAfterLedger, recalculateAndPublishForSku } = build();

    await create({ unitCost: 5000, supplierId: SUPPLIER });

    expect(inserts.map(({ table }) => table)).toEqual([EVENTS, DETAILS, LEDGERS]);
    expect(inserts[0].values).toMatchObject({ correctsEventId: null });
    expect(inserts[1].values).toEqual({ eventId: EVENT_ID, unitCost: 5000, supplierId: SUPPLIER });
    expect(settleAfterLedger).toHaveBeenCalledTimes(1);
    expect(recalculateAndPublishForSku).toHaveBeenCalledTimes(1);
    expect(supplyPriceLookup).not.toHaveBeenCalled();
  });

  it('단가를 안 넘기면 공급가를 쓴다', async () => {
    const { create, inserts } = build({ supplyPrices: [{ skuId: SKU, unitCost: 4200 }] });

    await create();

    expect(inserts[1]).toEqual({ table: DETAILS, values: { eventId: EVENT_ID, unitCost: 4200, supplierId: null } });
  });

  it('공급가도 없으면 null 이다', async () => {
    const { create, inserts, supplyPriceLookup } = build();

    await create();

    expect(supplyPriceLookup).toHaveBeenCalledTimes(1);
    expect(inserts[1]).toEqual({ table: DETAILS, values: { eventId: EVENT_ID, unitCost: null, supplierId: null } });
  });

  it('단가를 null 로 넘기면 공급가로 채우지 않는다', async () => {
    const { create, inserts, supplyPriceLookup } = build({ supplyPrices: [{ skuId: SKU, unitCost: 4200 }] });

    await create({ unitCost: null });

    expect(supplyPriceLookup).not.toHaveBeenCalled();
    expect(inserts[1].values).toMatchObject({ unitCost: null });
  });

  it('정정 이벤트는 details 를 만들지 않고 corrects_event_id 를 쓴다', async () => {
    const { create, inserts, supplyPriceLookup } = build();

    await create({ correctsEventId: ORIGINAL, supplierId: SUPPLIER });

    expect(inserts.map(({ table }) => table)).toEqual([EVENTS, LEDGERS]);
    expect(inserts[0].values).toMatchObject({ correctsEventId: ORIGINAL });
    expect(supplyPriceLookup).not.toHaveBeenCalled();
  });

  it('멱등 재생이면 details 를 다시 만들지 않는다', async () => {
    const { create, inserts, supplyPriceLookup } = build({ replay: true });

    await expect(create()).resolves.toEqual({ id: EVENT_ID });

    expect(inserts.map(({ table }) => table)).toEqual([EVENTS]);
    expect(supplyPriceLookup).not.toHaveBeenCalled();
  });

  it('맞추기를 미루는 출고도 details 를 한 번 저장하고, 배정과 판매 가능 수량은 건드리지 않는다', async () => {
    const { create, inserts, settleAfterLedger, recalculateAndPublishForSku } = build({
      supplyPrices: [{ skuId: SKU, unitCost: 4200 }],
      dispatchSource: {
        id: SOURCE,
        dispatchAttemptId: 'attempt',
        qty: 3,
        sourceLocationId: LOCATION,
        shipmentLineId: 'line',
        stockEventId: null,
        attemptStatus: 'pending',
        attemptJournalId: JOURNAL,
        attemptShipmentId: 'shipment',
        lineShipmentId: 'shipment',
        lineSkuId: SKU,
        warehouseId: WAREHOUSE,
      },
    });

    await create({
      journalId: JOURNAL,
      fromWarehouseId: WAREHOUSE,
      fromLocationId: LOCATION,
      fromState: 'ON_HAND',
      toWarehouseId: null,
      toLocationId: null,
      toState: null,
      transitionType: 'SHIP',
      batchSessionDispatch: { sessionId: 'session', dispatchAttemptSourceId: SOURCE },
      deferSellableProjection: true,
    });

    expect(inserts.filter(({ table }) => table === DETAILS)).toEqual([
      { table: DETAILS, values: { eventId: EVENT_ID, unitCost: 4200, supplierId: null } },
    ]);
    expect(settleAfterLedger).not.toHaveBeenCalled();
    expect(recalculateAndPublishForSku).not.toHaveBeenCalled();
  });
});

describe('StockEventStore.findEventOwner', () => {
  const ownerOf = (rows: object[]) => {
    const query = { leftJoin: () => query, where: () => Promise.resolve(rows) };
    const trx = { select: () => ({ from: () => query }) };
    const store = new StockEventStore(
      { run: (work: (tx: unknown) => unknown) => work(trx) } as never,
      {} as never,
      {} as never,
    );

    return store.findEventOwner(EVENT_ID);
  };
  const row = { correctsEventId: null, reversalOfEventId: null, receiptLineId: null, logType: null };

  it.each([
    ['다른 기록을 고친 이벤트', [{ ...row, correctsEventId: ORIGINAL, logType: 'CANCEL' }], 'correction'],
    ['입고 줄의 이벤트', [{ ...row, receiptLineId: 'line' }], 'receipt'],
    ['입고 취소가 만든 이벤트', [{ ...row, logType: 'CANCEL' }], 'receipt'],
    ['회송이 만든 이벤트', [{ ...row, logType: 'RETURN' }], 'receipt'],
    ['적치 이벤트', [{ ...row, logType: 'PUTAWAY' }], 'putaway'],
    ['적치 취소가 만든 이벤트', [{ ...row, reversalOfEventId: ORIGINAL, logType: 'PUTAWAY' }], 'putaway'],
    ['재고 조정을 되돌린 이벤트', [{ ...row, reversalOfEventId: ORIGINAL }], 'reversal'],
    ['일반 재고 조정', [row], null],
    ['없는 이벤트', [], null],
  ])('%s', async (_name, rows, expected) => {
    await expect(ownerOf(rows)).resolves.toBe(expected);
  });
});
