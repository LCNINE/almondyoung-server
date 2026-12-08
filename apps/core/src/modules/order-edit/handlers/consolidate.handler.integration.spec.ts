import { createCheckpointsForTesting } from '@app/authorization';
import { randomUUID } from 'crypto';
import { eq, sql } from 'drizzle-orm';
import { DbService } from '@app/db';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import {
  CONSOLIDATION_RECIPIENT,
  consolidationBase,
  ConsolidationBase,
  createConsolidationSource,
  inRollbackTx,
  makeConsolidationService,
  makeDb,
  makeDbService,
  pendingConsolidationBlockedByWaybill,
  wireLogistics,
  Wired,
} from '../../fulfillment/services/__support__';
import { canonicalFulfillmentRequestHash } from '../../fulfillment/services/fulfillment-command.service';
import { ConsolidationOptionsReader } from '../../fulfillment/services/consolidation-options.reader';
import { wireOrderEdit } from '../__support__/order-edit-wiring';
import { OrderEditPreviewStaleError } from '../order-edit.errors';
import { OrderEditTargetReader } from '../order-edit-target.reader';
import { ConsolidateEditHandler } from './consolidate.handler';
import { resendOutcome } from '../__support__/resend-outcome';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

const ACTOR = { id: randomUUID(), roles: ['logistics_manager'] };
const CONSOLIDATOR = { id: randomUUID(), roles: ['consolidator'] };
const REASON = { reason: '같은 고객 두 주문을 한 상자로', reasonCode: 'same_address' } as const;

/** 운영처럼 트랜잭션을 여는 dbService — 바깥 롤백 트랜잭션 안의 savepoint */
function savepointDbService(tx: DbTx): DbService<typeof wmsSchema> {
  return {
    db: tx,
    run: <T>(fn: (trx: DbTx) => Promise<T>, provided?: DbTx): Promise<T> =>
      provided ? fn(provided) : tx.transaction((savepoint) => fn(savepoint as unknown as DbTx)),
  } as unknown as DbService<typeof wmsSchema>;
}

