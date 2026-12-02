import { randomUUID } from 'crypto';
import { and, eq } from 'drizzle-orm';
import { DbService } from '@app/db';
import { ConflictError, ForbiddenError } from '@app/shared';
import { createCheckpointsForTesting } from '@app/authorization';
import { DbTx, wmsSchema, wmsTables } from '../inventory/schema/inventory.schema';
import { inRollbackTx, makeDb, makeDbService, seedSalesOrder } from '../fulfillment/services/__support__';
import { wireOrderEdit } from './__support__/order-edit-wiring';
import { OrderEditPreviewStaleError } from './order-edit.errors';
import type {
  ApplyContext,
  HandlerApplied,
  HandlerPreview,
  OrderEditHandler,
  OrderEditInputOf,
  OrderEditRefusal,
} from './order-edit.types';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

const MASTER = { id: randomUUID(), roles: ['master'] };
const REASON = { reason: '있는 것만 먼저', reasonCode: 'cs_partial_first' } as const;

/** 가짜 처리기 — 미리보기는 받은 지문·거절을 돌려주고, 적용은 횟수를 세며 델타 하나를 돌려준다 */
class FakeHandler implements OrderEditHandler<'split_unreserved'> {
  readonly kind = 'split_unreserved';
  readonly permission = 'fulfillment.warehouse.operate';
  applyCalls = 0;

  constructor(
    public fingerprint: unknown = { version: 1 },
    public refusal: OrderEditRefusal | null = null,
    public throwOnApply = false,
  ) {}

  preview(): Promise<HandlerPreview> {
    if (this.refusal) return Promise.resolve({ refusal: this.refusal });
    return Promise.resolve({
      refusal: null,
      fingerprint: this.fingerprint,
      effects: [{ text: '먼저 보냄: SKU-A 1개', tone: 'gain' }],
    });
  }

  apply(_tx: DbTx, ctx: ApplyContext, edit: OrderEditInputOf<'split_unreserved'>): Promise<HandlerApplied> {
    this.applyCalls += 1;
    if (this.throwOnApply) return Promise.reject(new ConflictError('상자가 작성 중이 아닙니다'));
    const operationId = randomUUID();
    return Promise.resolve({
      deltas: [
        {
          type: 'shipment_split_unreserved',
          sourceShipmentId: edit.shipmentId,
          targetShipmentId: randomUUID(),
          operationId,
          moved: [{ skuId: randomUUID(), qty: 1 }],
        },
      ],
      effects: [{ text: `나눔 ${ctx.kernelKey}`, tone: 'neutral' }],
      links: [{ targetType: 'shipment_operation', targetId: operationId, relationName: 'applied_by' }],
      amendmentId: null,
    });
  }
}

/** 운영처럼 트랜잭션을 여는 dbService — 바깥 롤백 트랜잭션 안의 savepoint 라 실패하면 그 적용째 되돌아간다 */
function savepointDbService(tx: DbTx): DbService<typeof wmsSchema> {
  return {
    db: tx,
    run: <T>(fn: (trx: DbTx) => Promise<T>, provided?: DbTx): Promise<T> =>
      provided ? fn(provided) : tx.transaction((savepoint) => fn(savepoint as unknown as DbTx)),
  } as unknown as DbService<typeof wmsSchema>;
}

