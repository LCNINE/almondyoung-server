import { randomUUID } from 'crypto';
import { eq, sql } from 'drizzle-orm';
import * as postgres from 'postgres';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { insertCustomerReturn } from '../../sales-order/line-quantities/__support__/claim-facts.fixtures';
import { inRollbackTx, makeDb, seedHolder, seedSku, seedWarehouseWithZone } from '../services/__support__';
import { seedHandedOverOrder } from '../services/__support__/sellmate-handed-over-fixtures';
import type { AllocationTier, DemandLine } from './allocate';
import { allocationOrderSql } from './allocation-order.sql';
import { readAllocationInputs } from './allocation-inputs.reader';
import { comesBefore } from './__support__/allocation-order-key';
import { intBetween, randomOf } from './__support__/seeded-random';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

/**
 * 목록 정렬(`allocationOrderSql`)이 재고를 받는 순서(설계 §2)와 같은가 — 씨앗마다 줄 30개를 실제 테이블에 넣고,
 * SQL 로 정렬한 줄 id 순서를 배정 함수가 읽는 입력(`readAllocationInputs`)을 독립된 순서 정의(`comesBefore`)로
 * 정렬한 것과 견준다. 입력 읽기를 거치므로 «넘긴 주문의 줄»·발견 시각도 배정 함수가 보는 값 그대로다.
 *
 * 값의 범위를 일부러 좁게 잡는다(성질 검사와 같은 까닭) — 같은 순위·같은 시각·같은 항목이 자주 겹쳐야 동률 규칙이 시험된다.
 */
const SEEDS = 50;
const LINES_PER_SEED = 30;
const TIERS: AllocationTier[] = ['priority', 'normal', 'low', 'hold'];
const DAYS = ['2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z', '2026-01-03T00:00:00Z'];
const RECIPIENT = {
  recipientName: 'Allocation Order',
  phone: '010-0000-0000',
  postalCode: '06236',
  roadAddress: 'Teheran-ro 1',
  detailAddress: '1F',
};

/** 씨앗 하나가 만들 출고주문들 — 난수만으로 정한다(DB 를 모른다). 넣기와 표본 세기가 같은 계획을 쓴다. */
interface PlannedLine {
  fillOrder: number;
}
interface PlannedItem {
  tier: AllocationTier;
  /** 넘긴 주문의 교환 줄 — 앱이 보내므로 넘긴 줄로 보지 않는다(`loadSellmateLineIds` 와 같은 판정) */
  exchange: boolean;
  /** 한 항목이 상자 여럿에 줄을 가진다(분할) — 상자마다 한 줄 */
  lines: PlannedLine[];
}
interface PlannedOrder {
  /** null 이면 판매주문 없는 출고주문 — 발견 시각은 출고주문 생성 시각 */
  salesOrderCreatedAt: Date | null;
  handedOver: boolean;
  /** 판매주문이 있으면 그 created_at 이 이겨야 한다 — 그래서 이것도 섞는다 */
  fulfillmentOrderCreatedAt: Date;
  items: PlannedItem[];
}

function planOf(seed: number): PlannedOrder[] {
  const random = randomOf(seed);
  const int = (min: number, max: number) => intBetween(random, min, max);
  const day = () => new Date(DAYS[int(0, DAYS.length - 1)]);
  const orders: PlannedOrder[] = [];
  let lineCount = 0;
  while (lineCount < LINES_PER_SEED) {
    const withSalesOrder = random() >= 0.2;
    const handedOver = withSalesOrder && random() < 0.25;
    const order: PlannedOrder = {
      salesOrderCreatedAt: withSalesOrder ? day() : null,
      handedOver,
      fulfillmentOrderCreatedAt: day(),
      items: [],
    };
    const itemCount = int(1, 3);
    for (let index = 0; index < itemCount && lineCount < LINES_PER_SEED; index += 1) {
      const exchange = handedOver && random() < 0.4;
      const tier = TIERS[int(0, TIERS.length - 1)];
      const lineTotal = Math.min(int(1, 3), LINES_PER_SEED - lineCount);
      const lines = Array.from({ length: lineTotal }, () => ({ fillOrder: int(0, 2) }));
      lineCount += lines.length;
      order.items.push({ tier, exchange, lines });
    }
    orders.push(order);
  }
  return orders;
}

const plans = Array.from({ length: SEEDS }, (_, index) => ({ seed: index + 1, orders: planOf(index + 1) }));

