import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { DbService } from '@app/db';
import { createCheckpointsForTesting } from '@app/authorization';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { inRollbackTx, makeDb, makeDbService, wireLogistics } from '../../fulfillment/services/__support__';
import { wireAllocationTier } from '../../fulfillment/allocation-tier/__support__/allocation-tier-wiring';
import {
  addOrder,
  addStock,
  Box,
  seedWorld,
  World,
} from '../../fulfillment/stock-allocation/__support__/allocation-world';
import { wireOrderEdit } from '../__support__/order-edit-wiring';
import { OrderEditPreviewStaleError, OrderEditRefusedError } from '../order-edit.errors';
import { OrderEditTargetReader } from '../order-edit-target.reader';
import { AllocationTierEditHandler } from './allocation-tier.handler';
import { resendOutcome } from '../__support__/resend-outcome';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

const MASTER = { id: randomUUID(), roles: ['master'] };
const REASON = { reason: '다음 입고 때 먼저', reasonCode: 'promised_next_arrival' } as const;

/** 운영처럼 트랜잭션을 여는 dbService — 바깥 롤백 트랜잭션 안의 savepoint */
function savepointDbService(tx: DbTx): DbService<typeof wmsSchema> {
  return {
    db: tx,
    run: <T>(fn: (trx: DbTx) => Promise<T>, provided?: DbTx): Promise<T> =>
      provided ? fn(provided) : tx.transaction((savepoint) => fn(savepoint as unknown as DbTx)),
  } as unknown as DbService<typeof wmsSchema>;
}