describeIfDb('OrderEditManager', () => {
  jest.setTimeout(60_000);
  const { sql: client, db } = makeDb(DATABASE_URL as string);
  afterAll(async () => {
    await client.end();
  });

  const checkpoints = createCheckpointsForTesting({ master: ['fulfillment.warehouse.operate'] });

  async function world(tx: DbTx, handler: FakeHandler) {
    const { salesOrderId } = await seedSalesOrder(tx, { lines: [{ variantId: randomUUID(), quantity: 1 }] });
    const { manager } = wireOrderEdit(savepointDbService(tx), [handler], checkpoints);
    return { salesOrderId, manager, edit: { kind: 'split_unreserved' as const, shipmentId: randomUUID() } };
  }

  async function amendmentsOf(tx: DbTx, salesOrderId: string) {
    return tx
      .select()
      .from(wmsTables.salesOrderAmendments)
      .where(eq(wmsTables.salesOrderAmendments.salesOrderId, salesOrderId));
  }

  it('previews a token and applies once with it', async () => {
    await inRollbackTx(db, async (tx) => {
      const handler = new FakeHandler();
      const { salesOrderId, manager, edit } = await world(tx, handler);

      const seen = await manager.preview(salesOrderId, edit);
      expect(seen).toMatchObject({ kind: 'split_unreserved', allowed: true, refusal: null });
      expect(seen.token).toHaveLength(64);

      const result = await manager.apply(
        { salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k1',
        MASTER,
      );
      const rows = await amendmentsOf(tx, salesOrderId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: result.amendmentId,
        origin: 'operator',
        status: 'applied',
        reasonCode: 'cs_partial_first',
        createdBy: MASTER.id,
      });
      expect(result.effects).toEqual([{ text: '나눔 k1:split_unreserved', tone: 'neutral' }]);
      expect(handler.applyCalls).toBe(1);
    });
  });

  it('replays the same response for the same idempotency key', async () => {
    await inRollbackTx(db, async (tx) => {
      const handler = new FakeHandler();
      const { salesOrderId, manager, edit } = await world(tx, handler);
      const seen = await manager.preview(salesOrderId, edit);
      const input = { salesOrderId, edit, previewToken: seen.token as string, ...REASON };

      const first = await manager.apply(input, 'k-double', MASTER);
      const second = await manager.apply(input, 'k-double', MASTER);

      expect(second.amendmentId).toBe(first.amendmentId);
      expect(second).toEqual(first);
      expect(handler.applyCalls).toBe(1);
      expect(await amendmentsOf(tx, salesOrderId)).toHaveLength(1);
    });
  });

  it('rejects a stale token', async () => {
    await inRollbackTx(db, async (tx) => {
      const handler = new FakeHandler();
      const { salesOrderId, manager, edit } = await world(tx, handler);
      const seen = await manager.preview(salesOrderId, edit);

      handler.fingerprint = { version: 2 };
      const outcome = manager.apply(
        { salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-stale',
        MASTER,
      );
      await expect(outcome).rejects.toBeInstanceOf(OrderEditPreviewStaleError);
      await outcome.catch((error: OrderEditPreviewStaleError) => {
        expect(error.getErrorCode()).toBe('ORDER_EDIT_PREVIEW_STALE');
        expect(error.getHttpStatus()).toBe(409);
      });
      expect(await amendmentsOf(tx, salesOrderId)).toHaveLength(0);
      expect(handler.applyCalls).toBe(0);
    });
  });

  it('rolls back when the kernel throws', async () => {
    await inRollbackTx(db, async (tx) => {
      const handler = new FakeHandler({ version: 1 }, null, true);
      const { salesOrderId, manager, edit } = await world(tx, handler);
      const seen = await manager.preview(salesOrderId, edit);

      await expect(
        manager.apply({ salesOrderId, edit, previewToken: seen.token as string, ...REASON }, 'k-throw', MASTER),
      ).rejects.toBeInstanceOf(ConflictError);

      expect(handler.applyCalls).toBe(1);
      expect(await amendmentsOf(tx, salesOrderId)).toHaveLength(0);
      const commands = await tx
        .select()
        .from(wmsTables.fulfillmentCommandRequests)
        .where(
          and(
            eq(wmsTables.fulfillmentCommandRequests.commandType, 'order_edit.apply'),
            eq(wmsTables.fulfillmentCommandRequests.idempotencyKey, 'k-throw'),
          ),
        );
      expect(commands.filter((row) => row.status === 'completed')).toHaveLength(0);

      // 같은 키로 다시 보내면 다시 시도된다 — 커맨드 행이 남지 않았다
      handler.throwOnApply = false;
      const retried = await manager.apply(
        { salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-throw',
        MASTER,
      );
      expect(handler.applyCalls).toBe(2);
      expect(await amendmentsOf(tx, salesOrderId)).toHaveLength(1);
      expect(retried.amendmentId).toBeDefined();
    });
  });

  it('refuses an actor without the kind permission', async () => {
    await inRollbackTx(db, async (tx) => {
      const handler = new FakeHandler();
      const { salesOrderId, manager, edit } = await world(tx, handler);
      const seen = await manager.preview(salesOrderId, edit);

      await expect(
        manager.apply({ salesOrderId, edit, previewToken: seen.token as string, ...REASON }, 'k-cs', {
          id: randomUUID(),
          roles: ['cs'],
        }),
      ).rejects.toBeInstanceOf(ForbiddenError);
      expect(await amendmentsOf(tx, salesOrderId)).toHaveLength(0);
      expect(handler.applyCalls).toBe(0);
    });
  });

  it('refuses two handlers of the same kind', () => {
    expect(() => wireOrderEdit(makeDbService(db), [new FakeHandler(), new FakeHandler()], checkpoints)).toThrow(
      'order edit handler registered twice: split_unreserved',
    );
  });

  it('refuses edits on a cancelled order', async () => {
    await inRollbackTx(db, async (tx) => {
      const handler = new FakeHandler();
      const { salesOrderId, manager, edit } = await world(tx, handler);
      await tx
        .update(wmsTables.salesOrders)
        .set({ status: 'cancelled' })
        .where(eq(wmsTables.salesOrders.id, salesOrderId));

      const seen = await manager.preview(salesOrderId, edit);
      expect(seen.allowed).toBe(false);
      expect(seen.token).toBeNull();
      expect(seen.refusal?.code).toBe('ORDER_EDIT_ORDER_CLOSED');
    });
  });
});