describe('목록 정렬 검사의 표본 (DB 없이)', () => {
  const items = plans.flatMap((plan) => plan.orders.flatMap((order) => order.items.map((item) => ({ order, item }))));
  const lineCount = (entries: typeof items) => entries.reduce((total, { item }) => total + item.lines.length, 0);

  it(`씨앗마다 줄이 정확히 ${LINES_PER_SEED}개다`, () => {
    for (const plan of plans) {
      expect(plan.orders.flatMap((order) => order.items).reduce((total, item) => total + item.lines.length, 0)).toBe(
        LINES_PER_SEED,
      );
    }
  });

  it('분할된 항목·보류 줄·넘긴 주문의 줄(교환 줄 포함)·판매주문 없는 출고주문이 실제로 섞여 있다', () => {
    expect(items.filter(({ item }) => item.lines.length > 1).length).toBeGreaterThan(SEEDS);
    expect(lineCount(items.filter(({ item }) => item.tier === 'hold'))).toBeGreaterThan(SEEDS);
    expect(lineCount(items.filter(({ order, item }) => order.handedOver && !item.exchange))).toBeGreaterThan(SEEDS);
    expect(
      lineCount(items.filter(({ order, item }) => order.handedOver && item.tier === 'hold' && !item.exchange)),
    ).toBeGreaterThan(0);
    expect(lineCount(items.filter(({ item }) => item.exchange))).toBeGreaterThan(SEEDS / 2);
    expect(
      plans.flatMap((plan) => plan.orders).filter((order) => order.salesOrderCreatedAt === null).length,
    ).toBeGreaterThan(SEEDS);
  });
});

