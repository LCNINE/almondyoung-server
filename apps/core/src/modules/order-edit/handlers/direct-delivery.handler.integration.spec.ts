import { randomUUID } from 'crypto';
import { and, eq } from 'drizzle-orm';
import { DbService } from '@app/db';
import { createCheckpointsForTesting } from '@app/authorization';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import {
  inRollbackTx,
  makeDb,
  makeDbService,
  seedMatching,
  seedSalesOrder,
  wireLogistics,
  Wired,
} from '../../fulfillment/services/__support__';
import { canonicalFulfillmentRequestHash } from '../../fulfillment/services/fulfillment-command.service';
import { SupplierTrackingInUseError } from '../../fulfillment/supplier-shipment/supplier-shipment.errors';
import { DirectDeliveryNotEligibleError } from '../../fulfillment/supplier-shipment/one-order-direct/one-order-direct.errors';
import {
  addOrder,
  addSku,
  Box,
  seedWorld,
  World,
} from '../../fulfillment/stock-allocation/__support__/allocation-world';
import { wireDirectKernels } from '../__support__/direct-kernel-wiring';
import { wireOrderEdit } from '../__support__/order-edit-wiring';
import { seedSupplier } from '../__support__/supplier-fixture';
import { OrderEditTargetReader } from '../order-edit-target.reader';
import { DirectDeliveryEditHandler } from './direct-delivery.handler';
import { resendOutcome } from '../__support__/resend-outcome';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

const MASTER = { id: randomUUID(), roles: ['master'] };
const REASON = { reason: '재고가 없어 공급처가 보냄', reasonCode: 'out_of_stock_supplier_ships' } as const;
const ADDRESS = {
  recipientName: '김가나',
  phone: '010-1111-2222',
  postalCode: '04524',
  roadAddress: '서울 중구 세종대로 110',
  detailAddress: '1층',
};

/** 운영처럼 트랜잭션을 여는 dbService — 바깥 롤백 트랜잭션 안의 savepoint */
function savepointDbService(tx: DbTx): DbService<typeof wmsSchema> {
  return {
    db: tx,
    run: <T>(fn: (trx: DbTx) => Promise<T>, provided?: DbTx): Promise<T> =>
      provided ? fn(provided) : tx.transaction((savepoint) => fn(savepoint as unknown as DbTx)),
  } as unknown as DbService<typeof wmsSchema>;
}

