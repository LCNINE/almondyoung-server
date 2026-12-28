import { getTableName, type Table } from 'drizzle-orm';
import { wmsTables } from '../../schema/inventory.schema';
import { StockEventStore } from './stock-event.store';

const SKU = '10000000-0000-4000-8000-000000000001';
const WAREHOUSE = '10000000-0000-4000-8000-000000000002';
const LOCATION = '10000000-0000-4000-8000-000000000003';
const SUPPLIER = '10000000-0000-4000-8000-000000000004';
const ORIGINAL = '10000000-0000-4000-8000-000000000005';
const EVENT_ID = '10000000-0000-4000-8000-000000000006';

function build(state: { supplyPrices?: { skuId: string; unitCost: number | null }[]; replay?: boolean } = {}) {
  const inserts: { table: string; values: Record<string, unknown> }[] = [];
  const supplyPriceLookup = jest.fn(() => Promise.resolve(state.supplyPrices ?? []));
  const joined = { innerJoin: () => joined, where: () => ({ groupBy: supplyPriceLookup }) };
  const trx = {
    execute: () => Promise.resolve([]),
    select: () => ({ from: () => joined }),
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
    { recalculateAndPublishForSku: jest.fn() } as never,
    { lockBoxes: jest.fn(), settleAfterLedger: jest.fn() } as never,
  );
  const create = (extra: Partial<Parameters<StockEventStore['createEvent']>[0]> = {}) =>
    store.createEvent({
      skuId: SKU,
      toWarehouseId: WAREHOUSE,
      toLocationId: LOCATION,
      toState: 'ON_HAND',
      transitionType: 'RECEIVE',
      quantity: 3,
      occurredAt: new Date('2026-12-28T03:00:00.000Z'),
      idempotencyKey: 'k',
      ...extra,
    });

  return { create, inserts, supplyPriceLookup };
}

const EVENTS = getTableName(wmsTables.stockEvents);
const LEDGERS = getTableName(wmsTables.stockLedgers);
const DETAILS = 'stock_event_details';

describe('StockEventStore.createEvent 기록의 단가와 공급처', () => {
  it('정정이 아닌 이벤트는 단가와 공급처를 함께 저장한다', async () => {
    const { create, inserts, supplyPriceLookup } = build();

    await create({ unitCost: 5000, supplierId: SUPPLIER });

    expect(inserts.map(({ table }) => table)).toEqual([EVENTS, DETAILS, LEDGERS]);
    expect(inserts[0].values).toMatchObject({ correctsEventId: null });
    expect(inserts[1].values).toEqual({ eventId: EVENT_ID, unitCost: 5000, supplierId: SUPPLIER });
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

    await create({ correctsEventId: ORIGINAL, unitCost: 5000, supplierId: SUPPLIER });

    expect(inserts.map(({ table }) => table)).toEqual([EVENTS, LEDGERS]);
    expect(inserts[0].values).toMatchObject({ correctsEventId: ORIGINAL });
    expect(supplyPriceLookup).not.toHaveBeenCalled();
  });

  it('멱등 재생이면 details 를 다시 만들지 않는다', async () => {
    const { create, inserts } = build({ replay: true });

    await expect(create({ unitCost: 5000 })).resolves.toEqual({ id: EVENT_ID });

    expect(inserts.map(({ table }) => table)).toEqual([EVENTS]);
  });
});
