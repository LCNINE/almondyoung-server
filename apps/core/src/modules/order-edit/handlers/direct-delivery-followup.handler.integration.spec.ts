import { randomUUID } from 'crypto';
import { and, eq, isNotNull, ne } from 'drizzle-orm';
import { DbService } from '@app/db';
import { createCheckpointsForTesting } from '@app/authorization';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { inRollbackTx, makeDb, makeDbService, wireLogistics, Wired } from '../../fulfillment/services/__support__';
import { addOrder, seedWorld, World } from '../../fulfillment/stock-allocation/__support__/allocation-world';
import { wireDirectKernels } from '../__support__/direct-kernel-wiring';
import { wireOrderEdit } from '../__support__/order-edit-wiring';
import { seedSupplier } from '../__support__/supplier-fixture';
import { OrderEditPreviewStaleError, OrderEditRefusedError } from '../order-edit.errors';
import { OrderEditTargetReader } from '../order-edit-target.reader';
import { DirectDeliveryEditHandler } from './direct-delivery.handler';
import { DirectDeliveryDispatchEditHandler, DirectDeliveryReturnEditHandler } from './direct-delivery-followup.handler';
import { resendOutcome } from '../__support__/resend-outcome';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

const MASTER = { id: randomUUID(), roles: ['master'] };
const REASON = { reason: '공급처가 못 보내 창고로', reasonCode: 'out_of_stock_supplier_ships' } as const;
const RETURN_REASON = { reason: '재고가 들어옴', reasonCode: 'stock_arrived' } as const;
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

