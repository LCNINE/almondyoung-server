import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { ConflictError } from '@app/shared';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { inRollbackTx, makeDb } from '../../fulfillment/services/__support__';
import { seedHolder, seedSku } from '../../fulfillment/services/__support__/logistics-fixtures';
import { seedOrder } from '../../fulfillment/order-progress/__support__/order-progress.fixtures';
import { LineCompositionManager } from '../../product-matching/line-composition/line-composition.manager';
import { findCompositionInvariantViolations } from '../../product-matching/line-composition/__support__/composition-invariant';
import { ExtraSendLineCreator } from './extra-send-line.creator';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

function makeCreator(tx: DbTx) {
  const dbService = { run: <T>(fn: (trx: DbTx) => Promise<T>, outer?: DbTx) => fn(outer ?? tx) };
  return new ExtraSendLineCreator(new LineCompositionManager(dbService as never));
}

describeIfDb('ExtraSendLineCreator — 보낼 것 더하기 0원 줄', () => {
  jest.setTimeout(60_000);
  const { sql: client, db } = makeDb(DATABASE_URL as string);
  afterAll(async () => {
    await client.end();
  });

  /** 굳은 구성(SKU 하나 × 2)이 있는, 채널 품목 번호·가격이 있는 원래 줄 */
  async function seedFrozen(tx: DbTx) {
    const order = await seedOrder(tx, { quantity: 3 });
    const { holderId } = await seedHolder(tx);
    const sku = await seedSku(tx, holderId);
    await tx
      .update(wmsTables.salesOrderLines)
      .set({ channelOrderItemId: `item_${randomUUID().slice(0, 8)}`, channelProductId: 'cp-1' })
      .where(eq(wmsTables.salesOrderLines.id, order.lineId));
    await tx
      .insert(wmsTables.salesOrderLineCompositions)
      .values({ salesOrderLineId: order.lineId, skuId: sku.skuId, qtyPerUnit: 2 });
    await tx
      .update(wmsTables.salesOrderLines)
      .set({ compositionSource: 'matching', compositionSetAt: new Date() })
      .where(eq(wmsTables.salesOrderLines.id, order.lineId));
    return { ...order, skuId: sku.skuId, holderId };
  }

  async function readLine(tx: DbTx, id: string) {
    const [row] = await tx.select().from(wmsTables.salesOrderLines).where(eq(wmsTables.salesOrderLines.id, id));
    return row;
  }

  it('creates a resend line with the frozen composition of the original', async () => {
    await inRollbackTx(db, async (tx) => {
      const s = await seedFrozen(tx);
      const original = await readLine(tx, s.lineId);

      const ids = await makeCreator(tx).create(tx, s.salesOrderId, [
        { kind: 'resend', reason: 'missing', sourceLineId: s.lineId, quantity: 1 },
      ]);

      expect(ids).toHaveLength(1);
      const line = await readLine(tx, ids[0]);
      expect(line).toMatchObject({
        salesOrderId: s.salesOrderId,
        extraSendReason: 'missing',
        resendOfLineId: s.lineId,
        exchangeReturnLineId: null,
        quantity: 1,
        unitPrice: 0,
        totalPrice: 0,
        channelOrderItemId: null,
        variantId: original.variantId,
        productName: original.productName,
        fulfillmentKind: original.fulfillmentKind,
        requiresShipping: original.requiresShipping,
        channelProductId: 'cp-1',
        compositionSource: 'matching',
      });
      const comps = await tx
        .select()
        .from(wmsTables.salesOrderLineCompositions)
        .where(eq(wmsTables.salesOrderLineCompositions.salesOrderLineId, ids[0]));
      expect(comps.map((c) => ({ skuId: c.skuId, qtyPerUnit: c.qtyPerUnit }))).toEqual([
        { skuId: s.skuId, qtyPerUnit: 2 },
      ]);
      expect(await findCompositionInvariantViolations(tx)).toEqual([]);
    });
  });

  it('creates a sample line frozen from the given composition', async () => {
    await inRollbackTx(db, async (tx) => {
      const s = await seedFrozen(tx);
      const variantId = randomUUID();

      const ids = await makeCreator(tx).create(tx, s.salesOrderId, [
        {
          kind: 'new',
          reason: 'sample',
          variantId,
          productName: '샘플 상품',
          quantity: 2,
          composition: [{ skuId: s.skuId, qtyPerUnit: 1 }],
        },
      ]);

      const line = await readLine(tx, ids[0]);
      expect(line).toMatchObject({
        salesOrderId: s.salesOrderId,
        extraSendReason: 'sample',
        resendOfLineId: null,
        exchangeReturnLineId: null,
        variantId,
        productName: '샘플 상품',
        fulfillmentKind: 'physical',
        requiresShipping: true,
        channelProductId: null,
        quantity: 2,
        unitPrice: 0,
        totalPrice: 0,
        channelOrderItemId: null,
        compositionSource: 'matching',
      });
      const comps = await tx
        .select()
        .from(wmsTables.salesOrderLineCompositions)
        .where(eq(wmsTables.salesOrderLineCompositions.salesOrderLineId, ids[0]));
      expect(comps.map((c) => ({ skuId: c.skuId, qtyPerUnit: c.qtyPerUnit }))).toEqual([
        { skuId: s.skuId, qtyPerUnit: 1 },
      ]);
    });
  });

  it('returns ids in spec order and keeps every line at zero won', async () => {
    await inRollbackTx(db, async (tx) => {
      const s = await seedFrozen(tx);
      const ids = await makeCreator(tx).create(tx, s.salesOrderId, [
        {
          kind: 'new',
          reason: 'service',
          variantId: randomUUID(),
          productName: '서비스',
          quantity: 1,
          composition: [{ skuId: s.skuId, qtyPerUnit: 1 }],
        },
        { kind: 'resend', reason: 'damaged', sourceLineId: s.lineId, quantity: 2 },
      ]);
      expect((await readLine(tx, ids[0])).extraSendReason).toBe('service');
      expect((await readLine(tx, ids[1])).extraSendReason).toBe('damaged');
    });
  });

  it.each(['cancelled', 'timeout'] as const)('refuses a %s order and writes no line', async (status) => {
    await inRollbackTx(db, async (tx) => {
      const s = await seedFrozen(tx);
      // 미리보기 뒤 잠금 전에 전체 취소가 커밋된 경합 — 관문의 닫힌 주문 판정은 잠그지 않고 읽는다
      await tx.update(wmsTables.salesOrders).set({ status }).where(eq(wmsTables.salesOrders.id, s.salesOrderId));
      const linesBefore = await tx
        .select({ id: wmsTables.salesOrderLines.id })
        .from(wmsTables.salesOrderLines)
        .where(eq(wmsTables.salesOrderLines.salesOrderId, s.salesOrderId));

      const created = makeCreator(tx).create(tx, s.salesOrderId, [
        { kind: 'resend', reason: 'missing', sourceLineId: s.lineId, quantity: 1 },
      ]);

      await expect(created).rejects.toBeInstanceOf(ConflictError);
      await expect(created).rejects.toThrow('취소되었거나 기한이 지난 주문에는 보낼 것을 더할 수 없습니다');
      const linesAfter = await tx
        .select({ id: wmsTables.salesOrderLines.id })
        .from(wmsTables.salesOrderLines)
        .where(eq(wmsTables.salesOrderLines.salesOrderId, s.salesOrderId));
      expect(linesAfter).toHaveLength(linesBefore.length);
    });
  });

  it('refuses a line-cancelled order after locking it and writes no added line', async () => {
    await inRollbackTx(db, async (tx) => {
      const s = await seedFrozen(tx);
      const [cancellation] = await tx
        .insert(wmsTables.salesOrderCancellations)
        .values({ salesOrderId: s.salesOrderId, cancellationScope: 'partial' })
        .returning({ id: wmsTables.salesOrderCancellations.id });
      await tx.insert(wmsTables.salesOrderCancellationLines).values({
        cancellationId: cancellation.id,
        salesOrderId: s.salesOrderId,
        salesOrderLineId: s.lineId,
        quantity: 3,
        shipmentPhase: 'before_shipment',
      });

      let error: (Error & { getErrorCode?: () => string }) | undefined;
      try {
        await makeCreator(tx).create(tx, s.salesOrderId, [
          { kind: 'resend', reason: 'missing', sourceLineId: s.lineId, quantity: 1 },
        ]);
      } catch (caught) {
        error = caught as Error & { getErrorCode?: () => string };
      }

      expect(error?.message).toBe(
        '취소되지 않고 남은 주문 상품이 없어 보낼 것을 더할 수 없습니다. 취소 내역을 확인하세요.',
      );
      expect(error?.getErrorCode?.()).toBe('SEND_EXTRA_NO_REMAINING');
      const lines = await tx
        .select({ id: wmsTables.salesOrderLines.id })
        .from(wmsTables.salesOrderLines)
        .where(eq(wmsTables.salesOrderLines.salesOrderId, s.salesOrderId));
      expect(lines).toHaveLength(1);
    });
  });

  it('rechecks the remaining resend quantity after locking the order', async () => {
    await inRollbackTx(db, async (tx) => {
      const s = await seedFrozen(tx);
      const [cancellation] = await tx
        .insert(wmsTables.salesOrderCancellations)
        .values({ salesOrderId: s.salesOrderId, cancellationScope: 'partial' })
        .returning({ id: wmsTables.salesOrderCancellations.id });
      await tx.insert(wmsTables.salesOrderCancellationLines).values({
        cancellationId: cancellation.id,
        salesOrderId: s.salesOrderId,
        salesOrderLineId: s.lineId,
        quantity: 2,
        shipmentPhase: 'before_shipment',
      });

      const created = makeCreator(tx).create(tx, s.salesOrderId, [
        { kind: 'resend', reason: 'missing', sourceLineId: s.lineId, quantity: 2 },
      ]);

      await expect(created).rejects.toThrow('남은 수량(1개)보다 많이 다시 보낼 수 없습니다');
      const lines = await tx
        .select({ id: wmsTables.salesOrderLines.id })
        .from(wmsTables.salesOrderLines)
        .where(eq(wmsTables.salesOrderLines.salesOrderId, s.salesOrderId));
      expect(lines).toHaveLength(1);
    });
  });

  it('throws when the original line belongs to another order', async () => {
    await inRollbackTx(db, async (tx) => {
      const a = await seedFrozen(tx);
      const b = await seedFrozen(tx);
      await expect(
        makeCreator(tx).create(tx, b.salesOrderId, [
          { kind: 'resend', reason: 'missing', sourceLineId: a.lineId, quantity: 1 },
        ]),
      ).rejects.toThrow(/is not a line of sales order/);
    });
  });
});
