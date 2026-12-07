import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { eq, sql } from 'drizzle-orm';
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
import { RecipientEditHandler } from './recipient.handler';
import { resendOutcome } from '../__support__/resend-outcome';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

const MASTER = { id: randomUUID(), roles: ['master'] };
const REASON = { reason: '고객이 주소를 바꿔 달라고 함', reasonCode: 'address_correction' } as const;

const ADDRESS_A = {
  recipientName: '김가나',
  phone: '010-1111-2222',
  postalCode: '04524',
  roadAddress: '서울 중구 세종대로 110',
  detailAddress: '1층',
};
const ADDRESS_B = { ...ADDRESS_A, phone: '010-9999-8888' };
const ADDRESS_C = { ...ADDRESS_A, detailAddress: '3층' };

/** 운영처럼 트랜잭션을 여는 dbService — 바깥 롤백 트랜잭션 안의 savepoint */
function savepointDbService(tx: DbTx): DbService<typeof wmsSchema> {
  return {
    db: tx,
    run: <T>(fn: (trx: DbTx) => Promise<T>, provided?: DbTx): Promise<T> =>
      provided ? fn(provided) : tx.transaction((savepoint) => fn(savepoint as unknown as DbTx)),
  } as unknown as DbService<typeof wmsSchema>;
}

