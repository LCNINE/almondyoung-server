import { eq, sql } from 'drizzle-orm';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as postgres from 'postgres';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { AllocationTierManager } from '../allocation-tier/allocation-tier.manager';
import { AllocationTierReader } from '../allocation-tier/allocation-tier.reader';
import { changeTierOf, wireAllocationTier } from '../allocation-tier/__support__/allocation-tier-wiring';
import { inRollbackTx, makeDb, makeDbService, wireLogistics, Wired } from '../services/__support__';
import { addOrder, seedWorld } from '../stock-allocation/__support__/allocation-world';
import { OrderAllocationTierReader } from './order-allocation-tier.reader';
import { OrderCsReader } from './order-cs.reader';
import { OrderProgressManager } from './order-progress.manager';
import { OrderProgressReader } from './order-progress.reader';
import { OrderProgressService } from './order-progress.service';
import { ORDER_PROGRESS_STAGES } from './order-progress.thresholds';
import { ReserveShortageReader } from './reserve-shortage.reader';
import * as f from './__support__/order-progress.fixtures';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('정체 보드 줄의 재고 배정 순위 (DB integration)', () => {
  jest.setTimeout(60_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let wired: Wired;
  let tiers: { reader: AllocationTierReader; manager: AllocationTierManager };
  let manager: OrderProgressManager;
  let service: OrderProgressService;

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
    const dbService = makeDbService(db);
    wired = wireLogistics(dbService, 'v2');
    tiers = wireAllocationTier(dbService, wired.allocationSettler, wired.workflowGate);
    manager = new OrderProgressManager(dbService);
    service = new OrderProgressService(
      new OrderProgressReader(dbService),
      new ReserveShortageReader(dbService),
      new OrderCsReader(dbService),
      new OrderAllocationTierReader(dbService),
    );
  });

  afterAll(async () => {
    await client.end();
  });

  /** 판정해 보드에 올리고, 그 주문이 선 단계의 목록에서 그 줄을 찾는다 */
  async function boardRowOf(tx: DbTx, salesOrderId: string) {
    await manager.refreshScope(sql`SELECT ${salesOrderId}::uuid`, new Date(), tx);
    const [progress] = await tx
      .select({ stage: wmsTables.orderProgress.stage })
      .from(wmsTables.orderProgress)
      .where(eq(wmsTables.orderProgress.salesOrderId, salesOrderId));
    const stage = ORDER_PROGRESS_STAGES.find((entry) => entry === progress?.stage);
    if (!stage) throw new Error('보드에 오르지 않았다');
    let cursor: string | undefined;
    do {
      const page = await service.listOrders({ stage, sort: 'dwell', limit: 200, cursor }, tx);
      const row = page.items.find((item) => item.salesOrderId === salesOrderId);
      if (row) return row;
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    throw new Error('목록에 없다');
  }

  it('보류한 주문의 줄은 allocationTier 가 hold 이고 순위 명령의 대상 출고주문을 싣는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 1);
      const box = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-01T00:00:00Z' });
      expect(await boardRowOf(tx, box.salesOrderId)).toMatchObject({
        allocationTier: 'normal',
        fulfillmentOrderId: box.fulfillmentOrderId,
      });

      await changeTierOf(tiers, tx, { fulfillmentOrderId: box.fulfillmentOrderId, tier: 'hold' });

      expect(await boardRowOf(tx, box.salesOrderId)).toMatchObject({
        allocationTier: 'hold',
        fulfillmentOrderId: box.fulfillmentOrderId,
      });
    });
  });

  it('출고주문이 아직 없는 주문의 줄은 둘 다 null 이다', async () => {
    await inRollbackTx(db, async (tx) => {
      const order = await f.seedOrder(tx);
      await f.seedBacklog(tx, order.salesOrderId, 'awaiting_matching', new Date());

      expect(await boardRowOf(tx, order.salesOrderId)).toMatchObject({
        allocationTier: null,
        fulfillmentOrderId: null,
      });
    });
  });
});