describeIfDb('ConsolidateEditHandler', () => {
  jest.setTimeout(60_000);
  const { sql: client, db } = makeDb(DATABASE_URL as string);
  afterAll(async () => {
    await client.end();
  });

  const checkpoints = createCheckpointsForTesting({
    // 커널(첫 부여 역할 표)도 같은 역할로 판정하므로 적용까지 가는 사람은 logistics_manager 다
    logistics_manager: [
      'fulfillment.shipment.consolidate',
      'fulfillment.shipment.reopen',
      'fulfillment.shipment.override_recipient',
    ],
    consolidator: ['fulfillment.shipment.consolidate'],
  });

  function wire(tx: DbTx) {
    const dbService = makeDbService(db);
    const wired: Wired = wireLogistics(dbService, 'v2');
    const spDb = savepointDbService(tx);
    const handler = new ConsolidateEditHandler(
      makeConsolidationService(dbService, wired),
      new ConsolidationOptionsReader(spDb),
      new OrderEditTargetReader(),
    );
    const { manager } = wireOrderEdit(spDb, [handler], checkpoints);
    return { wired, manager };
  }

  async function twoOrders(tx: DbTx, wired: Wired) {
    const base: ConsolidationBase = await consolidationBase(tx);
    const customerId = randomUUID();
    const a = await createConsolidationSource(tx, wired, base, { quantity: 1, customerId });
    const b = await createConsolidationSource(tx, wired, base, { quantity: 1, customerId });
    return { a, b };
  }

  const editOf = (shipmentId: string, withShipmentIds: string[]) => ({
    kind: 'consolidate' as const,
    shipmentId,
    withShipmentIds,
  });

  async function amendmentsOf(tx: DbTx, salesOrderId: string) {
    return tx
      .select()
      .from(wmsTables.salesOrderAmendments)
      .where(eq(wmsTables.salesOrderAmendments.salesOrderId, salesOrderId));
  }

  it('merges B into A and records both orders', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { a, b } = await twoOrders(tx, wired);
      const edit = editOf(a.shipment.id, [b.shipment.id]);
      const seen = await manager.preview(a.salesOrderId, edit, ACTOR, tx);
      expect(seen.allowed).toBe(true);
      expect(seen.effects[0].text).toContain('상자 2개를 하나로 합칩니다');
      const applied = await manager.apply(
        { salesOrderId: a.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-consolidate-1',
        ACTOR,
        tx,
      );
      expect(applied.relatedAmendmentIds).toHaveLength(1);
      const rowsA = await amendmentsOf(tx, a.salesOrderId);
      const rowsB = await amendmentsOf(tx, b.salesOrderId);
      expect(rowsA).toHaveLength(1);
      expect(rowsB).toHaveLength(1);
      const deltaA = (
        rowsA[0].deltas as Array<{ type: string; operationStatus: string; targetShipmentId: string | null }>
      )[0];
      expect(deltaA.type).toBe('shipment_consolidation');
      expect(deltaA.operationStatus).toBe('completed');
      expect(deltaA.targetShipmentId).toEqual(expect.any(String));
      expect((rowsB[0].deltas as unknown[])[0]).toEqual((rowsA[0].deltas as unknown[])[0]);

      // 응답을 잃고 새 키로 같은 본문·같은 토큰을 다시 보내도 두 번 적용되지 않는다
      expect(
        await resendOutcome(() =>
          manager.apply(
            { salesOrderId: a.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
            `k-resend-${randomUUID()}`,
            ACTOR,
            tx,
          ),
        ),
      ).toBe('ORDER_EDIT_BOX_NOT_DRAFT');
    });
  });

  it('refuses a box with a different address', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { a, b } = await twoOrders(tx, wired);
      await tx
        .update(wmsTables.shipments)
        .set({ recipientSnapshot: { ...CONSOLIDATION_RECIPIENT, roadAddress: 'Busan other road 9' } })
        .where(eq(wmsTables.shipments.id, b.shipment.id));
      const seen = await manager.preview(a.salesOrderId, editOf(a.shipment.id, [b.shipment.id]), ACTOR, tx);
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_BLOCKED');
      expect(seen.refusal?.message).toContain('주소');
    });
  });

  it('previews a deferred merge when a box has a waybill', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { a, b } = await twoOrders(tx, wired);
      await tx.update(wmsTables.shipments).set({ status: 'planned' }).where(eq(wmsTables.shipments.id, b.shipment.id));
      await tx.insert(wmsTables.waybills).values({
        shipmentId: b.shipment.id,
        source: 'manual',
        carrier: 'HANJIN',
        status: 'registered',
        trackingNo: `consolidate-edit-${randomUUID()}`,
        manifestVersion: b.shipment.manifestVersion,
        recipientHash: canonicalFulfillmentRequestHash(b.shipment.recipientSnapshot),
      });
      const edit = editOf(a.shipment.id, [b.shipment.id]);
      const seen = await manager.preview(a.salesOrderId, edit, ACTOR, tx);
      expect(seen.allowed).toBe(true);
      expect(seen.effects).toContainEqual({
        text: '송장 무효·작업 제외가 끝난 뒤 합쳐집니다(미뤄 둠)',
        tone: 'loss',
      });
      await manager.apply(
        { salesOrderId: a.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-consolidate-pending',
        ACTOR,
        tx,
      );
      for (const id of [a.salesOrderId, b.salesOrderId]) {
        const rows = await amendmentsOf(tx, id);
        expect(rows).toHaveLength(1);
        expect((rows[0].deltas as unknown[])[0]).toMatchObject({ operationStatus: 'pending', targetShipmentId: null });
      }
    });
  });

  it('refuses a deferred merge without reopen in preview', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { a, b } = await twoOrders(tx, wired);
      await tx.update(wmsTables.shipments).set({ status: 'planned' }).where(eq(wmsTables.shipments.id, b.shipment.id));
      await tx.insert(wmsTables.waybills).values({
        shipmentId: b.shipment.id,
        source: 'manual',
        carrier: 'HANJIN',
        status: 'registered',
        trackingNo: `consolidate-edit-${randomUUID()}`,
        manifestVersion: b.shipment.manifestVersion,
        recipientHash: canonicalFulfillmentRequestHash(b.shipment.recipientSnapshot),
      });
      const seen = await manager.preview(a.salesOrderId, editOf(a.shipment.id, [b.shipment.id]), CONSOLIDATOR, tx);
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_NOT_PERMITTED');
      expect(seen.refusal?.message).toContain('출고 재개방');
    });
  });

  it('needs override_recipient to merge a box whose address was changed', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { a, b } = await twoOrders(tx, wired);
      const changed = { ...CONSOLIDATION_RECIPIENT, roadAddress: 'Busan changed road 7' };
      for (const id of [a.shipment.id, b.shipment.id]) {
        await tx.update(wmsTables.shipments).set({ recipientSnapshot: changed }).where(eq(wmsTables.shipments.id, id));
      }
      const edit = editOf(a.shipment.id, [b.shipment.id]);

      const refused = await manager.preview(a.salesOrderId, edit, CONSOLIDATOR, tx);
      expect(refused.allowed).toBe(false);
      expect(refused.refusal?.code).toBe('ORDER_EDIT_NOT_PERMITTED');
      expect(refused.refusal?.message).toContain('수취 정보 변경 확정');

      const seen = await manager.preview(a.salesOrderId, edit, ACTOR, tx);
      expect(seen.allowed).toBe(true);
      await expect(
        manager.apply(
          { salesOrderId: a.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
          'k-consolidate-override',
          CONSOLIDATOR,
          tx,
        ),
      ).rejects.toThrow('수취 정보 변경 확정');
      const applied = await manager.apply(
        { salesOrderId: a.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-consolidate-override-ok',
        ACTOR,
        tx,
      );
      expect(applied.amendmentId).toEqual(expect.any(String));
    });
  });

  it('is stale when a box changed after preview', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { a, b } = await twoOrders(tx, wired);
      const edit = editOf(a.shipment.id, [b.shipment.id]);
      const seen = await manager.preview(a.salesOrderId, edit, ACTOR, tx);
      await tx
        .update(wmsTables.shipments)
        .set({ manifestVersion: sql`${wmsTables.shipments.manifestVersion} + 1` })
        .where(eq(wmsTables.shipments.id, b.shipment.id));
      await expect(
        manager.apply(
          { salesOrderId: a.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
          'k-consolidate-stale',
          ACTOR,
          tx,
        ),
      ).rejects.toBeInstanceOf(OrderEditPreviewStaleError);
    });
  });

  it('refuses its own box in the chosen list', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { a, b } = await twoOrders(tx, wired);
      const seen = await manager.preview(
        a.salesOrderId,
        editOf(a.shipment.id, [b.shipment.id, a.shipment.id]),
        ACTOR,
        tx,
      );
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_BLOCKED');
    });
  });

  it('refuses a box that is already the source of a deferred merge', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const pending = await pendingConsolidationBlockedByWaybill(
        tx,
        wired,
        makeConsolidationService(makeDbService(db), wired),
      );
      const seen = await manager.preview(
        pending.first.salesOrderId,
        editOf(pending.first.shipment.id, [pending.second.shipment.id]),
        ACTOR,
        tx,
      );
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_BOX_IN_WORK');
      expect(seen.refusal?.message).toContain('이미 합치기를 기다리는 상자');
    });
  });

  it('refuses an entry box that already shipped', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { a, b } = await twoOrders(tx, wired);
      await tx.update(wmsTables.shipments).set({ status: 'shipped' }).where(eq(wmsTables.shipments.id, a.shipment.id));
      const seen = await manager.preview(a.salesOrderId, editOf(a.shipment.id, [b.shipment.id]), ACTOR, tx);
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_BOX_NOT_DRAFT');
    });
  });

  it('refuses an entry box that is a supplier box', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { a, b } = await twoOrders(tx, wired);
      const [supplier] = await tx
        .insert(wmsTables.suppliers)
        .values({ name: `it-consolidate-${randomUUID().slice(0, 8)}` })
        .returning({ id: wmsTables.suppliers.id });
      const supplierId = supplier.id;
      await tx
        .update(wmsTables.shipments)
        .set({ supplierId, warehouseId: null })
        .where(eq(wmsTables.shipments.id, a.shipment.id));
      const seen = await manager.preview(a.salesOrderId, editOf(a.shipment.id, [b.shipment.id]), ACTOR, tx);
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_BLOCKED');
    });
  });
});