describeIfDb('AllocationTierEditHandler', () => {
  jest.setTimeout(60_000);
  const { sql: client, db } = makeDb(DATABASE_URL as string);
  afterAll(async () => {
    await client.end();
  });

  const checkpoints = createCheckpointsForTesting({ master: ['fulfillment.reservation.transfer'] });

  function wire(tx: DbTx) {
    const dbService = makeDbService(db);
    const wired = wireLogistics(dbService, 'v2');
    const tiers = wireAllocationTier(dbService, wired.allocationSettler, wired.workflowGate);
    const targets = new OrderEditTargetReader();
    const handler = new AllocationTierEditHandler(tiers.reader, tiers.manager, targets);
    const { manager } = wireOrderEdit(savepointDbService(tx), [handler], checkpoints);
    return { wired, manager };
  }

  /** 재고 1. A(먼저 발견)가 쥐고 B 는 0 */
  async function twoOrders(tx: DbTx, wired: ReturnType<typeof wire>['wired']) {
    const world: World = await seedWorld(tx, 1);
    const a = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-01T00:00:00Z' });
    const b = await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-02T00:00:00Z' });
    return { world, a, b };
  }

  async function confirmed(tx: DbTx, box: Box): Promise<number> {
    const rows = await tx
      .select({ quantity: wmsTables.stockReservations.quantity, status: wmsTables.stockReservations.status })
      .from(wmsTables.stockReservations)
      .where(eq(wmsTables.stockReservations.shipmentLineId, box.lineId));
    return rows.filter((r) => r.status === 'confirmed').reduce((sum, r) => sum + r.quantity, 0);
  }

  it('previews B gaining and A losing when B goes priority', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { b } = await twoOrders(tx, wired);
      const seen = await manager.preview(b.salesOrderId, { kind: 'allocation_tier', tier: 'priority' }, MASTER, tx);
      expect(seen.allowed).toBe(true);
      expect(seen.effects.filter((e) => e.tone === 'gain')).toHaveLength(1);
      expect(seen.effects.filter((e) => e.tone === 'loss')).toHaveLength(1);
    });
  });

  it('배정 제외된 항목은 주문 편집 미리보기에서 막고, 적용도 409로 거절하며 표지를 남긴다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { b } = await twoOrders(tx, wired);
      const edit = { kind: 'allocation_tier' as const, tier: 'priority' as const };
      const before = await manager.preview(b.salesOrderId, edit, MASTER, tx);
      const [item] = await tx
        .select({ id: wmsTables.shipmentLines.fulfillmentOrderItemId })
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.id, b.lineId));

      await tx
        .update(wmsTables.fulfillmentOrderItems)
        .set({
          allocationTier: 'hold',
          allocationExcludePreviousTier: 'normal',
          allocationExcludeReason: 'CS 확인',
          allocationExcludedAt: new Date(),
        })
        .where(eq(wmsTables.fulfillmentOrderItems.id, item.id));

      const blocked = await manager.preview(b.salesOrderId, edit, MASTER, tx);
      expect(blocked.allowed).toBe(false);
      expect(blocked.refusal).toMatchObject({
        code: 'ORDER_EDIT_BLOCKED',
        message: '배정 제외를 해제한 뒤 순위를 바꿔 주세요',
      });
      const refusal = await manager
        .apply(
          { salesOrderId: b.salesOrderId, edit, previewToken: before.token as string, ...REASON },
          'k-tier-excluded',
          MASTER,
          tx,
        )
        .catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(OrderEditRefusedError);
      expect((refusal as OrderEditRefusedError).getErrorCode()).toBe('ORDER_EDIT_BLOCKED');
      expect((refusal as OrderEditRefusedError).getHttpStatus()).toBe(409);

      const [after] = await tx
        .select({
          tier: wmsTables.fulfillmentOrderItems.allocationTier,
          previousTier: wmsTables.fulfillmentOrderItems.allocationExcludePreviousTier,
        })
        .from(wmsTables.fulfillmentOrderItems)
        .where(eq(wmsTables.fulfillmentOrderItems.id, item.id));
      expect(after).toEqual({ tier: 'hold', previousTier: 'normal' });
    });
  });

  it('applies with the preview token and records one amendment', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { a, b } = await twoOrders(tx, wired);
      const edit = { kind: 'allocation_tier' as const, tier: 'priority' as const };
      const seen = await manager.preview(b.salesOrderId, edit, MASTER, tx);
      await manager.apply(
        { salesOrderId: b.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-tier-1',
        MASTER,
        tx,
      );
      expect(await confirmed(tx, b)).toBe(1);
      expect(await confirmed(tx, a)).toBe(0);
      const rows = await tx
        .select()
        .from(wmsTables.salesOrderAmendments)
        .where(eq(wmsTables.salesOrderAmendments.salesOrderId, b.salesOrderId));
      expect(rows).toHaveLength(1);
      const deltas = rows[0].deltas as Array<{ type: string; tier: string; changeId: string | null }>;
      expect(deltas[0].type).toBe('allocation_tier');
      expect(deltas[0].tier).toBe('priority');
      expect(deltas[0].changeId).not.toBeNull();
      const links = await tx
        .select()
        .from(wmsTables.businessLinks)
        .where(eq(wmsTables.businessLinks.sourceId, rows[0].id));
      expect(links).toEqual([
        expect.objectContaining({
          targetType: 'allocation_tier_change',
          targetId: deltas[0].changeId,
          relationName: 'applied_by',
        }),
      ]);

      // 응답을 잃고 새 키로 같은 본문·같은 토큰을 다시 보내도 두 번 적용되지 않는다
      expect(
        await resendOutcome(() =>
          manager.apply(
            { salesOrderId: b.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
            `k-resend-${randomUUID()}`,
            MASTER,
            tx,
          ),
        ),
      ).toBe('ORDER_EDIT_NOTHING_TO_CHANGE');
    });
  });

  it('applies a customer-request reason code with a request channel', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { b } = await twoOrders(tx, wired);
      const edit = { kind: 'allocation_tier' as const, tier: 'priority' as const };
      const seen = await manager.preview(b.salesOrderId, edit, MASTER, tx);
      const input = {
        salesOrderId: b.salesOrderId,
        edit,
        previewToken: seen.token as string,
        reason: '고객이 급하다고 함',
        reasonCode: 'customer_urgent',
      };
      await expect(manager.apply(input, 'k-tier-cu-0', MASTER, tx)).rejects.toThrow(/Request channel is required/);
      await manager.apply({ ...input, requestChannel: 'phone' }, 'k-tier-cu-1', MASTER, tx);
      expect(await confirmed(tx, b)).toBe(1);
    });
  });

  it('is stale when stock arrives after preview', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { world, a, b } = await twoOrders(tx, wired);
      const edit = { kind: 'allocation_tier' as const, tier: 'priority' as const };
      const seen = await manager.preview(b.salesOrderId, edit, MASTER, tx);
      await addStock(tx, world, 1);
      await expect(
        manager.apply(
          { salesOrderId: b.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
          'k-tier-2',
          MASTER,
          tx,
        ),
      ).rejects.toBeInstanceOf(OrderEditPreviewStaleError);
      expect(await confirmed(tx, a)).toBe(1);
    });
  });

  it('refuses items of another order', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { a, b } = await twoOrders(tx, wired);
      const [item] = await tx
        .select({ id: wmsTables.shipmentLines.fulfillmentOrderItemId })
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.id, a.lineId));
      const seen = await manager.preview(
        b.salesOrderId,
        { kind: 'allocation_tier', tier: 'priority', fulfillmentOrderItemIds: [item.id] },
        MASTER,
        tx,
      );
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_TARGET_NOT_IN_ORDER');
    });
  });

  it('refuses to apply items of another order and writes nothing', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { a, b } = await twoOrders(tx, wired);
      const own = await manager.preview(b.salesOrderId, { kind: 'allocation_tier', tier: 'priority' }, MASTER, tx);
      const [item] = await tx
        .select({ id: wmsTables.shipmentLines.fulfillmentOrderItemId })
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.id, a.lineId));
      const edit = { kind: 'allocation_tier' as const, tier: 'priority' as const, fulfillmentOrderItemIds: [item.id] };
      const error = await manager
        .apply(
          { salesOrderId: b.salesOrderId, edit, previewToken: own.token as string, ...REASON },
          'k-tier-foreign',
          MASTER,
          tx,
        )
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(OrderEditRefusedError);
      expect((error as OrderEditRefusedError).getErrorCode()).toBe('ORDER_EDIT_TARGET_NOT_IN_ORDER');
      for (const order of [a, b]) {
        const rows = await tx
          .select()
          .from(wmsTables.salesOrderAmendments)
          .where(eq(wmsTables.salesOrderAmendments.salesOrderId, order.salesOrderId));
        expect(rows).toHaveLength(0);
      }
      expect(await confirmed(tx, a)).toBe(1);
      expect(await confirmed(tx, b)).toBe(0);
    });
  });

  it('refuses when nothing changes', async () => {
    await inRollbackTx(db, async (tx) => {
      const { wired, manager } = wire(tx);
      const { b } = await twoOrders(tx, wired);
      const seen = await manager.preview(b.salesOrderId, { kind: 'allocation_tier', tier: 'normal' }, MASTER, tx);
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_NOTHING_TO_CHANGE');
    });
  });
});