describeIfDb('DirectDeliveryEditHandler', () => {
  jest.setTimeout(60_000);
  const { sql: client, db } = makeDb(DATABASE_URL as string);
  afterAll(async () => {
    await client.end();
  });

  const checkpoints = createCheckpointsForTesting({ master: ['fulfillment.order.write'] });

  function wire(tx: DbTx) {
    const dbService = makeDbService(db);
    const wired: Wired = wireLogistics(dbService, 'v2');
    const { planning, direct } = wireDirectKernels(dbService, wired);
    const handler = new DirectDeliveryEditHandler(planning, direct, new OrderEditTargetReader());
    const { manager } = wireOrderEdit(savepointDbService(tx), [handler], checkpoints);
    return { wired, manager };
  }

  async function giveRecipient(tx: DbTx, shipmentId: string) {
    await tx
      .update(wmsTables.shipments)
      .set({ recipientSnapshot: ADDRESS, entrancePassword: '#0000' })
      .where(eq(wmsTables.shipments.id, shipmentId));
  }

  /** 한 상자 한 줄 — 공급처 연결까지 */
  async function seedBox(tx: DbTx, wired: Wired, qty = 2) {
    const world = await seedWorld(tx, 10);
    const box = await addOrder(tx, wired, world, { qty, discoveredAt: '2026-01-01T00:00:00Z' });
    await giveRecipient(tx, box.shipmentId);
    const supplierId = await seedSupplier(tx, world.skuId);
    return { world, box, supplierId };
  }

  /** 한 주문의 SKU 둘이 한 상자의 두 줄이 된다 */
  async function seedTwoLineBox(tx: DbTx, wired: Wired, world: World) {
    const skuB = await addSku(tx, world, 10);
    const variantA = randomUUID();
    const variantB = randomUUID();
    const { salesOrderId, lineIds } = await seedSalesOrder(tx, {
      lines: [
        { variantId: variantA, quantity: 2 },
        { variantId: variantB, quantity: 3 },
      ],
    });
    // 발송(송장 바로 입력)은 채널 주문 품목 id 가 있는 줄만 싣는다
    for (const lineId of lineIds) {
      await tx
        .update(wmsTables.salesOrderLines)
        .set({ channelOrderItemId: `item-${lineId.slice(0, 8)}` })
        .where(eq(wmsTables.salesOrderLines.id, lineId));
    }
    await seedMatching(tx, { variantId: variantA, skuId: world.skuId });
    await seedMatching(tx, { variantId: variantB, skuId: skuB });
    await wired.fulfillments.create({ salesOrderId, warehouseId: world.warehouseId }, tx);
    const lines = await tx
      .select({
        id: wmsTables.shipmentLines.id,
        shipmentId: wmsTables.shipmentLines.shipmentId,
        skuId: wmsTables.shipmentLines.skuId,
        qty: wmsTables.shipmentLines.qty,
      })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .innerJoin(
        wmsTables.fulfillmentOrders,
        eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
      )
      .where(eq(wmsTables.fulfillmentOrders.salesOrderId, salesOrderId));
    const shipmentId = lines[0].shipmentId;
    await giveRecipient(tx, shipmentId);
    return { salesOrderId, shipmentId, lines, skuB };
  }

  async function amendmentsOf(tx: DbTx, salesOrderId: string) {
    return tx
      .select()
      .from(wmsTables.salesOrderAmendments)
      .where(eq(wmsTables.salesOrderAmendments.salesOrderId, salesOrderId));
  }

  async function boxOf(tx: DbTx, id: string) {
    const [row] = await tx.select().from(wmsTables.shipments).where(eq(wmsTables.shipments.id, id));
    return row;
  }

  async function liveBoxesOfOrder(tx: DbTx, salesOrderId: string) {
    return tx
      .selectDistinct({
        id: wmsTables.shipments.id,
        supplierId: wmsTables.shipments.supplierId,
        status: wmsTables.shipments.status,
      })
      .from(wmsTables.shipments)
      .innerJoin(wmsTables.shipmentLines, eq(wmsTables.shipmentLines.shipmentId, wmsTables.shipments.id))
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .innerJoin(
        wmsTables.fulfillmentOrders,
        eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
      )
      .where(eq(wmsTables.fulfillmentOrders.salesOrderId, salesOrderId));
  }

  /** 관문 키 `<key>` 가 만든 나누기 작업 — 커널 키는 `<key>:split` */
  async function splitOps(tx: DbTx, key: string) {
    return tx
      .select()
      .from(wmsTables.shipmentOperations)
      .where(
        and(
          eq(wmsTables.shipmentOperations.type, 'split'),
          eq(wmsTables.shipmentOperations.idempotencyKey, `${key}:split`),
        ),
      );
  }

  it('hands the whole box to the supplier', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { box, supplierId } = await seedBox(tx, wired);
      const edit = { kind: 'direct_delivery' as const, shipmentId: box.shipmentId, supplierId };
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      expect(seen.allowed).toBe(true);
      expect(seen.effects.map((e) => e.text)).toEqual([
        expect.stringMatching(/ 이 보냅니다: .+ 2개$/),
        '창고 예약 2개를 다른 주문에 돌립니다',
      ]);
      await manager.apply(
        { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-dd-whole',
        MASTER,
        tx,
      );
      expect((await boxOf(tx, box.shipmentId)).status).toBe('superseded');
      const boxes = await liveBoxesOfOrder(tx, box.salesOrderId);
      expect(boxes.filter((b) => b.supplierId === supplierId)).toHaveLength(1);

      const rows = await amendmentsOf(tx, box.salesOrderId);
      expect(rows).toHaveLength(1);
      expect(rows[0].deltas).toEqual([
        expect.objectContaining({
          type: 'direct_delivery',
          sourceShipmentId: box.shipmentId,
          supplierId,
          splitOperationId: null,
          dispatched: false,
        }),
      ]);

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
      ).toBe('ORDER_EDIT_BOX_NOT_DRAFT');
    });
  });

  it('hands only the chosen line and keeps the rest in the warehouse', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const world = await seedWorld(tx, 10);
      const two = await seedTwoLineBox(tx, wired, world);
      const supplierId = await seedSupplier(tx, two.skuB);
      const chosen = two.lines.find((l) => l.skuId === two.skuB);
      if (!chosen) throw new Error('seed: line of sku B missing');
      const edit = {
        kind: 'direct_delivery' as const,
        shipmentId: two.shipmentId,
        supplierId,
        moves: [{ shipmentLineId: chosen.id, qty: chosen.qty }],
      };
      const seen = await manager.preview(two.salesOrderId, edit, MASTER, tx);
      expect(seen.allowed).toBe(true);
      expect(seen.effects.map((e) => e.text)).toEqual([
        expect.stringMatching(/ 이 보냅니다: .+ 3개$/),
        expect.stringMatching(/^창고에 남는 것: .+ 2개$/),
        '창고 예약 3개를 다른 주문에 돌립니다',
      ]);
      await manager.apply(
        { salesOrderId: two.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-dd-line',
        MASTER,
        tx,
      );
      const boxes = await liveBoxesOfOrder(tx, two.salesOrderId);
      expect(boxes.filter((b) => b.supplierId === supplierId && b.status !== 'superseded')).toHaveLength(1);
      expect(boxes.filter((b) => b.supplierId === null && b.status === 'draft')).toHaveLength(1);

      const rows = await amendmentsOf(tx, two.salesOrderId);
      expect(rows).toHaveLength(1);
      const [delta] = rows[0].deltas as Array<{ splitOperationId: string | null; moved: unknown }>;
      expect(delta.splitOperationId).toEqual(expect.any(String));
      expect(delta.moved).toEqual([{ skuId: two.skuB, qty: 3 }]);
      const links = await tx
        .select()
        .from(wmsTables.businessLinks)
        .where(eq(wmsTables.businessLinks.sourceId, rows[0].id));
      expect(links.map((l) => l.targetType)).toEqual(['shipment_operation', 'shipment_operation']);
    });
  });

  it('takes the whole box when moves cover it', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const world = await seedWorld(tx, 10);
      const two = await seedTwoLineBox(tx, wired, world);
      const supplierId = await seedSupplier(tx, world.skuId);
      const edit = {
        kind: 'direct_delivery' as const,
        shipmentId: two.shipmentId,
        supplierId,
        moves: two.lines.map((l) => ({ shipmentLineId: l.id, qty: l.qty })),
      };
      const seen = await manager.preview(two.salesOrderId, edit, MASTER, tx);
      expect(seen.allowed).toBe(true);
      await manager.apply(
        { salesOrderId: two.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-dd-cover',
        MASTER,
        tx,
      );
      expect(await splitOps(tx, 'k-dd-cover')).toHaveLength(0);
      const [row] = await amendmentsOf(tx, two.salesOrderId);
      expect(row.deltas).toEqual([expect.objectContaining({ type: 'direct_delivery', splitOperationId: null })]);
    });
  });

  it('refuses moving a line of another order', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { world, box, supplierId } = await seedBox(tx, wired, 3);
      const foreign: Box = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-02T00:00:00Z' });
      await tx
        .update(wmsTables.shipmentLines)
        .set({ shipmentId: box.shipmentId })
        .where(eq(wmsTables.shipmentLines.id, foreign.lineId));
      const seen = await manager.preview(
        box.salesOrderId,
        {
          kind: 'direct_delivery',
          shipmentId: box.shipmentId,
          supplierId,
          moves: [{ shipmentLineId: foreign.lineId, qty: 1 }],
        },
        MASTER,
        tx,
      );
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_TARGET_NOT_IN_ORDER');
    });
  });

  it("takes only this order's lines from a consolidated box when no moves are given", async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { world, box, supplierId } = await seedBox(tx, wired, 2);
      const foreign: Box = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-02T00:00:00Z' });
      await tx
        .update(wmsTables.shipmentLines)
        .set({ shipmentId: box.shipmentId })
        .where(eq(wmsTables.shipmentLines.id, foreign.lineId));
      const edit = { kind: 'direct_delivery' as const, shipmentId: box.shipmentId, supplierId };
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      expect(seen.allowed).toBe(true);
      expect(seen.effects.map((e) => e.text)).toContain('함께 담긴 다른 주문의 상품은 창고에 남습니다');
      await manager.apply(
        { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-dd-consolidated',
        MASTER,
        tx,
      );
      const mine = await liveBoxesOfOrder(tx, box.salesOrderId);
      expect(mine.filter((b) => b.supplierId === supplierId && b.status !== 'superseded')).toHaveLength(1);
      const theirs = (await liveBoxesOfOrder(tx, foreign.salesOrderId)).filter((b) => b.status !== 'superseded');
      expect(theirs).toEqual([expect.objectContaining({ supplierId: null, status: 'draft' })]);
      expect(await amendmentsOf(tx, foreign.salesOrderId)).toHaveLength(0);
      const [row] = await amendmentsOf(tx, box.salesOrderId);
      // 델타 칸의 타입은 jsonb 라 열려 있다 — 칸마다 값과 종류를 직접 본다
      const deltas = row.deltas as Array<Record<string, unknown>>;
      expect(deltas).toHaveLength(1);
      expect(deltas[0].type).toBe('direct_delivery');
      expect(typeof deltas[0].splitOperationId).toBe('string');
    });
  });

  it('refuses duplicate moves even when they would cover the box', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { box, supplierId } = await seedBox(tx, wired, 2);
      const seen = await manager.preview(
        box.salesOrderId,
        {
          kind: 'direct_delivery',
          shipmentId: box.shipmentId,
          supplierId,
          moves: [
            { shipmentLineId: box.lineId, qty: 2 },
            { shipmentLineId: box.lineId, qty: 2 },
          ],
        },
        MASTER,
        tx,
      );
      expect(seen.allowed).toBe(false);
      expect(seen.refusal).toMatchObject({ code: 'ORDER_EDIT_BLOCKED', message: '같은 줄을 두 번 골랐습니다' });
      expect((await boxOf(tx, box.shipmentId)).status).toBe('draft');
    });
  });

  it('refuses an incomplete recipient', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { box, supplierId } = await seedBox(tx, wired);
      await tx
        .update(wmsTables.shipments)
        .set({ recipientSnapshot: { ...ADDRESS, phone: '' } })
        .where(eq(wmsTables.shipments.id, box.shipmentId));
      const seen = await manager.preview(
        box.salesOrderId,
        { kind: 'direct_delivery', shipmentId: box.shipmentId, supplierId },
        MASTER,
        tx,
      );
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_BLOCKED');
      expect(seen.refusal?.message).toContain('받는 분');
    });
  });

  it('refuses a supplier that does not exist', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { box } = await seedBox(tx, wired);
      const seen = await manager.preview(
        box.salesOrderId,
        { kind: 'direct_delivery', shipmentId: box.shipmentId, supplierId: randomUUID() },
        MASTER,
        tx,
      );
      expect(seen.refusal).toMatchObject({ code: 'ORDER_EDIT_BLOCKED', message: '없는 공급처입니다' });
    });
  });

  it('rolls back the split when takeover throws', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const world = await seedWorld(tx, 10);
      const two = await seedTwoLineBox(tx, wired, world);
      const supplierId = await seedSupplier(tx, two.skuB);
      const chosen = two.lines.find((l) => l.skuId === two.skuB);
      if (!chosen) throw new Error('seed: line of sku B missing');
      // 다른 상자가 이미 쓰는 송장번호
      const other = await seedBox(tx, wired);
      const [otherBox] = await tx
        .select()
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, other.box.shipmentId));
      await tx.insert(wmsTables.waybills).values({
        shipmentId: other.box.shipmentId,
        source: 'manual',
        carrier: 'HANJIN',
        status: 'registered',
        trackingNo: 'DUPTRACKING1',
        manifestVersion: otherBox.manifestVersion,
        recipientHash: canonicalFulfillmentRequestHash(otherBox.recipientSnapshot),
      });
      const before = (await liveBoxesOfOrder(tx, two.salesOrderId)).length;
      const edit = {
        kind: 'direct_delivery' as const,
        shipmentId: two.shipmentId,
        supplierId,
        moves: [{ shipmentLineId: chosen.id, qty: chosen.qty }],
        carrier: 'HANJIN' as const,
        trackingNo: 'DUPTRACKING1',
      };
      const seen = await manager.preview(two.salesOrderId, edit, MASTER, tx);
      expect(seen.allowed).toBe(true);
      await expect(
        manager.apply(
          { salesOrderId: two.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
          'k-dd-rollback',
          MASTER,
          // tx 를 넘기지 않는다 — 운영처럼 관문이 스스로 트랜잭션(여기서는 savepoint)을 열어야 던질 때 되돌아간다
        ),
      ).rejects.toBeInstanceOf(SupplierTrackingInUseError);
      expect((await liveBoxesOfOrder(tx, two.salesOrderId)).length).toBe(before);
      expect(await splitOps(tx, 'k-dd-rollback')).toHaveLength(0);
      expect(await amendmentsOf(tx, two.salesOrderId)).toHaveLength(0);
    });
  });

  it('미리 보기 뒤 발송 보류가 걸리면 나누기와 맡기기를 함께 되돌린다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const world = await seedWorld(tx, 10);
      const two = await seedTwoLineBox(tx, wired, world);
      const supplierId = await seedSupplier(tx, two.skuB);
      const chosen = two.lines.find((line) => line.skuId === two.skuB);
      if (!chosen) throw new Error('seed: line of sku B missing');
      const edit = {
        kind: 'direct_delivery' as const,
        shipmentId: two.shipmentId,
        supplierId,
        moves: [{ shipmentLineId: chosen.id, qty: chosen.qty }],
      };
      const seen = await manager.preview(two.salesOrderId, edit, MASTER, tx);
      expect(seen.allowed).toBe(true);
      const before = (await liveBoxesOfOrder(tx, two.salesOrderId)).length;
      await tx
        .update(wmsTables.fulfillmentOrders)
        .set({ shipHoldUntil: new Date('9999-12-31T00:00:00Z') })
        .where(eq(wmsTables.fulfillmentOrders.salesOrderId, two.salesOrderId));

      await expect(
        manager.apply(
          { salesOrderId: two.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
          'k-dd-held-rollback',
          MASTER,
        ),
      ).rejects.toBeInstanceOf(DirectDeliveryNotEligibleError);
      expect((await liveBoxesOfOrder(tx, two.salesOrderId)).length).toBe(before);
      expect(await splitOps(tx, 'k-dd-held-rollback')).toHaveLength(0);
      expect(await amendmentsOf(tx, two.salesOrderId)).toHaveLength(0);
    });
  });

  it('replays the same response for the same idempotency key', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const world = await seedWorld(tx, 10);
      const two = await seedTwoLineBox(tx, wired, world);
      const supplierId = await seedSupplier(tx, two.skuB);
      const chosen = two.lines.find((l) => l.skuId === two.skuB);
      if (!chosen) throw new Error('seed: line of sku B missing');
      const edit = {
        kind: 'direct_delivery' as const,
        shipmentId: two.shipmentId,
        supplierId,
        moves: [{ shipmentLineId: chosen.id, qty: chosen.qty }],
      };
      const seen = await manager.preview(two.salesOrderId, edit, MASTER, tx);
      const body = { salesOrderId: two.salesOrderId, edit, previewToken: seen.token as string, ...REASON };
      const first = await manager.apply(body, 'k-dd-replay', MASTER, tx);
      const second = await manager.apply(body, 'k-dd-replay', MASTER, tx);
      expect(second.amendmentId).toBe(first.amendmentId);
      const boxes = await liveBoxesOfOrder(tx, two.salesOrderId);
      expect(boxes.filter((b) => b.supplierId === supplierId && b.status !== 'superseded')).toHaveLength(1);
    });
  });

  it('shows the tracking number the way the kernel normalizes it', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { box, supplierId } = await seedBox(tx, wired);
      const edit = {
        kind: 'direct_delivery' as const,
        shipmentId: box.shipmentId,
        supplierId,
        carrier: 'HANJIN' as const,
        trackingNo: ' ab-12 3 ',
      };
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      expect(seen.allowed).toBe(true);
      expect(seen.effects).toContainEqual({ text: '송장 HANJIN AB123 로 바로 발송합니다', tone: 'neutral' });
    });
  });

  it('refuses a box that only opened for this order and holds none of its lines', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { world, box, supplierId } = await seedBox(tx, wired);
      const mine = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-02T00:00:00Z' });
      await tx
        .update(wmsTables.shipments)
        .set({ openedForFulfillmentOrderId: mine.fulfillmentOrderId })
        .where(eq(wmsTables.shipments.id, box.shipmentId));
      const edit = { kind: 'direct_delivery' as const, shipmentId: box.shipmentId, supplierId };
      const seen = await manager.preview(mine.salesOrderId, edit, MASTER, tx);
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_TARGET_NOT_IN_ORDER');
    });
  });
});