describeIfDb('DirectDeliveryDispatchEditHandler · DirectDeliveryReturnEditHandler', () => {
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
    const targets = new OrderEditTargetReader();
    const { manager } = wireOrderEdit(
      savepointDbService(tx),
      [
        new DirectDeliveryEditHandler(planning, direct, targets),
        new DirectDeliveryDispatchEditHandler(direct, targets),
        new DirectDeliveryReturnEditHandler(direct, targets),
      ],
      checkpoints,
    );
    return { wired, manager, direct };
  }

  /** 상자째 공급처에 넘긴(송장 없는) 상자까지 — 이 주문의 공급처 상자 id 를 돌려준다 */
  async function seedSupplierBox(tx: DbTx, wired: Wired, manager: ReturnType<typeof wire>['manager']) {
    const world = await seedWorld(tx, 10);
    const box = await addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-01T00:00:00Z' });
    await tx
      .update(wmsTables.shipments)
      .set({ recipientSnapshot: ADDRESS, entrancePassword: '#0000' })
      .where(eq(wmsTables.shipments.id, box.shipmentId));
    // 발송(송장 입력)은 채널 주문 품목 id 가 있는 줄만 싣는다
    await tx
      .update(wmsTables.salesOrderLines)
      .set({ channelOrderItemId: `item-${randomUUID().slice(0, 8)}` })
      .where(eq(wmsTables.salesOrderLines.salesOrderId, box.salesOrderId));
    const supplierId = await seedSupplier(tx, world.skuId);
    const edit = { kind: 'direct_delivery' as const, shipmentId: box.shipmentId, supplierId };
    const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
    await manager.apply(
      { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
      `k-seed-${randomUUID()}`,
      MASTER,
      tx,
    );
    const [supplierBox] = await tx
      .select({ id: wmsTables.shipments.id })
      .from(wmsTables.shipments)
      .where(and(eq(wmsTables.shipments.supplierId, supplierId), ne(wmsTables.shipments.status, 'superseded')));
    return { box, world, supplierId, supplierBoxId: supplierBox.id };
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

  async function activeWaybills(tx: DbTx, shipmentId: string) {
    return tx
      .select()
      .from(wmsTables.waybills)
      .where(and(eq(wmsTables.waybills.shipmentId, shipmentId), ne(wmsTables.waybills.status, 'voided')));
  }

  async function warehouseBoxes(tx: DbTx, salesOrderId: string) {
    return tx
      .selectDistinct({ id: wmsTables.shipments.id, status: wmsTables.shipments.status })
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
      .where(
        and(
          eq(wmsTables.fulfillmentOrders.salesOrderId, salesOrderId),
          eq(wmsTables.shipments.status, 'draft'),
          isNotNull(wmsTables.shipments.warehouseId),
        ),
      );
  }

  const DISPATCH = { carrier: 'HANJIN' as const, trackingNo: 'ab-12 34' };

  it('dispatches the supplier box with a tracking number', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { box, supplierBoxId } = await seedSupplierBox(tx, wired, manager);
      const edit = { kind: 'direct_delivery_dispatch' as const, shipmentId: supplierBoxId, ...DISPATCH };
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      expect(seen.allowed).toBe(true);
      expect(seen.effects).toEqual([{ text: '송장 HANJIN AB1234 로 발송합니다', tone: 'neutral' }]);
      const before = (await amendmentsOf(tx, box.salesOrderId)).length;
      await manager.apply(
        { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-dispatch',
        MASTER,
        tx,
      );
      const waybills = await activeWaybills(tx, supplierBoxId);
      expect(waybills).toHaveLength(1);
      const rows = await amendmentsOf(tx, box.salesOrderId);
      expect(rows).toHaveLength(before + 1);
      const row = rows.find((r) => (r.deltas as Array<{ type: string }>)[0]?.type === 'direct_delivery_dispatch');
      expect(row?.deltas).toEqual([
        {
          type: 'direct_delivery_dispatch',
          shipmentId: supplierBoxId,
          waybillId: waybills[0].id,
          carrier: 'HANJIN',
          trackingNo: 'AB1234',
        },
      ]);
      const links = await tx
        .select()
        .from(wmsTables.businessLinks)
        .where(eq(wmsTables.businessLinks.sourceId, (row as { id: string }).id));
      expect(links).toEqual([expect.objectContaining({ targetType: 'waybill', targetId: waybills[0].id })]);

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

  it('refuses dispatch on a warehouse box', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const world = await seedWorld(tx, 10);
      const box = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-01T00:00:00Z' });
      // 받는 분이 있어야 «공급처 상자가 아님»(not_draft)이 가장 먼저 걸린다 — 없으면 recipient_incomplete 가 앞선다
      await tx
        .update(wmsTables.shipments)
        .set({ recipientSnapshot: ADDRESS, entrancePassword: '#0000' })
        .where(eq(wmsTables.shipments.id, box.shipmentId));
      const seen = await manager.preview(
        box.salesOrderId,
        { kind: 'direct_delivery_dispatch', shipmentId: box.shipmentId, ...DISPATCH },
        MASTER,
        tx,
      );
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_BOX_NOT_DRAFT');
    });
  });

  it('returns the supplier box to the warehouse', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { box, supplierBoxId } = await seedSupplierBox(tx, wired, manager);
      const edit = { kind: 'direct_delivery_return' as const, shipmentId: supplierBoxId };
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      expect(seen.allowed).toBe(true);
      expect(seen.effects.map((e) => e.text)).toContain('창고 출고로 되돌립니다 — 재고를 다시 배정합니다');
      await manager.apply(
        { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...RETURN_REASON },
        'k-return',
        MASTER,
        tx,
      );
      expect((await boxOf(tx, supplierBoxId)).status).toBe('superseded');
      const fresh = await warehouseBoxes(tx, box.salesOrderId);
      expect(fresh).toHaveLength(1);
      expect((await boxOf(tx, fresh[0].id)).supplierId).toBeNull();
      const rows = await amendmentsOf(tx, box.salesOrderId);
      const row = rows.find((r) => (r.deltas as Array<{ type: string }>)[0]?.type === 'direct_delivery_return');
      // 델타 칸의 타입은 jsonb 라 열려 있다 — 칸마다 값과 종류를 직접 본다
      const deltas = row?.deltas as Array<Record<string, unknown>>;
      expect(deltas).toHaveLength(1);
      expect(deltas[0]).toMatchObject({
        type: 'direct_delivery_return',
        previousShipmentId: supplierBoxId,
        shipmentId: fresh[0].id,
      });
      expect(typeof deltas[0].operationId).toBe('string');
      expect(typeof deltas[0].wasHandedOff).toBe('boolean');
      const links = await tx
        .select()
        .from(wmsTables.businessLinks)
        .where(eq(wmsTables.businessLinks.sourceId, (row as { id: string }).id));
      expect(links.map((l) => l.targetType)).toEqual(['shipment_operation']);

      // 응답을 잃고 새 키로 같은 본문·같은 토큰을 다시 보내도 두 번 적용되지 않는다
      expect(
        await resendOutcome(() =>
          manager.apply(
            { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...RETURN_REASON },
            `k-resend-${randomUUID()}`,
            MASTER,
            tx,
          ),
        ),
      ).toBe('ORDER_EDIT_BOX_NOT_DRAFT');
    });
  });

  it('refuses return after dispatch', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager, direct } = wire(tx);
      const { box, supplierBoxId } = await seedSupplierBox(tx, wired, manager);
      const [version] = await tx
        .select({ v: wmsTables.shipments.manifestVersion })
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, supplierBoxId));
      await direct.dispatch(
        supplierBoxId,
        { ...DISPATCH, expectedManifestVersion: version.v },
        'k-kernel-dispatch',
        MASTER,
        tx,
      );
      const before = (await amendmentsOf(tx, box.salesOrderId)).length;
      const seen = await manager.preview(
        box.salesOrderId,
        { kind: 'direct_delivery_return', shipmentId: supplierBoxId },
        MASTER,
        tx,
      );
      expect(seen.allowed).toBe(false);
      // 송장을 넣으면 상자가 draft 를 떠나 shipped 가 된다 → not_draft 가 막는다(active_waybill 까지 가지 않음)
      expect(seen.refusal?.code).toBe('ORDER_EDIT_BOX_NOT_DRAFT');
      expect(await amendmentsOf(tx, box.salesOrderId)).toHaveLength(before);
      expect(await warehouseBoxes(tx, box.salesOrderId)).toHaveLength(0);
    });
  });

  it('is stale when the box changed after preview', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { box, supplierBoxId } = await seedSupplierBox(tx, wired, manager);
      const edit = { kind: 'direct_delivery_return' as const, shipmentId: supplierBoxId };
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      await tx
        .update(wmsTables.shipments)
        .set({ manifestVersion: (await boxOf(tx, supplierBoxId)).manifestVersion + 1 })
        .where(eq(wmsTables.shipments.id, supplierBoxId));
      const before = (await amendmentsOf(tx, box.salesOrderId)).length;
      await expect(
        manager.apply(
          { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...RETURN_REASON },
          'k-return-stale',
          MASTER,
          tx,
        ),
      ).rejects.toBeInstanceOf(OrderEditPreviewStaleError);
      expect(await amendmentsOf(tx, box.salesOrderId)).toHaveLength(before);
      expect(await warehouseBoxes(tx, box.salesOrderId)).toHaveLength(0);
    });
  });

  it('refuses return when a waybill arrived after preview', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager, direct } = wire(tx);
      const { box, supplierBoxId } = await seedSupplierBox(tx, wired, manager);
      const edit = { kind: 'direct_delivery_return' as const, shipmentId: supplierBoxId };
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      expect(seen.allowed).toBe(true);
      const version = (await boxOf(tx, supplierBoxId)).manifestVersion;
      await direct.dispatch(
        supplierBoxId,
        { ...DISPATCH, expectedManifestVersion: version },
        'k-kernel-dispatch-2',
        MASTER,
        tx,
      );
      const before = (await amendmentsOf(tx, box.salesOrderId)).length;
      // 미리본 뒤 송장이 들어와 상자가 shipped 가 됐다 → 적용은 토큰 비교 전에 not_draft 로 거절한다
      const outcome = manager.apply(
        { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...RETURN_REASON },
        'k-return-late',
        MASTER,
        tx,
      );
      await expect(outcome).rejects.toBeInstanceOf(OrderEditRefusedError);
      await outcome.catch((error: OrderEditRefusedError) => {
        expect(error.getErrorCode()).toBe('ORDER_EDIT_BOX_NOT_DRAFT');
      });
      expect(await amendmentsOf(tx, box.salesOrderId)).toHaveLength(before);
      expect(await warehouseBoxes(tx, box.salesOrderId)).toHaveLength(0);
    });
  });

  /** 공급처 상자에 다른 주문의 줄 하나를 얹는다 — 합쳐진 상자를 상자째 넘긴 것과 같은 모양 */
  async function addForeignLine(tx: DbTx, wired: Wired, world: World, supplierBoxId: string) {
    const foreign = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-02T00:00:00Z' });
    await tx
      .update(wmsTables.shipmentLines)
      .set({ shipmentId: supplierBoxId })
      .where(eq(wmsTables.shipmentLines.id, foreign.lineId));
    await tx
      .update(wmsTables.salesOrderLines)
      .set({ channelOrderItemId: `item-${randomUUID().slice(0, 8)}` })
      .where(eq(wmsTables.salesOrderLines.salesOrderId, foreign.salesOrderId));
    return { foreign };
  }

  it('records the dispatch on every order of a multi-order supplier box', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { box, world, supplierBoxId } = await seedSupplierBox(tx, wired, manager);
      const { foreign } = await addForeignLine(tx, wired, world, supplierBoxId);
      const edit = { kind: 'direct_delivery_dispatch' as const, shipmentId: supplierBoxId, ...DISPATCH };
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      expect(seen.allowed).toBe(true);
      expect(seen.effects.map((e) => e.text)).toContain('함께 담긴 다른 주문 1건에도 적용됩니다');
      const before = (await amendmentsOf(tx, foreign.salesOrderId)).length;
      const done = await manager.apply(
        { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-dispatch-multi',
        MASTER,
        tx,
      );
      expect(done.relatedAmendmentIds).toHaveLength(1);
      const mine = (await amendmentsOf(tx, box.salesOrderId)).filter((r) => r.id === done.amendmentId);
      const theirs = (await amendmentsOf(tx, foreign.salesOrderId)).filter((r) => r.id === done.relatedAmendmentIds[0]);
      expect(mine).toHaveLength(1);
      expect(theirs).toHaveLength(1);
      expect((await amendmentsOf(tx, foreign.salesOrderId)).length).toBe(before + 1);
      expect(theirs[0].deltas).toEqual(mine[0].deltas);
    });
  });

  it('records the return on every order of a multi-order supplier box', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { box, world, supplierBoxId } = await seedSupplierBox(tx, wired, manager);
      const { foreign } = await addForeignLine(tx, wired, world, supplierBoxId);
      const edit = { kind: 'direct_delivery_return' as const, shipmentId: supplierBoxId };
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      expect(seen.allowed).toBe(true);
      expect(seen.effects.map((e) => e.text)).toContain('함께 담긴 다른 주문 1건에도 적용됩니다');
      const done = await manager.apply(
        { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...RETURN_REASON },
        'k-return-multi',
        MASTER,
        tx,
      );
      expect(done.relatedAmendmentIds).toHaveLength(1);
      const theirs = (await amendmentsOf(tx, foreign.salesOrderId)).filter((r) => r.id === done.relatedAmendmentIds[0]);
      expect(theirs).toHaveLength(1);
      expect(theirs[0].deltas).toEqual([expect.objectContaining({ type: 'direct_delivery_return' })]);
    });
  });
});
