import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { and, eq, ne } from 'drizzle-orm';
import { DbService } from '@app/db';
import { createCheckpointsForTesting } from '@app/authorization';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { inRollbackTx, makeDb, makeDbService, wireLogistics, Wired } from '../../fulfillment/services/__support__';
import { assembleBoxWithdrawal } from '../../fulfillment/services/__support__/box-withdrawal-wiring';
import {
  canonicalFulfillmentRequestHash,
  FulfillmentCommandService,
} from '../../fulfillment/services/fulfillment-command.service';
import { FulfillmentInvariantService } from '../../fulfillment/services/fulfillment-invariant.service';
import { FulfillmentWorkflowGate } from '../../fulfillment/services/fulfillment-workflow-gate.service';
import { ShipmentPlanningService } from '../../fulfillment/services/shipment-planning.service';
import { addOrder, addStock, Box, seedWorld } from '../../fulfillment/stock-allocation/__support__/allocation-world';
import { wireOrderEdit } from '../__support__/order-edit-wiring';
import { OrderEditPreviewStaleError, OrderEditRefusedError } from '../order-edit.errors';
import { OrderEditTargetReader } from '../order-edit-target.reader';
import { SplitUnreservedEditHandler } from './split-unreserved.handler';
import { resendOutcome } from '../__support__/resend-outcome';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

const MASTER = { id: randomUUID(), roles: ['master'] };
const REASON = { reason: '있는 것부터 보냄', reasonCode: 'ship_available_first' } as const;

/** 운영처럼 트랜잭션을 여는 dbService — 바깥 롤백 트랜잭션 안의 savepoint */
function savepointDbService(tx: DbTx): DbService<typeof wmsSchema> {
  return {
    db: tx,
    run: <T>(fn: (trx: DbTx) => Promise<T>, provided?: DbTx): Promise<T> =>
      provided ? fn(provided) : tx.transaction((savepoint) => fn(savepoint as unknown as DbTx)),
  } as unknown as DbService<typeof wmsSchema>;
}

