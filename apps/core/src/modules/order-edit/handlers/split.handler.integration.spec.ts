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
import { addOrder, Box, seedWorld } from '../../fulfillment/stock-allocation/__support__/allocation-world';
import { wireOrderEdit } from '../__support__/order-edit-wiring';
import { OrderEditPreviewStaleError } from '../order-edit.errors';
import { OrderEditTargetReader } from '../order-edit-target.reader';
import { SplitEditHandler } from './split.handler';
import { resendOutcome } from '../__support__/resend-outcome';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

const MASTER = { id: randomUUID(), roles: ['master'] };
const REASON = { reason: '나눠 보냄' } as const;

/** 운영처럼 트랜잭션을 여는 dbService — 바깥 롤백 트랜잭션 안의 savepoint */
function savepointDbService(tx: DbTx): DbService<typeof wmsSchema> {
  return {
    db: tx,
    run: <T>(fn: (trx: DbTx) => Promise<T>, provided?: DbTx): Promise<T> =>
      provided ? fn(provided) : tx.transaction((savepoint) => fn(savepoint as unknown as DbTx)),
  } as unknown as DbService<typeof wmsSchema>;
}

describeIfDb('SplitEditHandler', () => {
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
    const handler = new SplitEditHandler(planning, new OrderEditTargetReader());
    const { manager } = wireOrderEdit(savepointDbService(tx), [handler], checkpoints);
    return { wired, manager, planning };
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

  const editOf = (box: Box, qty: number, extra: { newBoxFillsFirst?: boolean } = {}) => ({
    kind: 'split' as const,
    shipmentId: box.shipmentId,
    moves: [{ shipmentLineId: box.lineId, qty }],
    ...extra,
  });

  async function qtyOf(tx: DbTx, lineId: string) {
    const [row] = await tx
      .select({ qty: wmsTables.shipmentLines.qty })
      .from(wmsTables.shipmentLines)
      .where(eq(wmsTables.shipmentLines.id, lineId));
    return row.qty;
  }

  async function otherBox(tx: DbTx, box: Box, skuId: string) {
    const [other] = await tx
      .select({ id: wmsTables.shipments.id, qty: wmsTables.shipmentLines.qty })
      .from(wmsTables.shipments)
      .innerJoin(wmsTables.shipmentLines, eq(wmsTables.shipmentLines.shipmentId, wmsTables.shipments.id))
      .where(and(ne(wmsTables.shipments.id, box.shipmentId), eq(wmsTables.shipmentLines.skuId, skuId)));
    return other;
  }

  it('moves two of three into a new box', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { world, box } = await seedBox(tx, wired, 3, 3);
      const edit = editOf(box, 2);
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      expect(seen.allowed).toBe(true);
      expect(seen.effects.map((e) => e.text)).toEqual([
        expect.stringMatching(/^새 상자로: .+ 2개$/),
        expect.stringMatching(/^남는 상자: .+ 1개$/),
      ]);
      await manager.apply(
        { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-split-1',
        MASTER,
        tx,
      );
      expect(await qtyOf(tx, box.lineId)).toBe(1);
      const other = await otherBox(tx, box, world.skuId);
      expect(other.qty).toBe(2);

      const rows = await amendmentsOf(tx, box.salesOrderId);
      expect(rows).toHaveLength(1);
      const deltas = rows[0].deltas as Array<{ type: string; operationId: string }>;
      expect(deltas[0]).toMatchObject({
        type: 'shipment_split',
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
      ).toBe('ORDER_EDIT_BLOCKED');
    });
  });

  it('is stale when a move that still fits is sent again under a new key', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { box } = await seedBox(tx, wired, 3, 3);
      const edit = editOf(box, 1);
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      const input = { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...REASON };
      await manager.apply(input, 'k-split-first', MASTER, tx);
      expect(await qtyOf(tx, box.lineId)).toBe(2);

      // 남은 2개에서 1개를 또 옮길 수는 있다 — 거절이 아니라 낡은 미리보기로 막힌다
      expect(await resendOutcome(() => manager.apply(input, `k-resend-${randomUUID()}`, MASTER, tx))).toBe(
        'ORDER_EDIT_PREVIEW_STALE',
      );
      expect(await qtyOf(tx, box.lineId)).toBe(2);
    });
  });

  it('refuses moving a line of another order', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { world, box } = await seedBox(tx, wired, 4, 3);
      const foreign = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-02T00:00:00Z' });
      await tx
        .update(wmsTables.shipmentLines)
        .set({ shipmentId: box.shipmentId })
        .where(eq(wmsTables.shipmentLines.id, foreign.lineId));
      const seen = await manager.preview(
        box.salesOrderId,
        { kind: 'split', shipmentId: box.shipmentId, moves: [{ shipmentLineId: foreign.lineId, qty: 1 }] },
        MASTER,
        tx,
      );
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_TARGET_NOT_IN_ORDER');
    });
  });

  it('refuses a box with an active waybill in preview', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { box } = await seedBox(tx, wired, 3, 3);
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
      const seen = await manager.preview(box.salesOrderId, editOf(box, 1), MASTER, tx);
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_BOX_IN_WORK');
    });
  });

  it('is stale when the line changed after preview', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager, planning } = wire(tx);
      const { box } = await seedBox(tx, wired, 3, 3);
      const edit = editOf(box, 1);
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      const [version] = await new OrderEditTargetReader().shipmentVersions(tx, [box.shipmentId]);
      const [line] = await new OrderEditTargetReader().linesOfShipment(tx, box.shipmentId);
      await planning.split(
        box.shipmentId,
        {
          reason: '먼저 나눔',
          expectedManifestVersion: version.manifestVersion,
          moves: [{ shipmentLineId: line.id, expectedLineVersion: line.lineVersion, qty: 1 }],
        },
        'k-kernel-direct',
        MASTER,
        tx,
      );
      await expect(
        manager.apply(
          { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
          'k-split-stale',
          MASTER,
          tx,
        ),
      ).rejects.toBeInstanceOf(OrderEditPreviewStaleError);
      expect(await amendmentsOf(tx, box.salesOrderId)).toHaveLength(0);
    });
  });

  it('passes a customer reason through to the kernel', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { box } = await seedBox(tx, wired, 3, 3);
      const edit = editOf(box, 1);
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      await manager.apply(
        {
          salesOrderId: box.salesOrderId,
          edit,
          previewToken: seen.token as string,
          reason: '고객이 먼저 보내 달라고 함',
          reasonCode: 'customer_ship_first',
          requestChannel: 'phone',
        },
        'k-split-cu',
        MASTER,
        tx,
      );
      const [amendment] = await amendmentsOf(tx, box.salesOrderId);
      const [delta] = amendment.deltas as Array<{ operationId: string }>;
      const [op] = await tx
        .select({
          reasonCode: wmsTables.shipmentOperations.reasonCode,
          channel: wmsTables.shipmentOperations.requestChannel,
        })
        .from(wmsTables.shipmentOperations)
        .where(eq(wmsTables.shipmentOperations.id, delta.operationId));
      expect(op).toEqual({ reasonCode: 'customer_ship_first', channel: 'phone' });
    });
  });
});
