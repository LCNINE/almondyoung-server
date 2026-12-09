import { randomUUID } from 'crypto';
import { and, eq, inArray, or } from 'drizzle-orm';
import { createCheckpointsForTesting } from '@app/authorization';
import { outbox_events } from '@app/events';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { makeDb, makeDbService } from '../../fulfillment/services/__support__';
import { PrintOrderCancellationManager } from '../../print-order/services/print-order-cancellation.manager';
import { wireCancelRequestWithDb } from '../../sales-order/channel-cancel-request/__support__/cancel-request.fixtures';
import { wireOrderEdit } from '../__support__/order-edit-wiring';
import { OrderEditOutcomeReader } from '../order-edit-outcome.reader';
import { OrderEditTargetReader } from '../order-edit-target.reader';
import type { OrderEditInputOf } from '../order-edit.types';
import { CancelEditHandler } from './cancel.handler';

// 이 스펙만의 폐기 가능한 DB를 지정한다. 일반 DATABASE_URL이나 공유 DB에서는 실행하지 않는다.
const ISOLATED_URL = process.env.ORDER_EDIT_FAILURE_TEST_DATABASE_URL;
if (!ISOLATED_URL || new URL(ISOLATED_URL).pathname !== '/order_edit_failure_test') {
  describe.skip('취소 커널 독립 커밋 뒤 관문 롤백', () => {
    it('격리 DB URL이 있어야 실행한다', () => undefined);
  });
} else {
  describe('취소 커널 독립 커밋 뒤 관문 롤백', () => {
    jest.setTimeout(120_000);
    // 각 풀은 max:1. 관문이 연결을 쥔 동안 커널은 반드시 다른 연결에서 커밋한다.
    const { sql: gatewayClient, db: gatewayDb } = makeDb(ISOLATED_URL as string);
    const { sql: kernelClient, db: kernelDb } = makeDb(ISOLATED_URL as string);
    const gatewayService = Object.assign(makeDbService(gatewayDb), { currentDatabaseKey: () => 'test-tenant' });
    const kernelService = makeDbService(kernelDb);
    const actor = { id: randomUUID(), roles: ['master'] };
    const checkpoints = createCheckpointsForTesting({
      master: ['order.order.edit', 'order.order.cancel', 'fulfillment.shipment.reopen'],
    });
    const cleanupIds: string[] = [];
    const cleanupKeys: string[] = [];

    beforeEach(() => {
      jest.spyOn(PrintOrderCancellationManager.prototype, 'cancelForOrder').mockResolvedValue({
        vendorCancelled: [],
        locallyCancelled: [],
      });
    });

    afterEach(async () => {
      jest.restoreAllMocks();
      for (const salesOrderId of cleanupIds.splice(0)) {
        const amendments = await gatewayDb
          .select({ id: wmsTables.salesOrderAmendments.id })
          .from(wmsTables.salesOrderAmendments)
          .where(eq(wmsTables.salesOrderAmendments.salesOrderId, salesOrderId));
        const cancellations = await gatewayDb
          .select({ id: wmsTables.salesOrderCancellations.id })
          .from(wmsTables.salesOrderCancellations)
          .where(eq(wmsTables.salesOrderCancellations.salesOrderId, salesOrderId));
        const relatedIds = [salesOrderId, ...amendments.map((row) => row.id), ...cancellations.map((row) => row.id)];

        await gatewayDb.delete(outbox_events).where(inArray(outbox_events.aggregateId, relatedIds));
        await gatewayDb
          .delete(wmsTables.businessLinks)
          .where(
            or(
              inArray(wmsTables.businessLinks.sourceId, relatedIds),
              inArray(wmsTables.businessLinks.targetId, relatedIds),
            ),
          );
        await gatewayDb.delete(wmsTables.salesOrders).where(eq(wmsTables.salesOrders.id, salesOrderId));

        expect(
          await gatewayDb
            .select({ id: wmsTables.salesOrders.id })
            .from(wmsTables.salesOrders)
            .where(eq(wmsTables.salesOrders.id, salesOrderId)),
        ).toHaveLength(0);
        expect(
          await gatewayDb
            .select({ id: outbox_events.id })
            .from(outbox_events)
            .where(inArray(outbox_events.aggregateId, relatedIds)),
        ).toHaveLength(0);
      }
      const keys = cleanupKeys.splice(0);
      if (keys.length > 0) {
        await gatewayDb
          .delete(wmsTables.fulfillmentCommandRequests)
          .where(
            and(
              eq(wmsTables.fulfillmentCommandRequests.commandType, 'order_edit.apply'),
              inArray(wmsTables.fulfillmentCommandRequests.idempotencyKey, keys),
            ),
          );
        expect(
          await gatewayDb
            .select({ id: wmsTables.fulfillmentCommandRequests.id })
            .from(wmsTables.fulfillmentCommandRequests)
            .where(
              and(
                eq(wmsTables.fulfillmentCommandRequests.commandType, 'order_edit.apply'),
                inArray(wmsTables.fulfillmentCommandRequests.idempotencyKey, keys),
              ),
            ),
        ).toHaveLength(0);
      }
    });

    afterAll(async () => {
      await Promise.all([gatewayClient.end(), kernelClient.end()]);
    });

    async function seed(salesChannel: '3pl' | 'medusa') {
      const [order] = await gatewayDb
        .insert(wmsTables.salesOrders)
        .values({
          channelOrderId: `it-${randomUUID()}`,
          salesChannel,
          status: 'confirmed',
          shippingAddress: { recipientName: 'IT', phone: '000', postalCode: '00000', roadAddress: 'IT' },
          orderDate: new Date(),
          ...(salesChannel === '3pl' ? { walletIntentId: `it-${randomUUID()}`, totalAmount: 2000 } : {}),
        })
        .returning({ id: wmsTables.salesOrders.id });
      cleanupIds.push(order.id);

      if (salesChannel === 'medusa') {
        // 실제 0원 갈래처럼 채널 구매 줄은 남기고 core 추가 줄 하나만 취소한다.
        await gatewayDb.insert(wmsTables.salesOrderLines).values({
          salesOrderId: order.id,
          variantId: randomUUID(),
          productName: 'IT bought',
          quantity: 1,
          unitPrice: 1000,
          totalPrice: 1000,
          channelOrderItemId: `it-${randomUUID()}`,
        });
      }

      const [line] = await gatewayDb
        .insert(wmsTables.salesOrderLines)
        .values({
          salesOrderId: order.id,
          variantId: randomUUID(),
          productName: 'IT',
          quantity: salesChannel === '3pl' ? 2 : 1,
          unitPrice: salesChannel === '3pl' ? 1000 : 0,
          totalPrice: salesChannel === '3pl' ? 2000 : 0,
          ...(salesChannel === 'medusa' ? { extraSendReason: 'sample' as const } : {}),
        })
        .returning({ id: wmsTables.salesOrderLines.id });
      return { salesOrderId: order.id, lineId: line.id };
    }

    it.each(['3pl', 'medusa'] as const)('%s: 커널 커밋 뒤 관문 롤백을 같은 키로 복구한다', async (salesChannel) => {
      const { salesOrderId, lineId } = await seed(salesChannel);
      const key = randomUUID();
      cleanupKeys.push(key);
      const refundByIntent = jest.fn();
      const wired = wireCancelRequestWithDb(kernelService, kernelService, {
        walletRefundClient: { refundByIntent } as never,
      });
      const handler = new CancelEditHandler(wired.cancellation, wired.reader, new OrderEditTargetReader());
      const { manager } = wireOrderEdit(gatewayService, [handler], checkpoints);
      const outcome = new OrderEditOutcomeReader(
        gatewayService,
        { tenantId: () => 'test-tenant' } as never,
        checkpoints,
        { logUserActionRequired: jest.fn(async () => undefined) } as never,
        [handler],
      );
      const edit: OrderEditInputOf<'cancel'> = {
        kind: 'cancel',
        cancelReason: 'ADMIN_REQUEST',
        lines: [{ salesOrderLineId: lineId, quantity: 1 }],
      };
      const preview = await manager.preview(salesOrderId, edit, actor);
      expect(preview.allowed).toBe(true);
      const input = { salesOrderId, edit, previewToken: preview.token as string, reason: 'IT' };

      const settle = handler.settle.bind(handler);
      const fault = jest.spyOn(handler, 'settle').mockImplementationOnce(async (...args) => {
        await settle(...args);
        throw new Error('injected gateway rollback after kernel commit');
      });
      await expect(manager.apply(input, key, actor)).rejects.toThrow('injected gateway rollback');
      fault.mockRestore();

      // 다른 연결에서 관찰한다. 외부 롤백 트랜잭션/savepoint라면 이 한 건이 보이지 않는다.
      const committed = await kernelDb
        .select({ id: wmsTables.salesOrderCancellations.id, metadata: wmsTables.salesOrderCancellations.metadata })
        .from(wmsTables.salesOrderCancellations)
        .where(eq(wmsTables.salesOrderCancellations.salesOrderId, salesOrderId));
      expect(committed).toHaveLength(1);
      expect(committed[0].metadata).toMatchObject({ fulfillmentCommandSourceKey: `${key}:cancel` });
      expect(
        await gatewayDb
          .select({ id: wmsTables.fulfillmentCommandRequests.id })
          .from(wmsTables.fulfillmentCommandRequests)
          .where(
            and(
              eq(wmsTables.fulfillmentCommandRequests.commandType, 'order_edit.apply'),
              eq(wmsTables.fulfillmentCommandRequests.idempotencyKey, key),
            ),
          ),
      ).toHaveLength(0);
      expect(
        await gatewayDb
          .select({ id: wmsTables.salesOrderAmendments.id })
          .from(wmsTables.salesOrderAmendments)
          .where(eq(wmsTables.salesOrderAmendments.salesOrderId, salesOrderId)),
      ).toHaveLength(0);
      const lookup = { salesOrderId, kind: 'cancel' as const, idempotencyKey: key };
      expect(await outcome.read(lookup, actor)).toEqual({ state: 'unknown', amendmentId: null });

      const replayed = await manager.apply(input, key, actor);
      expect(replayed.status).toBe('applied');
      expect(await outcome.read(lookup, actor)).toEqual({ state: 'applied', amendmentId: replayed.amendmentId });
      expect(
        await gatewayDb
          .select({ id: wmsTables.salesOrderCancellations.id })
          .from(wmsTables.salesOrderCancellations)
          .where(eq(wmsTables.salesOrderCancellations.salesOrderId, salesOrderId)),
      ).toHaveLength(1);
      expect(
        await gatewayDb
          .select({ id: wmsTables.salesOrderAmendments.id })
          .from(wmsTables.salesOrderAmendments)
          .where(eq(wmsTables.salesOrderAmendments.salesOrderId, salesOrderId)),
      ).toEqual([expect.objectContaining({ id: replayed.amendmentId })]);
      expect(
        await gatewayDb
          .select({ id: wmsTables.fulfillmentCommandRequests.id })
          .from(wmsTables.fulfillmentCommandRequests)
          .where(
            and(
              eq(wmsTables.fulfillmentCommandRequests.commandType, 'order_edit.apply'),
              eq(wmsTables.fulfillmentCommandRequests.idempotencyKey, key),
            ),
          ),
      ).toHaveLength(1);
      expect(refundByIntent).not.toHaveBeenCalled();
    });
  });
}