describeIfDb('목록 정렬 = 재고를 받는 순서 (allocationOrderSql, DB integration)', () => {
  jest.setTimeout(300_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
  });

  afterAll(async () => {
    await client.end();
  });

  /** 계획대로 창고 하나·SKU 하나에 출고주문을 얹어 draft 상자 줄을 넣는다 */
  async function seedPlan(tx: DbTx, orders: readonly PlannedOrder[]) {
    const { warehouseId } = await seedWarehouseWithZone(tx);
    const { holderId } = await seedHolder(tx);
    const { skuId } = await seedSku(tx, holderId);

    for (const order of orders) {
      let salesOrderId: string | null = null;
      if (order.salesOrderCreatedAt) {
        const [salesOrder] = await tx
          .insert(wmsTables.salesOrders)
          .values({
            channelOrderId: `alloc-order-${randomUUID()}`,
            salesChannel: 'medusa',
            shippingAddress: {},
            orderDate: new Date(),
            createdAt: order.salesOrderCreatedAt,
          })
          .returning({ id: wmsTables.salesOrders.id });
        salesOrderId = salesOrder.id;
        if (order.handedOver) await seedHandedOverOrder(tx, salesOrderId);
      }
      const [fulfillmentOrder] = await tx
        .insert(wmsTables.fulfillmentOrders)
        .values({
          salesOrderId,
          warehouseId,
          status: 'processing',
          totalQty: 1,
          createdAt: order.fulfillmentOrderCreatedAt,
        })
        .returning({ id: wmsTables.fulfillmentOrders.id });

      const shipmentIds: string[] = [];
      for (let index = 0; index < Math.max(...order.items.map((item) => item.lines.length)); index += 1) {
        const [shipment] = await tx
          .insert(wmsTables.shipments)
          .values({ warehouseId, status: 'draft', recipientSnapshot: RECIPIENT })
          .returning({ id: wmsTables.shipments.id });
        shipmentIds.push(shipment.id);
      }

      for (const planned of order.items) {
        let salesOrderLineId: string | null = null;
        if (salesOrderId) {
          const [salesOrderLine] = await tx
            .insert(wmsTables.salesOrderLines)
            .values({ salesOrderId, variantId: randomUUID(), productName: 'Allocation order', quantity: 3 })
            .returning({ id: wmsTables.salesOrderLines.id });
          salesOrderLineId = salesOrderLine.id;
          if (planned.exchange) await markLineAsExchange(tx, salesOrderId, salesOrderLineId);
        }
        const [item] = await tx
          .insert(wmsTables.fulfillmentOrderItems)
          .values({
            fulfillmentOrderId: fulfillmentOrder.id,
            salesOrderId,
            salesOrderLineId,
            skuId,
            qty: 3,
            status: 'processing',
            allocationTier: planned.tier,
          })
          .returning({ id: wmsTables.fulfillmentOrderItems.id });
        for (const [index, line] of planned.lines.entries()) {
          await tx.insert(wmsTables.shipmentLines).values({
            shipmentId: shipmentIds[index],
            fulfillmentOrderItemId: item.id,
            skuId,
            qty: 1,
            fillOrder: line.fillOrder,
          });
        }
      }
    }
    return { warehouseId, skuId };
  }

  async function markLineAsExchange(tx: DbTx, salesOrderId: string, salesOrderLineId: string): Promise<void> {
    const { customerReturnId } = await insertCustomerReturn(tx, {
      salesOrderId,
      status: 'expected',
      lines: [{ salesOrderLineId, quantity: 1 }],
    });
    const [returnLine] = await tx
      .select({ id: wmsTables.customerReturnLines.id })
      .from(wmsTables.customerReturnLines)
      .where(eq(wmsTables.customerReturnLines.customerReturnId, customerReturnId));
    await tx
      .update(wmsTables.salesOrderLines)
      .set({ exchangeReturnLineId: returnLine.id })
      .where(eq(wmsTables.salesOrderLines.id, salesOrderLineId));
  }

  async function sqlOrder(tx: DbTx, lineIds: readonly string[]): Promise<string[]> {
    const rows = await tx.execute(sql`
      SELECT line.id
        FROM shipment_lines line
        JOIN fulfillment_order_items item ON item.id = line.fulfillment_order_item_id
        JOIN fulfillment_orders fo ON fo.id = item.fulfillment_order_id
       WHERE line.id IN (${sql.join(
         lineIds.map((id) => sql`${id}::uuid`),
         sql`, `,
       )})
       ORDER BY ${allocationOrderSql({ line: sql`line`, item: sql`item`, fo: sql`fo` })}
    `);
    // execute() 원시 결과 타이핑 — allocation-inputs.reader.ts 와 같은 문서화된 캐스트
    return (rows as unknown as Array<{ id: string }>).map((row) => row.id);
  }

  /** 독립된 순서 정의로 정렬 — `comesBefore` 는 줄 id 까지 보므로 전순서다 */
  const byDefinition = (lines: readonly DemandLine[]) =>
    [...lines].sort((a, b) => (comesBefore(a, b) ? -1 : comesBefore(b, a) ? 1 : 0)).map((line) => line.lineId);

  /**
   * 이름 붙은 경우 하나를 넣는다 — 출고주문 하나·항목 하나·draft 상자 줄 하나. 판매주문의 발견 시각은 SQL 문자열로 받아
   * 마이크로초까지 적는다(JS Date 는 밀리초까지만 실어 나른다). 항목 id 를 정해 동률일 때의 순서를 고정한다.
   */
  async function seedNamedLine(
    tx: DbTx,
    key: { warehouseId: string; skuId: string },
    order: {
      discoveredAt: string;
      itemId: string;
      tier: AllocationTier;
      handedOver?: boolean;
      salesOrderLineId?: string | null;
    },
  ): Promise<string> {
    const [salesOrder] = await tx
      .insert(wmsTables.salesOrders)
      .values({
        channelOrderId: `alloc-order-${randomUUID()}`,
        salesChannel: 'medusa',
        shippingAddress: {},
        orderDate: new Date(),
      })
      .returning({ id: wmsTables.salesOrders.id });
    await tx.execute(
      sql`UPDATE sales_orders SET created_at = ${order.discoveredAt}::timestamptz WHERE id = ${salesOrder.id}::uuid`,
    );
    if (order.handedOver) await seedHandedOverOrder(tx, salesOrder.id);
    const [fulfillmentOrder] = await tx
      .insert(wmsTables.fulfillmentOrders)
      .values({ salesOrderId: salesOrder.id, warehouseId: key.warehouseId, status: 'processing', totalQty: 1 })
      .returning({ id: wmsTables.fulfillmentOrders.id });
    const [shipment] = await tx
      .insert(wmsTables.shipments)
      .values({ warehouseId: key.warehouseId, status: 'draft', recipientSnapshot: RECIPIENT })
      .returning({ id: wmsTables.shipments.id });
    await tx.insert(wmsTables.fulfillmentOrderItems).values({
      id: order.itemId,
      fulfillmentOrderId: fulfillmentOrder.id,
      salesOrderId: salesOrder.id,
      salesOrderLineId: order.salesOrderLineId === undefined ? randomUUID() : order.salesOrderLineId,
      skuId: key.skuId,
      qty: 1,
      status: 'processing',
      allocationTier: order.tier,
    });
    const [line] = await tx
      .insert(wmsTables.shipmentLines)
      .values({ shipmentId: shipment.id, fulfillmentOrderItemId: order.itemId, skuId: key.skuId, qty: 1, fillOrder: 0 })
      .returning({ id: wmsTables.shipmentLines.id });
    return line.id;
  }

  async function seedKey(tx: DbTx) {
    const { warehouseId } = await seedWarehouseWithZone(tx);
    const { holderId } = await seedHolder(tx);
    const { skuId } = await seedSku(tx, holderId);
    return { warehouseId, skuId };
  }

  /** SQL 정렬과 배정 함수가 읽는 입력의 정의 순서를 함께 돌려준다 */
  async function bothOrders(tx: DbTx, key: { warehouseId: string; skuId: string }) {
    const [input] = await readAllocationInputs(tx, [key]);
    return {
      input,
      definition: byDefinition(input.lines),
      sql: await sqlOrder(
        tx,
        input.lines.map((line) => line.lineId),
      ),
    };
  }

  it('같은 밀리초 안에서 마이크로초만 다른 발견 시각은 동률이다 — 항목 id 가 순서를 정한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const key = await seedKey(tx);
      // 마이크로초로는 앞이지만 항목 id 가 큰 줄, 마이크로초로는 뒤지만 항목 id 가 작은 줄
      const earlierMicro = await seedNamedLine(tx, key, {
        discoveredAt: '2026-01-01T00:00:00.123100Z',
        itemId: 'ffffffff-ffff-4fff-bfff-ffffffffffff',
        tier: 'normal',
      });
      const laterMicro = await seedNamedLine(tx, key, {
        discoveredAt: '2026-01-01T00:00:00.123900Z',
        itemId: '00000000-0000-4000-8000-000000000001',
        tier: 'normal',
      });

      const { input, definition, sql: actual } = await bothOrders(tx, key);

      // 배정 함수는 시각을 밀리초로 받는다 — 두 줄의 발견 시각이 같다
      expect(new Set(input.lines.map((line) => line.discoveredAt.getTime())).size).toBe(1);
      expect(definition).toEqual([laterMicro, earlierMicro]);
      expect(actual).toEqual(definition);
    });
  });

  it('넘긴 주문의 항목 가운데 판매주문 줄 참조가 비었거나 uuid 꼴이 아닌 것은 넘긴 줄로 맨 앞에 선다', async () => {
    await inRollbackTx(db, async (tx) => {
      const key = await seedKey(tx);
      // 먼저 발견한 우선 줄이 있어도 넘긴 줄이 앞선다
      const priority = await seedNamedLine(tx, key, {
        discoveredAt: '2026-01-01T00:00:00Z',
        itemId: '00000000-0000-4000-8000-000000000001',
        tier: 'priority',
      });
      const nullRef = await seedNamedLine(tx, key, {
        discoveredAt: '2026-01-03T00:00:00Z',
        itemId: '00000000-0000-4000-8000-000000000003',
        tier: 'low',
        handedOver: true,
        salesOrderLineId: null,
      });
      const nonUuidRef = await seedNamedLine(tx, key, {
        discoveredAt: '2026-01-02T00:00:00Z',
        itemId: '00000000-0000-4000-8000-000000000002',
        tier: 'hold',
        handedOver: true,
        salesOrderLineId: 'SELLMATE-LINE-7',
      });

      const { input, definition, sql: actual } = await bothOrders(tx, key);

      expect(
        input.lines
          .filter((line) => line.handedOver)
          .map((line) => line.lineId)
          .sort(),
      ).toEqual([nullRef, nonUuidRef].sort());
      expect(definition).toEqual([nonUuidRef, nullRef, priority]);
      expect(actual).toEqual(definition);
    });
  });

  it(`씨앗 ${SEEDS}개 × 줄 ${LINES_PER_SEED}개 — SQL 로 정렬한 줄 순서가 배정 함수의 순서 정의와 같다`, async () => {
    let seedsWithTies = 0;
    let handedOverLines = 0;
    const mismatches: string[] = [];

    for (const plan of plans) {
      await inRollbackTx(db, async (tx) => {
        const key = await seedPlan(tx, plan.orders);
        const [input] = await readAllocationInputs(tx, [key]);
        expect(input.lines).toHaveLength(LINES_PER_SEED);
        handedOverLines += input.lines.filter((line) => line.handedOver).length;
        // 앞 세 자리(넘김·순위·발견 시각)가 같은 줄이 있어야 항목·줄 순서·줄 id 동률 규칙이 시험된다
        const leading = input.lines.map((line) => `${line.handedOver}|${line.tier}|${line.discoveredAt.getTime()}`);
        if (new Set(leading).size < leading.length) seedsWithTies += 1;

        const expected = byDefinition(input.lines);
        const actual = await sqlOrder(
          tx,
          input.lines.map((line) => line.lineId),
        );
        const at = expected.findIndex((lineId, index) => actual[index] !== lineId);
        if (at >= 0 || actual.length !== expected.length) {
          mismatches.push(`seed=${plan.seed} 자리 ${at}: 정의=${expected[at]} SQL=${actual[at]}`);
        }
      });
    }

    expect(mismatches).toEqual([]);
    expect(seedsWithTies).toBe(SEEDS);
    // 넘긴 주문 판정이 DB 를 거쳐서도 살아 있다(계획의 넘긴 줄이 입력에서 넘긴 줄로 읽힌다)
    expect(handedOverLines).toBe(
      plans
        .flatMap((p) => p.orders)
        .filter((order) => order.handedOver)
        .flatMap((order) => order.items)
        .filter((item) => !item.exchange)
        .reduce((total, item) => total + item.lines.length, 0),
    );
  });
});
