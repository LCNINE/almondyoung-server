import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { DbService } from '@app/db';
import { createCheckpointsForTesting } from '@app/authorization';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import {
  inRollbackTx,
  makeDb,
  makeDbService,
  seedSalesOrder,
  wireLogistics,
} from '../../fulfillment/services/__support__';
import { wireLineCompositionEdit } from '../../fulfillment/line-composition-edit/__support__/line-composition-edit-wiring';
import {
  addOrder,
  addSku,
  putInBatch,
  seedWorld,
} from '../../fulfillment/stock-allocation/__support__/allocation-world';
import { wireOrderEdit } from '../__support__/order-edit-wiring';
import { OrderEditPreviewStaleError, OrderEditRefusedError } from '../order-edit.errors';
import { OrderEditTargetReader } from '../order-edit-target.reader';
import { LineCompositionEditHandler } from './line-composition.handler';
import { resendOutcome } from '../__support__/resend-outcome';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

const MASTER = { id: randomUUID(), roles: ['master'] };
const REASON = { reason: '오매칭 바로잡기', reasonCode: 'wrong_match' } as const;
const AT = '2026-01-01T00:00:00Z';

/** 운영처럼 트랜잭션을 여는 dbService — 바깥 롤백 트랜잭션 안의 savepoint */
function savepointDbService(tx: DbTx): DbService<typeof wmsSchema> {
  return {
    db: tx,
    run: <T>(fn: (trx: DbTx) => Promise<T>, provided?: DbTx): Promise<T> =>
      provided ? fn(provided) : tx.transaction((savepoint) => fn(savepoint as unknown as DbTx)),
  } as unknown as DbService<typeof wmsSchema>;
}

