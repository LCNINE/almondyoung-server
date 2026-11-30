import { eq, sql } from 'drizzle-orm';
import * as postgres from 'postgres';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { inRollbackTx, makeDb, makeDbService, wireLogistics, Wired } from '../services/__support__';
import { seedHandedOverOrder } from '../services/__support__/sellmate-handed-over-fixtures';
import { addOrder, addSku, putInBatch, seedWorld, setFillOrder, setTier } from './__support__/allocation-world';
import { readAllocationInputs, readCurrentAllocation, readPinnedQty } from './allocation-inputs.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('재고 배정 입력 읽기 (DB integration)', () => {
  jest.setTimeout(120_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let wired: Wired;

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
    wired = wireLogistics(makeDbService(db), 'v2');
  });

  afterAll(async () => {
    await client.end();
  });

  it('draft 창고 상자의 줄을 수요로 읽고, 접수 시각은 판매주문 created_at 이다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const a = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-01T00:00:00Z' });
      const b = await addOrder(tx, wired, world, { qty: 4, discoveredAt: '2026-01-02T00:00:00Z' });

      const inputs = await readAllocationInputs(tx, [world]);

      expect(inputs).toHaveLength(1);
      expect(inputs[0]).toMatchObject({
        warehouseId: world.warehouseId,
        skuId: world.skuId,
        onHand: 5,
        pinnedQty: 0,
        freeQty: 5,
      });
      const byLine = new Map(inputs[0].lines.map((line) => [line.lineId, line]));
      expect(byLine.size).toBe(2);
      expect(byLine.get(a.lineId)).toMatchObject({
        shipmentId: a.shipmentId,
        qty: 3,
        tier: 'normal',
        handedOver: false,
        fillOrder: 0,
        discoveredAt: new Date('2026-01-01T00:00:00Z'),
      });
      expect(byLine.get(b.lineId)).toMatchObject({ qty: 4, discoveredAt: new Date('2026-01-02T00:00:00Z') });
    });
  });

  it('planned 상자의 확정 예약은 고정분이고 그 줄은 수요가 아니다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const a = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-01T00:00:00Z' });
      const b = await addOrder(tx, wired, world, { qty: 4, discoveredAt: '2026-01-02T00:00:00Z' });
      await tx.update(wmsTables.shipments).set({ status: 'planned' }).where(eq(wmsTables.shipments.id, a.shipmentId));

      const [input] = await readAllocationInputs(tx, [world]);

      expect(input.lines.map((line) => line.lineId)).toEqual([b.lineId]);
      expect(input).toMatchObject({ onHand: 5, pinnedQty: 3, freeQty: 2 });
    });
  });

  it('draft 이지만 살아 있는 배치 작업 항목이 있는 상자는 고정분이다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const a = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-01T00:00:00Z' });
      const b = await addOrder(tx, wired, world, { qty: 4, discoveredAt: '2026-01-02T00:00:00Z' });
      await putInBatch(tx, world, a.shipmentId);

      const [input] = await readAllocationInputs(tx, [world]);

      expect(input.lines.map((line) => line.lineId)).toEqual([b.lineId]);
      expect(input).toMatchObject({ pinnedQty: 3, freeQty: 2 });
    });
  });

  it('끝난 배치 작업 항목만 있는 draft 상자는 다시 수요다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const a = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-01T00:00:00Z' });
      await putInBatch(tx, world, a.shipmentId);
      await tx
        .update(wmsTables.outboundBatchWorkItems)
        .set({ status: 'excluded', exclusionReason: '스펙: 배치에서 뺌' })
        .where(eq(wmsTables.outboundBatchWorkItems.shipmentId, a.shipmentId));

      const [input] = await readAllocationInputs(tx, [world]);

      expect(input.lines.map((line) => line.lineId)).toEqual([a.lineId]);
      expect(input.pinnedQty).toBe(0);
    });
  });

  it('순위는 출고주문 항목의 칼럼에서, 줄 순서는 줄의 칼럼에서 읽는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 0);
      const box = await addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-01T00:00:00Z' });
      await setTier(tx, box, 'hold');
      await setFillOrder(tx, box.lineId, 3);

      const [input] = await readAllocationInputs(tx, [world]);

      expect(input.lines[0]).toMatchObject({ tier: 'hold', fillOrder: 3 });
    });
  });

  it('셀메이트에 넘긴 주문의 줄은 handedOver 다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const a = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-01T00:00:00Z' });
      const b = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-02T00:00:00Z' });
      await seedHandedOverOrder(tx, a.salesOrderId);

      const [input] = await readAllocationInputs(tx, [world]);

      const byLine = new Map(input.lines.map((line) => [line.lineId, line.handedOver]));
      expect(byLine.get(a.lineId)).toBe(true);
      expect(byLine.get(b.lineId)).toBe(false);
    });
  });

  it('판매주문이 없는 출고주문의 줄은 출고주문 생성 시각으로 떨어진다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const a = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-01T00:00:00Z' });
      const [fo] = await tx
        .update(wmsTables.fulfillmentOrders)
        .set({ salesOrderId: null, createdAt: new Date('2026-03-03T00:00:00Z') })
        .where(eq(wmsTables.fulfillmentOrders.id, a.fulfillmentOrderId))
        .returning();

      const [input] = await readAllocationInputs(tx, [world]);

      expect(input.lines).toHaveLength(1);
      expect(input.lines[0].discoveredAt).toEqual(fo.createdAt);
    });
  });

  it('키를 주면 수요 줄이 없는 키도 돌려준다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);

      expect(await readAllocationInputs(tx, [world])).toEqual([
        expect.objectContaining({
          warehouseId: world.warehouseId,
          skuId: world.skuId,
          onHand: 5,
          pinnedQty: 0,
          freeQty: 5,
          lines: [],
          strays: [],
        }),
      ]);
      expect(await readAllocationInputs(tx, [])).toEqual([]);
    });
  });

  it('키를 안 주면 수요 줄도 떠돌이도 없는 키는 결과에 없다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);

      const all = await readAllocationInputs(tx);

      expect(all.some((input) => input.warehouseId === world.warehouseId && input.skuId === world.skuId)).toBe(false);
    });
  });

  it('취소된 상자의 줄에 남은 확정 예약은 고정분이 아니라 떠돌이다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const box = await addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-01T00:00:00Z' });
      await tx
        .update(wmsTables.shipments)
        .set({ status: 'canceled' })
        .where(eq(wmsTables.shipments.id, box.shipmentId));

      const [input] = await readAllocationInputs(tx, [world]);

      expect(input).toMatchObject({ pinnedQty: 0, freeQty: 5, lines: [] });
      expect(input.strays.map(({ lineId, shipmentId, qty }) => ({ lineId, shipmentId, qty }))).toEqual([
        { lineId: box.lineId, shipmentId: box.shipmentId, qty: 2 },
      ]);
      expect(input.strays[0].reservationId).toMatch(/^[0-9a-f-]{36}$/);
    });
  });

  it('키를 안 주면 수요 줄이 없어도 떠돌이가 있는 키는 읽는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const box = await addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-01T00:00:00Z' });
      await tx
        .update(wmsTables.shipments)
        .set({ status: 'canceled' })
        .where(eq(wmsTables.shipments.id, box.shipmentId));

      const all = await readAllocationInputs(tx);

      const mine = all.find((input) => input.warehouseId === world.warehouseId && input.skuId === world.skuId);
      expect(mine).toMatchObject({ lines: [], strays: [{ lineId: box.lineId, qty: 2 }] });
    });
  });

  it('planned 상자의 확정 예약은 떠돌이가 아니라 고정분이다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const box = await addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-01T00:00:00Z' });
      await tx.update(wmsTables.shipments).set({ status: 'planned' }).where(eq(wmsTables.shipments.id, box.shipmentId));

      const [input] = await readAllocationInputs(tx, [world]);

      expect(input).toMatchObject({ pinnedQty: 2, freeQty: 3, lines: [], strays: [] });
    });
  });

  it('readPinnedQty 는 한 키의 고정분만 준다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const a = await addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-01T00:00:00Z' });
      await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-02T00:00:00Z' });
      await tx.update(wmsTables.shipments).set({ status: 'planned' }).where(eq(wmsTables.shipments.id, a.shipmentId));

      expect(await readPinnedQty(tx, world)).toBe(2);
    });
  });

  it('readPinnedQty 는 readAllocationInputs 의 pinnedQty 와 같다 — 다섯 상태', async () => {
    const cancel = (tx: DbTx, shipmentId: string) =>
      tx.update(wmsTables.shipments).set({ status: 'canceled' }).where(eq(wmsTables.shipments.id, shipmentId));
    const expectSame = async (tx: DbTx, key: { warehouseId: string; skuId: string }, expected: number) => {
      const [input] = await readAllocationInputs(tx, [key]);
      expect(await readPinnedQty(tx, key)).toBe(input.pinnedQty);
      expect(input.pinnedQty).toBe(expected);
    };
    const at = '2026-01-01T00:00:00Z';

    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 20);
      await expectSame(tx, world, 0); // 예약 없음
    });
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 20);
      await addOrder(tx, wired, world, { qty: 3, discoveredAt: at });
      await expectSame(tx, world, 0); // 수요 줄 예약만
    });
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 20);
      const a = await addOrder(tx, wired, world, { qty: 3, discoveredAt: at });
      await putInBatch(tx, world, a.shipmentId);
      await expectSame(tx, world, 3); // 작업에 들어간 상자
    });
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 20);
      const a = await addOrder(tx, wired, world, { qty: 2, discoveredAt: at });
      await cancel(tx, a.shipmentId);
      await expectSame(tx, world, 0); // 떠돌이
    });
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 20);
      const pinned = await addOrder(tx, wired, world, { qty: 3, discoveredAt: at });
      const stray = await addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-02T00:00:00Z' });
      await addOrder(tx, wired, world, { qty: 4, discoveredAt: '2026-01-03T00:00:00Z' });
      const planned = await addOrder(tx, wired, world, { qty: 5, discoveredAt: '2026-01-04T00:00:00Z' });
      await putInBatch(tx, world, pinned.shipmentId);
      await cancel(tx, stray.shipmentId);
      await tx
        .update(wmsTables.shipments)
        .set({ status: 'planned' })
        .where(eq(wmsTables.shipments.id, planned.shipmentId));
      await expectSame(tx, world, 8); // 넷 다 섞임
    });
  });

  it('keys 를 주면 그 키만 읽고, 안 주면 수요가 있는 모든 키를 읽는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const otherSkuId = await addSku(tx, world, 2);
      await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-01T00:00:00Z' });
      await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-02T00:00:00Z', skuId: otherSkuId });

      const scoped = await readAllocationInputs(tx, [{ warehouseId: world.warehouseId, skuId: otherSkuId }]);
      expect(scoped.map((input) => input.skuId)).toEqual([otherSkuId]);
      expect(scoped[0]).toMatchObject({ onHand: 2, freeQty: 2 });

      const all = await readAllocationInputs(tx);
      const mine = all.filter((input) => input.warehouseId === world.warehouseId).map((input) => input.skuId);
      expect(mine.sort()).toEqual([world.skuId, otherSkuId].sort());
    });
  });

  it('readCurrentAllocation 은 수요 줄의 확정 예약 합을 숫자로 주고, 고정된 상자의 줄은 넣지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const a = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-01T00:00:00Z' });
      const b = await addOrder(tx, wired, world, { qty: 4, discoveredAt: '2026-01-02T00:00:00Z' });
      const c = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-03T00:00:00Z' });

      const current = await readCurrentAllocation(tx, [world]);
      expect([...current].sort()).toEqual(
        [
          [a.lineId, 3],
          [b.lineId, 2],
        ].sort(),
      );
      expect(current.has(c.lineId)).toBe(false);

      await tx.update(wmsTables.shipments).set({ status: 'planned' }).where(eq(wmsTables.shipments.id, a.shipmentId));
      expect([...(await readCurrentAllocation(tx, [world]))]).toEqual([[b.lineId, 2]]);
    });
  });

  it('키 없이(DB 전체를) 읽는 트랜잭션에서만 JIT 을 끈다 — 키를 주는 읽기는 그대로다', async () => {
    const jitOf = async (tx: DbTx) => ((await tx.execute(sql`SHOW jit`)) as unknown as Array<{ jit: string }>)[0].jit;
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 1);
      const before = await jitOf(tx);
      await readAllocationInputs(tx, [world]);
      await readCurrentAllocation(tx, [world]);
      expect(await jitOf(tx)).toBe(before);
    });
    await inRollbackTx(db, async (tx) => {
      await readCurrentAllocation(tx);
      expect(await jitOf(tx)).toBe('off');
    });
    await inRollbackTx(db, async (tx) => {
      await readAllocationInputs(tx);
      expect(await jitOf(tx)).toBe('off');
    });
  });
});
