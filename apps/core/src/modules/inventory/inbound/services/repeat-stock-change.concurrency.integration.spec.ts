import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { makeDb } from '../../../fulfillment/services/__support__';
import { DbTx, wmsTables } from '../../schema/inventory.schema';
import { inRollbackTx, makeInboundService, makeInventoryCommandService } from './__fixtures__/inbound-harness';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;
const REFUSED = { name: 'RecentSameStockChangeError' };

describeIfDb('되풀이된 입고·출고 막기 (PostgreSQL)', () => {
  jest.setTimeout(120_000);

  let first: ReturnType<typeof makeDb>;
  let second: ReturnType<typeof makeDb>;

  beforeAll(() => {
    first = makeDb(DATABASE_URL!);
    second = makeDb(DATABASE_URL!);
  });

  afterAll(async () => {
    await first.sql.end();
    await second.sql.end();
  });

  async function seed(tx: DbTx) {
    const suffix = randomUUID();
    const [warehouse] = await tx
      .insert(wmsTables.warehouses)
      .values({ name: `repeat-${suffix}` })
      .returning();
    const [holder] = await tx
      .insert(wmsTables.holders)
      .values({ name: `repeat-${suffix}` })
      .returning();
    const [sku] = await tx
      .insert(wmsTables.skus)
      .values({ name: 'repeat-sku', code: `REPEAT-${suffix}`, holderId: holder.id })
      .returning();

    return { warehouseId: warehouse.id, skuId: sku.id };
  }

  const bodyOf = (at: { warehouseId: string; skuId: string }, quantity = 3, knownEventIds: string[] = []) => ({
    warehouseId: at.warehouseId,
    items: [{ skuId: at.skuId, quantity }],
    idempotencyKey: randomUUID(),
    repeatCheck: { knownEventIds },
  });
  const eventsOf = (tx: DbTx, skuId: string) =>
    tx.select().from(wmsTables.stockEvents).where(eq(wmsTables.stockEvents.skuId, skuId));

  it('두 연결이 같은 상품을 다른 키로 동시에 입고하면 하나만 반영된다', async () => {
    const at = await first.db.transaction((tx) => seed(tx));

    const results = await Promise.allSettled([
      makeInboundService(first.db).simpleInbound(bodyOf(at)),
      makeInboundService(second.db).simpleInbound(bodyOf(at)),
    ]);
    const events = await first.db.transaction((tx) => eventsOf(tx, at.skuId));

    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((result) => result.status === 'rejected')?.reason).toMatchObject({
      ...REFUSED,
      details: { recentSameStockChanges: [{ eventId: events[0].id, skuId: at.skuId, quantity: 3 }] },
    });
    expect(events).toHaveLength(1);
  });

  it('한 번 거절한 요청은 다시 와도 반영하지 않고, 반영한 요청은 저장한 응답을 돌려준다', async () => {
    const at = await first.db.transaction((tx) => seed(tx));
    const service = makeInboundService(first.db);
    const applied = bodyOf(at);
    const repeated = bodyOf(at);
    const { receipt } = await service.simpleInbound(applied);

    await expect(service.simpleInbound(repeated)).rejects.toMatchObject(REFUSED);
    await expect(service.simpleInbound(repeated)).rejects.toMatchObject({ name: 'OperationAbandonedError' });
    expect((await service.simpleInbound(applied)).receipt.id).toBe(receipt.id);
  });

  it('아는 기록, 다른 수량, 다른 창고, 취소한 입고, 60분이 지난 입고는 막지 않는다', async () => {
    await inRollbackTx(first.db, async (tx) => {
      const service = makeInboundService(first.db);
      const at = await seed(tx);
      const elsewhere = await seed(tx);
      const { lines } = await service.simpleInbound(bodyOf(at), tx);

      await expect(service.simpleInbound(bodyOf(at), tx)).rejects.toMatchObject(REFUSED);
      await service.simpleInbound(bodyOf(at, 4), tx);
      await service.simpleInbound(bodyOf({ ...at, warehouseId: elsewhere.warehouseId }), tx);

      const known = await service.simpleInbound(bodyOf(at, 3, [lines[0].eventId!]), tx);

      for (const line of [lines[0], known.lines[0]]) {
        await service.cancelInbound({ lineId: line.id, quantity: 3, idempotencyKey: randomUUID() }, tx);
      }

      const again = await service.simpleInbound(bodyOf(at), tx);
      await tx
        .update(wmsTables.stockEvents)
        .set({ occurredAt: new Date(Date.now() - 61 * 60_000) })
        .where(eq(wmsTables.stockEvents.id, again.lines[0].eventId!));

      await expect(service.simpleInbound(bodyOf(at), tx)).resolves.toBeDefined();
    });
  });

  it('출고는 출고 사유로 뺀 기록만 본다', async () => {
    await inRollbackTx(first.db, async (tx) => {
      const command = makeInventoryCommandService(first.db);
      const at = await seed(tx);
      const [shelf] = await tx
        .insert(wmsTables.locations)
        .values({ warehouseId: at.warehouseId, code: `REPEAT-${randomUUID().slice(0, 8)}`, locationType: 'zone' })
        .returning();
      const input = { ...at, locationId: shelf.id, quantity: 2, repeatCheck: { knownEventIds: [] } };

      await command.adjustUp({ ...input, quantity: 9, reason: '실사 조정' }, tx);
      await command.adjustDown({ ...input, reason: '재고조정 · 분실' }, tx);
      await command.adjustDown({ ...input, reason: '출고 · 샘플' }, tx);

      await expect(command.adjustDown({ ...input, reason: '출고' }, tx)).rejects.toMatchObject(REFUSED);
    });
  });
});