describeIfDb('SplitUnreservedEditHandler', () => {
  jest.setTimeout(60_000);
  const { sql: client, db } = makeDb(DATABASE_URL as string);
  afterAll(async () => {
    await client.end();
  });

  const checkpoints = createCheckpointsForTesting({ master: ['fulfillment.warehouse.operate'] });

  function wire(tx: DbTx) {
    const dbService = makeDbService(db);
    const wired: Wired = wireLogistics(dbService, 'v2');
    const planning = new ShipmentPlanningService(
      dbService,
      new FulfillmentCommandService(dbService),
      wired.shipmentReservations,
      new FulfillmentInvariantService(),
      new AuditService(dbService),
      new FulfillmentWorkflowGate(new ConfigService({ FULFILLMENT_WORKFLOW_MODE: 'v2' })),
      assembleBoxWithdrawal(dbService),
      createCheckpointsForTesting(),
      wired.allocationSettler,
    );
    const handler = new SplitUnreservedEditHandler(planning, new OrderEditTargetReader());
    const { manager } = wireOrderEdit(savepointDbService(tx), [handler], checkpoints);
    return { wired, manager };
  }

  async function linesOf(tx: DbTx, shipmentId: string) {
    return tx
      .select({ qty: wmsTables.shipmentLines.qty, reservedQty: wmsTables.shipmentLines.reservedQty })
      .from(wmsTables.shipmentLines)
      .where(eq(wmsTables.shipmentLines.shipmentId, shipmentId));
  }

  async function amendmentsOf(tx: DbTx, salesOrderId: string) {
    return tx
      .select()
      .from(wmsTables.salesOrderAmendments)
      .where(eq(wmsTables.salesOrderAmendments.salesOrderId, salesOrderId));
  }

  async function seedBox(tx: DbTx, wired: Wired, onHand: number, qty: number) {
    const world = await seedWorld(tx, onHand);
    const box = await addOrder(tx, wired, world, { qty, discoveredAt: '2026-01-01T00:00:00Z' });
    return { world, box };
  }

  const editOf = (box: Box) => ({ kind: 'split_unreserved' as const, shipmentId: box.shipmentId });

  it('splits the missing two into a new box', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { world, box } = await seedBox(tx, wired, 1, 3);
      const edit = editOf(box);
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      expect(seen.allowed).toBe(true);
      expect(seen.effects.map((e) => e.tone).sort()).toEqual(['gain', 'neutral']);
      expect(seen.effects.find((e) => e.tone === 'gain')?.text).toMatch(/^먼저 보냄: .+ 1개$/);
      expect(seen.effects.find((e) => e.tone === 'neutral')?.text).toMatch(/^나중에 따로: .+ 2개$/);

      await manager.apply(
        { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-split-1',
        MASTER,
        tx,
      );

      expect(await linesOf(tx, box.shipmentId)).toEqual([{ qty: 1, reservedQty: 1 }]);
      const [other] = await tx
        .select({ id: wmsTables.shipments.id })
        .from(wmsTables.shipments)
        .innerJoin(wmsTables.shipmentLines, eq(wmsTables.shipmentLines.shipmentId, wmsTables.shipments.id))
        .where(and(ne(wmsTables.shipments.id, box.shipmentId), eq(wmsTables.shipmentLines.skuId, world.skuId)));
      expect(await linesOf(tx, other.id)).toEqual([{ qty: 2, reservedQty: 0 }]);

      const rows = await amendmentsOf(tx, box.salesOrderId);
      expect(rows).toHaveLength(1);
      const deltas = rows[0].deltas as Array<{
        type: string;
        sourceShipmentId: string;
        targetShipmentId: string;
        operationId: string;
        moved: { skuId: string; qty: number }[];
      }>;
      expect(deltas[0]).toMatchObject({
        type: 'shipment_split_unreserved',
        sourceShipmentId: box.shipmentId,
        targetShipmentId: other.id,
        moved: [{ skuId: world.skuId, qty: 2 }],
      });
      const links = await tx
        .select()
        .from(wmsTables.businessLinks)
        .where(eq(wmsTables.businessLinks.sourceId, rows[0].id));
      expect(links).toEqual([
        expect.objectContaining({
          targetType: 'shipment_operation',
          targetId: deltas[0].operationId,
          relationName: 'applied_by',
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
      ).toBe('ORDER_EDIT_NOTHING_TO_CHANGE');
    });
  });

  it('refuses a box with an active waybill in preview', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { box } = await seedBox(tx, wired, 1, 3);
      const [shipment] = await tx.select().from(wmsTables.shipments).where(eq(wmsTables.shipments.id, box.shipmentId));
      await tx.insert(wmsTables.waybills).values({
        shipmentId: box.shipmentId,
        source: 'manual',
        carrier: 'HANJIN',
        status: 'registered',
        trackingNo: `split-tracking-${randomUUID()}`,
        manifestVersion: shipment.manifestVersion,
        recipientHash: canonicalFulfillmentRequestHash(shipment.recipientSnapshot),
      });
      const seen = await manager.preview(box.salesOrderId, editOf(box), MASTER, tx);
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_BOX_IN_WORK');
    });
  });

  it('applies a customer-request reason code with a request channel', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { box } = await seedBox(tx, wired, 1, 3);
      const edit = editOf(box);
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      await manager.apply(
        {
          salesOrderId: box.salesOrderId,
          edit,
          previewToken: seen.token as string,
          reason: '고객이 먼저 보내 달라고 함',
          reasonCode: 'customer_ship_first',
          requestChannel: 'kakao',
        },
        'k-split-cu',
        MASTER,
        tx,
      );
      expect(await linesOf(tx, box.shipmentId)).toEqual([{ qty: 1, reservedQty: 1 }]);
    });
  });

  it('refuses when everything is reserved', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { box } = await seedBox(tx, wired, 3, 3);
      const seen = await manager.preview(box.salesOrderId, editOf(box), MASTER, tx);
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_NOTHING_TO_CHANGE');
      expect(seen.refusal?.message).toBe('모자란 상품이 없습니다');
    });
  });

  it('refuses when nothing is reserved at all', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { box } = await seedBox(tx, wired, 0, 3);
      const seen = await manager.preview(box.salesOrderId, editOf(box), MASTER, tx);
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_NOTHING_TO_CHANGE');
      expect(seen.refusal?.message).toBe('있는 것이 없어 먼저 보낼 수 없습니다');
    });
  });

  it('is stale when stock arrives after preview', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { world, box } = await seedBox(tx, wired, 1, 3);
      const edit = editOf(box);
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      await addStock(tx, world, 1);
      // 재고가 늘면 맞추기가 돌아 예약이 오른다 — 지문의 reservationVersion 이 바뀐다
      await wired.allocationSettler.settle([world], { kind: 'bulk', runId: 'split-unreserved-spec' }, tx);
      await expect(
        manager.apply(
          { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
          'k-split-2',
          MASTER,
          tx,
        ),
      ).rejects.toBeInstanceOf(OrderEditPreviewStaleError);
      // 상자는 나뉘지 않았다 — 맞추기만 반영돼 예약 2
      expect(await linesOf(tx, box.shipmentId)).toEqual([{ qty: 3, reservedQty: 2 }]);
      expect(await amendmentsOf(tx, box.salesOrderId)).toHaveLength(0);
    });
  });

  it('refuses at apply when stock arrives for everything after preview', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { world, box } = await seedBox(tx, wired, 1, 3);
      const edit = editOf(box);
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      await addStock(tx, world, 2);
      // 재고가 늘면 맞추기가 돌아 예약이 오른다 — 지문의 reservationVersion 이 바뀐다
      await wired.allocationSettler.settle([world], { kind: 'bulk', runId: 'split-unreserved-spec' }, tx);
      await expect(
        manager.apply(
          { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
          'k-split-3',
          MASTER,
          tx,
        ),
      ).rejects.toBeInstanceOf(OrderEditRefusedError);
      expect(await linesOf(tx, box.shipmentId)).toEqual([{ qty: 3, reservedQty: 3 }]);
    });
  });

  it('refuses a box of another order', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { world, box: mine } = await seedBox(tx, wired, 1, 3);
      const other = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-02T00:00:00Z' });
      const seen = await manager.preview(mine.salesOrderId, editOf(other), MASTER, tx);
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_TARGET_NOT_IN_ORDER');
    });
  });

  it('refuses to apply a box of another order and writes nothing', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { world, box: mine } = await seedBox(tx, wired, 1, 3);
      const other = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-02T00:00:00Z' });
      const own = await manager.preview(mine.salesOrderId, editOf(mine), MASTER, tx);
      const before = await linesOf(tx, other.shipmentId);
      const error = await manager
        .apply(
          { salesOrderId: mine.salesOrderId, edit: editOf(other), previewToken: own.token as string, ...REASON },
          'k-split-foreign',
          MASTER,
          tx,
        )
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(OrderEditRefusedError);
      expect((error as OrderEditRefusedError).getErrorCode()).toBe('ORDER_EDIT_TARGET_NOT_IN_ORDER');
      for (const order of [mine, other]) {
        expect(await amendmentsOf(tx, order.salesOrderId)).toHaveLength(0);
      }
      expect(await linesOf(tx, other.shipmentId)).toEqual(before);
    });
  });
});