describeIfDb('LineCompositionEditHandler', () => {
  jest.setTimeout(60_000);
  const { sql: client, db } = makeDb(DATABASE_URL as string);
  afterAll(async () => {
    await client.end();
  });

  const checkpoints = createCheckpointsForTesting({ master: ['order.matching.write'] });

  function wire(tx: DbTx) {
    const wired = wireLogistics(makeDbService(db), 'v2');
    const dbService = savepointDbService(tx);
    const kernel = wireLineCompositionEdit(dbService, wired);
    const handler = new LineCompositionEditHandler(kernel.service, kernel.reader, new OrderEditTargetReader());
    const { manager } = wireOrderEdit(dbService, [handler], checkpoints);
    return { wired, kernel, manager };
  }

  async function lineIdOf(tx: DbTx, salesOrderId: string): Promise<string> {
    const [line] = await tx
      .select({ id: wmsTables.salesOrderLines.id })
      .from(wmsTables.salesOrderLines)
      .where(eq(wmsTables.salesOrderLines.salesOrderId, salesOrderId));
    return line.id;
  }

  async function boxSkus(tx: DbTx, shipmentId: string): Promise<string[]> {
    const rows = await tx
      .select({ skuId: wmsTables.shipmentLines.skuId })
      .from(wmsTables.shipmentLines)
      .where(eq(wmsTables.shipmentLines.shipmentId, shipmentId));
    return rows.map((row) => row.skuId);
  }

  async function amendmentsOf(tx: DbTx, salesOrderId: string) {
    return tx
      .select()
      .from(wmsTables.salesOrderAmendments)
      .where(eq(wmsTables.salesOrderAmendments.salesOrderId, salesOrderId));
  }

  it('swaps the line to another SKU in a draft box and keeps one amendment', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const world = await seedWorld(tx, 5);
      const y = await addSku(tx, world, 5);
      const box = await addOrder(tx, wired, world, { qty: 1, discoveredAt: AT });
      const lineId = await lineIdOf(tx, box.salesOrderId);
      const edit = {
        kind: 'line_composition' as const,
        salesOrderLineId: lineId,
        items: [{ skuId: y, qtyPerUnit: 1 }],
      };
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      expect(seen.allowed).toBe(true);
      expect(seen.effects).toHaveLength(1);
      expect(seen.effects[0].text).toContain('→');
      await manager.apply(
        { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-comp-1',
        MASTER,
        tx,
      );
      expect(await boxSkus(tx, box.shipmentId)).toEqual([y]);
      const rows = await amendmentsOf(tx, box.salesOrderId);
      expect(rows).toHaveLength(1);
      expect((rows[0].deltas as Array<{ type: string }>)[0].type).toBe('line_composition');
      expect(rows[0].note).toBe(REASON.reason);

      // 응답을 잃고 새 키로 같은 본문·같은 토큰을 다시 보내도 두 번 적용되지 않는다
      expect(
        await resendOutcome(() =>
          manager.apply(
            { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
            `k-resend-${randomUUID()}`,
            MASTER,
            tx,
          ),
        ),
      ).toBe('ORDER_EDIT_NOTHING_TO_CHANGE');
    });
  });

  it('before any fulfillment order the gateway writes the line_composition delta itself', async () => {
    await inRollbackTx(db, async (tx) => {
      const { manager } = wire(tx);
      const world = await seedWorld(tx, 5);
      const { salesOrderId, lineIds } = await seedSalesOrder(tx, {
        lines: [{ variantId: randomUUID(), quantity: 2 }],
      });
      await tx
        .insert(wmsTables.fulfillmentOrderCreationBacklogs)
        .values({ salesOrderId, status: 'awaiting_matching', waitingVariantIds: [] });
      const edit = {
        kind: 'line_composition' as const,
        salesOrderLineId: lineIds[0],
        items: [{ skuId: world.skuId, qtyPerUnit: 3 }],
      };
      const seen = await manager.preview(salesOrderId, edit, MASTER, tx);
      expect(seen.allowed).toBe(true);
      await manager.apply(
        { salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-comp-pre',
        MASTER,
        tx,
      );
      const rows = await amendmentsOf(tx, salesOrderId);
      expect(rows).toHaveLength(1);
      const deltas = rows[0].deltas as Array<{
        type: string;
        before: unknown[];
        after: Array<{ skuId: string; qtyPerUnit: number }>;
      }>;
      expect(deltas).toHaveLength(1);
      expect(deltas[0].type).toBe('line_composition');
      expect(deltas[0].before).toEqual([]);
      expect(deltas[0].after).toEqual([{ skuId: world.skuId, qtyPerUnit: 3 }]);
    });
  });

  it('refuses a box that is no longer draft', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const world = await seedWorld(tx, 5);
      const y = await addSku(tx, world, 5);
      const box = await addOrder(tx, wired, world, { qty: 1, discoveredAt: AT });
      await tx.update(wmsTables.shipments).set({ status: 'planned' }).where(eq(wmsTables.shipments.id, box.shipmentId));
      const seen = await manager.preview(
        box.salesOrderId,
        {
          kind: 'line_composition',
          salesOrderLineId: await lineIdOf(tx, box.salesOrderId),
          items: [{ skuId: y, qtyPerUnit: 1 }],
        },
        MASTER,
        tx,
      );
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_BOX_NOT_DRAFT');
    });
  });

  it('refuses a draft box that is already in a batch', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const world = await seedWorld(tx, 5);
      const y = await addSku(tx, world, 5);
      const box = await addOrder(tx, wired, world, { qty: 1, discoveredAt: AT });
      await putInBatch(tx, world, box.shipmentId);
      const seen = await manager.preview(
        box.salesOrderId,
        {
          kind: 'line_composition',
          salesOrderLineId: await lineIdOf(tx, box.salesOrderId),
          items: [{ skuId: y, qtyPerUnit: 1 }],
        },
        MASTER,
        tx,
      );
      expect(seen.refusal?.code).toBe('ORDER_EDIT_BOX_NOT_DRAFT');
    });
  });

  it('is stale when the box changed after preview', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, kernel, manager } = wire(tx);
      const world = await seedWorld(tx, 5);
      const y = await addSku(tx, world, 5);
      const z = await addSku(tx, world, 5);
      const box = await addOrder(tx, wired, world, { qty: 1, discoveredAt: AT });
      const lineId = await lineIdOf(tx, box.salesOrderId);
      const edit = {
        kind: 'line_composition' as const,
        salesOrderLineId: lineId,
        items: [{ skuId: y, qtyPerUnit: 1 }],
      };
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      await kernel.service.assignToLine(box.salesOrderId, lineId, { items: [{ skuId: z, qtyPerUnit: 1 }] }, MASTER, tx);
      await expect(
        manager.apply(
          { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
          'k-comp-2',
          MASTER,
          tx,
        ),
      ).rejects.toBeInstanceOf(OrderEditPreviewStaleError);
      expect(await boxSkus(tx, box.shipmentId)).toEqual([z]);
    });
  });

  it('refuses at apply when the box went into a batch after preview', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const world = await seedWorld(tx, 5);
      const y = await addSku(tx, world, 5);
      const box = await addOrder(tx, wired, world, { qty: 1, discoveredAt: AT });
      const lineId = await lineIdOf(tx, box.salesOrderId);
      const edit = {
        kind: 'line_composition' as const,
        salesOrderLineId: lineId,
        items: [{ skuId: y, qtyPerUnit: 1 }],
      };
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      await putInBatch(tx, world, box.shipmentId);
      await expect(
        manager.apply(
          { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
          'k-comp-3',
          MASTER,
          tx,
        ),
      ).rejects.toMatchObject({ code: 'ORDER_EDIT_BOX_NOT_DRAFT' });
      expect(await boxSkus(tx, box.shipmentId)).toEqual([world.skuId]);
      expect(await amendmentsOf(tx, box.salesOrderId)).toHaveLength(0);
    });
  });

  it('refuses a line of another order', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const world = await seedWorld(tx, 5);
      const y = await addSku(tx, world, 5);
      const a = await addOrder(tx, wired, world, { qty: 1, discoveredAt: AT });
      const b = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-02T00:00:00Z' });
      const own = {
        kind: 'line_composition' as const,
        salesOrderLineId: await lineIdOf(tx, b.salesOrderId),
        items: [{ skuId: y, qtyPerUnit: 1 }],
      };
      const foreign = { ...own, salesOrderLineId: await lineIdOf(tx, a.salesOrderId) };
      const seen = await manager.preview(b.salesOrderId, foreign, MASTER, tx);
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_TARGET_NOT_IN_ORDER');

      const ownSeen = await manager.preview(b.salesOrderId, own, MASTER, tx);
      const error = await manager
        .apply(
          { salesOrderId: b.salesOrderId, edit: foreign, previewToken: ownSeen.token as string, ...REASON },
          'k-comp-foreign',
          MASTER,
          tx,
        )
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(OrderEditRefusedError);
      expect((error as OrderEditRefusedError).getErrorCode()).toBe('ORDER_EDIT_TARGET_NOT_IN_ORDER');
      for (const order of [a, b]) expect(await amendmentsOf(tx, order.salesOrderId)).toHaveLength(0);
      expect(await boxSkus(tx, a.shipmentId)).toEqual([world.skuId]);
      expect(await boxSkus(tx, b.shipmentId)).toEqual([world.skuId]);
    });
  });

  it('refuses when the composition is already the same', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const world = await seedWorld(tx, 5);
      const box = await addOrder(tx, wired, world, { qty: 1, discoveredAt: AT });
      const seen = await manager.preview(
        box.salesOrderId,
        {
          kind: 'line_composition',
          salesOrderLineId: await lineIdOf(tx, box.salesOrderId),
          items: [{ skuId: world.skuId, qtyPerUnit: 1 }],
        },
        MASTER,
        tx,
      );
      expect(seen.refusal?.code).toBe('ORDER_EDIT_NOTHING_TO_CHANGE');
    });
  });
});