describeIfDb('RecipientEditHandler', () => {
  jest.setTimeout(60_000);
  const { sql: client, db } = makeDb(DATABASE_URL as string);
  afterAll(async () => {
    await client.end();
  });

  const checkpoints = createCheckpointsForTesting({ master: ['fulfillment.shipment.override_recipient'] });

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
    const handler = new RecipientEditHandler(planning, new OrderEditTargetReader());
    const { manager } = wireOrderEdit(savepointDbService(tx), [handler], checkpoints);
    return { wired, manager, planning };
  }

  async function seedBox(tx: DbTx, wired: Wired): Promise<Box> {
    const world = await seedWorld(tx, 5);
    return seedBoxIn(tx, wired, world);
  }

  async function seedBoxIn(tx: DbTx, wired: Wired, world: Awaited<ReturnType<typeof seedWorld>>): Promise<Box> {
    const box = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-01T00:00:00Z' });
    await tx
      .update(wmsTables.shipments)
      .set({ recipientSnapshot: ADDRESS_A })
      .where(eq(wmsTables.shipments.id, box.shipmentId));
    return box;
  }

  /** 같은 주문의 줄 하나를 입점사에 넘긴 상자로 둔다 — 이 상자의 배송지는 우리가 바꾸지 못한다 */
  async function addHandedOffBox(tx: DbTx, box: Box): Promise<string> {
    const [line] = await tx
      .select({
        itemId: wmsTables.shipmentLines.fulfillmentOrderItemId,
        skuId: wmsTables.shipmentLines.skuId,
      })
      .from(wmsTables.shipmentLines)
      .where(eq(wmsTables.shipmentLines.id, box.lineId));
    const [supplier] = await tx
      .insert(wmsTables.suppliers)
      .values({ name: `it-recipient-${randomUUID().slice(0, 8)}` })
      .returning({ id: wmsTables.suppliers.id });
    const [handoff] = await tx
      .insert(wmsTables.supplierHandoffs)
      .values({ supplierId: supplier.id, createdBy: 'it' })
      .returning({ id: wmsTables.supplierHandoffs.id });
    const [supplierBox] = await tx
      .insert(wmsTables.shipments)
      .values({
        supplierId: supplier.id,
        supplierHandoffId: handoff.id,
        status: 'draft',
        recipientSnapshot: ADDRESS_A,
      })
      .returning({ id: wmsTables.shipments.id });
    await tx
      .insert(wmsTables.shipmentLines)
      .values({ shipmentId: supplierBox.id, fulfillmentOrderItemId: line.itemId, skuId: line.skuId, qty: 1 });
    // 항목 수량 = 상자 줄 합 불변식을 지킨다
    await tx
      .update(wmsTables.fulfillmentOrderItems)
      .set({ qty: sql`${wmsTables.fulfillmentOrderItems.qty} + 1` })
      .where(eq(wmsTables.fulfillmentOrderItems.id, line.itemId));
    return supplierBox.id;
  }

  async function shipmentOf(tx: DbTx, shipmentId: string) {
    const [row] = await tx.select().from(wmsTables.shipments).where(eq(wmsTables.shipments.id, shipmentId));
    return row;
  }

  async function amendmentsOf(tx: DbTx, salesOrderId: string) {
    return tx
      .select()
      .from(wmsTables.salesOrderAmendments)
      .where(eq(wmsTables.salesOrderAmendments.salesOrderId, salesOrderId));
  }

  async function orderAddressOf(tx: DbTx, salesOrderId: string): Promise<unknown> {
    const [row] = await tx
      .select({ address: wmsTables.salesOrders.shippingAddress })
      .from(wmsTables.salesOrders)
      .where(eq(wmsTables.salesOrders.id, salesOrderId));
    return row.address;
  }

  const editOf = (recipientSnapshot?: typeof ADDRESS_A, entrancePassword?: string) => ({
    kind: 'recipient' as const,
    recipientSnapshot,
    entrancePassword,
  });

  it('changes the address of the draft box and records field names only', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const box = await seedBox(tx, wired);
      const edit = editOf(ADDRESS_B);
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      expect(seen.allowed).toBe(true);
      expect(seen.effects[0]).toEqual({ text: '바뀌는 것: 연락처', tone: 'neutral' });
      expect(JSON.stringify(seen)).not.toContain(ADDRESS_B.phone);

      const applied = await manager.apply(
        { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-recipient-1',
        MASTER,
        tx,
      );

      const shipment = await shipmentOf(tx, box.shipmentId);
      expect(shipment.recipientSnapshot).toMatchObject({ phone: ADDRESS_B.phone });
      const rows = await amendmentsOf(tx, box.salesOrderId);
      expect(rows).toHaveLength(1);
      expect(applied.amendmentId).toBe(rows[0].id);
      const deltas = rows[0].deltas as Array<{ type: string; fields: string[]; shipmentIds: string[] }>;
      expect(deltas[0]).toMatchObject({ type: 'recipient', fields: ['phone'], shipmentIds: [box.shipmentId] });
      expect(JSON.stringify(rows[0])).not.toContain(ADDRESS_B.phone);
      expect(JSON.stringify(applied)).not.toContain(ADDRESS_B.phone);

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

  it('changes only the entrance password', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const box = await seedBox(tx, wired);
      const before = await shipmentOf(tx, box.shipmentId);
      const edit = editOf(undefined, '1234#');
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      expect(seen.allowed).toBe(true);
      await manager.apply(
        { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-recipient-pw',
        MASTER,
        tx,
      );
      const rows = await amendmentsOf(tx, box.salesOrderId);
      expect((rows[0].deltas as Array<{ fields: string[] }>)[0].fields).toEqual(['entrancePassword']);
      expect(JSON.stringify(rows[0])).not.toContain('1234#');
      const after = await shipmentOf(tx, box.shipmentId);
      expect(after.manifestVersion).toBe(before.manifestVersion);
      expect(after.entrancePassword).toBe('1234#');
    });
  });

  it('does not reveal a matching password without the edit permission', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const box = await seedBox(tx, wired);
      const stranger = { id: randomUUID(), roles: ['stranger'] };
      const edit = editOf(undefined, '1234#');
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      await manager.apply(
        { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-recipient-pw-set',
        MASTER,
        tx,
      );

      const asked = await manager.preview(box.salesOrderId, edit, stranger, tx);

      expect(asked.allowed).toBe(false);
      expect(asked.refusal?.code).toBe('ORDER_EDIT_NOT_PERMITTED');
    });
  });

  it('refuses when nothing changes', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const box = await seedBox(tx, wired);
      const seen = await manager.preview(box.salesOrderId, editOf(ADDRESS_A), MASTER, tx);
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_NOTHING_TO_CHANGE');
    });
  });

  it('refuses a box that is no longer draft', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const box = await seedBox(tx, wired);
      await tx.update(wmsTables.shipments).set({ status: 'planned' }).where(eq(wmsTables.shipments.id, box.shipmentId));
      const seen = await manager.preview(box.salesOrderId, editOf(ADDRESS_B), MASTER, tx);
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_BOX_NOT_DRAFT');
    });
  });

  it('refuses a box with an active waybill in preview', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const box = await seedBox(tx, wired);
      const shipment = await shipmentOf(tx, box.shipmentId);
      await tx.insert(wmsTables.waybills).values({
        shipmentId: box.shipmentId,
        source: 'manual',
        carrier: 'HANJIN',
        status: 'registered',
        trackingNo: `recipient-tracking-${randomUUID()}`,
        manifestVersion: shipment.manifestVersion,
        recipientHash: canonicalFulfillmentRequestHash(shipment.recipientSnapshot),
      });
      const seen = await manager.preview(box.salesOrderId, editOf(ADDRESS_B), MASTER, tx);
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_BOX_IN_WORK');
    });
  });

  it('refuses when the order has no live box', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const box = await seedBox(tx, wired);
      await tx.update(wmsTables.shipments).set({ status: 'shipped' }).where(eq(wmsTables.shipments.id, box.shipmentId));
      const seen = await manager.preview(box.salesOrderId, editOf(ADDRESS_B), MASTER, tx);
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_BLOCKED');
    });
  });

  it('records every order of a consolidated box', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const world = await seedWorld(tx, 5);
      const mine = await seedBoxIn(tx, wired, world);
      const other = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-02T00:00:00Z' });
      await tx
        .update(wmsTables.shipmentLines)
        .set({ shipmentId: mine.shipmentId })
        .where(eq(wmsTables.shipmentLines.id, other.lineId));
      const edit = editOf(ADDRESS_B);
      const seen = await manager.preview(mine.salesOrderId, edit, MASTER, tx);
      expect(seen.allowed).toBe(true);
      expect(seen.effects).toContainEqual({ text: '함께 담긴 다른 주문 1건의 배송지도 바뀝니다', tone: 'loss' });
      const applied = await manager.apply(
        { salesOrderId: mine.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-recipient-consolidated',
        MASTER,
        tx,
      );
      expect(applied.relatedAmendmentIds).toHaveLength(1);
      expect(await amendmentsOf(tx, mine.salesOrderId)).toHaveLength(1);
      const otherRows = await amendmentsOf(tx, other.salesOrderId);
      expect(otherRows).toHaveLength(1);
      expect(otherRows[0].id).toBe(applied.relatedAmendmentIds[0]);
    });
  });

  it('is stale when the box changed after preview', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager, planning } = wire(tx);
      const box = await seedBox(tx, wired);
      const edit = editOf(ADDRESS_B);
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      const shipment = await shipmentOf(tx, box.shipmentId);
      await planning.reviseRecipient(
        box.shipmentId,
        { ...REASON, expectedManifestVersion: shipment.manifestVersion, recipientSnapshot: ADDRESS_C },
        'k-recipient-direct',
        MASTER,
        tx,
      );
      await expect(
        manager.apply(
          { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
          'k-recipient-stale',
          MASTER,
          tx,
        ),
      ).rejects.toBeInstanceOf(OrderEditPreviewStaleError);
      expect(await amendmentsOf(tx, box.salesOrderId)).toHaveLength(0);
    });
  });

  async function addPrint(tx: DbTx, salesOrderId: string, status: string) {
    const [line] = await tx
      .select({ id: wmsTables.salesOrderLines.id })
      .from(wmsTables.salesOrderLines)
      .where(eq(wmsTables.salesOrderLines.salesOrderId, salesOrderId));
    await tx.insert(wmsTables.printOrders).values({
      salesOrderId,
      salesOrderLineId: line.id,
      status: status as 'pending',
      printFileId: randomUUID(),
    });
  }

  it('warns that print goes to the old address', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const box = await seedBox(tx, wired);
      await addPrint(tx, box.salesOrderId, 'cancelled');
      const none = await manager.preview(box.salesOrderId, editOf(ADDRESS_B), MASTER, tx);
      expect(none.effects.some((effect) => effect.text.includes('인쇄물'))).toBe(false);
      // 줄 하나에 인쇄 발주는 하나뿐이다 — 취소 행을 살려 둔다
      await tx
        .update(wmsTables.printOrders)
        .set({ status: 'pending' })
        .where(eq(wmsTables.printOrders.salesOrderId, box.salesOrderId));
      const edit = editOf(ADDRESS_B);
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      expect(seen.allowed).toBe(true);
      expect(seen.effects).toContainEqual({
        text: '인쇄물 1건은 바꾸기 전 주소로 업체에 갑니다. 업체에 직접 알리세요',
        tone: 'loss',
      });
      await manager.apply(
        { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-recipient-print',
        MASTER,
        tx,
      );
    });
  });

  it('leaves the order address untouched', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const box = await seedBox(tx, wired);
      const before = await orderAddressOf(tx, box.salesOrderId);
      const edit = editOf(ADDRESS_B);
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      await manager.apply(
        { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-recipient-order-addr',
        MASTER,
        tx,
      );
      expect(await orderAddressOf(tx, box.salesOrderId)).toEqual(before);
    });
  });

  async function withCustomsCode(tx: DbTx, shipmentId: string) {
    await tx
      .update(wmsTables.shipments)
      .set({ recipientSnapshot: { ...ADDRESS_A, personalCustomsCode: 'P123456789012' } })
      .where(eq(wmsTables.shipments.id, shipmentId));
  }

  it('keeps fields the form never showed and reports only the changed field', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const box = await seedBox(tx, wired);
      await withCustomsCode(tx, box.shipmentId);
      const edit = editOf(ADDRESS_B);
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      expect(seen.effects[0].text).toBe('바뀌는 것: 연락처');
      await manager.apply(
        { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-recipient-customs',
        MASTER,
        tx,
      );
      const shipment = await shipmentOf(tx, box.shipmentId);
      expect(shipment.recipientSnapshot).toMatchObject({
        phone: ADDRESS_B.phone,
        personalCustomsCode: 'P123456789012',
      });
      const rows = await amendmentsOf(tx, box.salesOrderId);
      expect((rows[0].deltas as Array<{ fields: string[] }>)[0].fields).toEqual(['phone']);
    });
  });

  it('refuses when the six fields equal the box even if it holds extra fields', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const box = await seedBox(tx, wired);
      await withCustomsCode(tx, box.shipmentId);
      const seen = await manager.preview(box.salesOrderId, editOf(ADDRESS_A), MASTER, tx);
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_NOTHING_TO_CHANGE');
    });
  });

  it('refuses a request that differs only by surrounding whitespace', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const box = await seedBox(tx, wired);
      const seen = await manager.preview(
        box.salesOrderId,
        editOf({ ...ADDRESS_A, phone: ` ${ADDRESS_A.phone} ` }),
        MASTER,
        tx,
      );
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_NOTHING_TO_CHANGE');
    });
  });

  it('skips boxes handed to a supplier and changes the warehouse box', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const box = await seedBox(tx, wired);
      const supplierBoxId = await addHandedOffBox(tx, box);
      const edit = editOf(ADDRESS_B);
      const seen = await manager.preview(box.salesOrderId, edit, MASTER, tx);
      expect(seen.allowed).toBe(true);
      expect(seen.effects).toContainEqual({
        text: '입점사에 넘긴 상자 1개는 바뀌지 않습니다. 입점사에 직접 알리세요',
        tone: 'loss',
      });
      await manager.apply(
        { salesOrderId: box.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-recipient-handed-off',
        MASTER,
        tx,
      );
      expect((await shipmentOf(tx, box.shipmentId)).recipientSnapshot).toMatchObject({ phone: ADDRESS_B.phone });
      expect((await shipmentOf(tx, supplierBoxId)).recipientSnapshot).toMatchObject({ phone: ADDRESS_A.phone });
    });
  });

  it('refuses when every live box was handed to a supplier', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const box = await seedBox(tx, wired);
      await addHandedOffBox(tx, box);
      await tx.update(wmsTables.shipments).set({ status: 'shipped' }).where(eq(wmsTables.shipments.id, box.shipmentId));
      const seen = await manager.preview(box.salesOrderId, editOf(ADDRESS_B), MASTER, tx);
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_BLOCKED');
      expect(seen.refusal?.message).toContain('입점사');
    });
  });
});
