import { randomUUID } from 'crypto';
import { and, eq, sql } from 'drizzle-orm';
import { ConflictException } from '@nestjs/common';
import { DbService } from '@app/db';
import { ConflictError, ForbiddenError } from '@app/shared';
import { createCheckpointsForTesting, findPermission, type Permission } from '@app/authorization';
import { DbTx, wmsSchema, wmsTables } from '../inventory/schema/inventory.schema';
import { inRollbackTx, makeDb, makeDbService, seedSalesOrder } from '../fulfillment/services/__support__';
import { wireOrderEdit } from './__support__/order-edit-wiring';
import { OrderEditPreviewStaleError, OrderEditRefusedError } from './order-edit.errors';
import type {
  ApplyContext,
  HandlerApplied,
  HandlerPreview,
  OrderEditInputOf,
  OrderEditRefusal,
  TransactionOrderEditHandler,
} from './order-edit.types';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

const MASTER = { id: randomUUID(), roles: ['master'] };
const REASON = { reason: '있는 것만 먼저', reasonCode: 'cs_partial_first' } as const;

/** 가짜 처리기의 계획 — 미리보기마다 새 표지를 달아, 적용이 어느 미리보기의 계획을 받았는지 가린다 */
interface FakePlan {
  marker: string;
}

/** 가짜 처리기 — 미리보기는 받은 지문·거절을 돌려주고, 적용은 횟수를 세며 델타 하나를 돌려준다 */
class FakeHandler implements TransactionOrderEditHandler<'split_unreserved', FakePlan> {
  readonly mode = 'transaction';
  readonly kind = 'split_unreserved';
  readonly permission = 'fulfillment.warehouse.operate';
  applyCalls = 0;
  previewCalls = 0;
  /** 가장 나중 미리보기가 만든 계획의 표지 */
  lastPreviewMarker: string | null = null;
  private nextPlan(): FakePlan {
    const plan = { marker: randomUUID() };
    this.lastPreviewMarker = plan.marker;
    return plan;
  }
  /** 적용이 받은 계획 */
  appliedPlan: FakePlan | null = null;

  constructor(
    public fingerprint: unknown = { version: 1 },
    public refusal: OrderEditRefusal | null = null,
    public throwOnApply = false,
    public relatedOrderIds: string[] = [],
    public permissions: Permission[] = [],
  ) {}

  preview(): Promise<HandlerPreview<FakePlan>> {
    this.previewCalls += 1;
    if (this.refusal) return Promise.resolve({ refusal: this.refusal });
    return Promise.resolve({
      refusal: null,
      fingerprint: this.fingerprint,
      effects: [{ text: '먼저 보냄: SKU-A 1개', tone: 'gain' }],
      permissions: this.permissions,
      plan: this.nextPlan(),
    });
  }

  /** 적용 중 트랜잭션을 들여다볼 때 — 관문이 쥔 잠금 확인 등 */
  probe: ((tx: DbTx) => Promise<void>) | null = null;

  async apply(
    tx: DbTx,
    ctx: ApplyContext,
    edit: OrderEditInputOf<'split_unreserved'>,
    plan: FakePlan,
  ): Promise<HandlerApplied> {
    this.applyCalls += 1;
    this.appliedPlan = plan;
    if (this.probe) await this.probe(tx);
    if (this.throwOnApply) throw new ConflictError('상자가 작성 중이 아닙니다');
    const operationId = randomUUID();
    const deltas: HandlerApplied['deltas'] = [
      {
        type: 'shipment_split_unreserved',
        sourceShipmentId: edit.shipmentId,
        targetShipmentId: randomUUID(),
        operationId,
        moved: [{ skuId: randomUUID(), qty: 1 }],
      },
    ];
    return {
      deltas,
      relatedOrders: this.relatedOrderIds.map((salesOrderId) => ({ salesOrderId, deltas, links: [] })),
      effects: [{ text: `나눔 ${ctx.kernelKey}`, tone: 'neutral' }],
      links: [{ targetType: 'shipment_operation', targetId: operationId, relationName: 'applied_by' }],
      amendmentId: null,
    };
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

  it('refuses in preview without the handler permission before the handler runs', async () => {
    await inRollbackTx(db, async (tx) => {
      const handler = new FakeHandler();
      const { salesOrderId, manager, edit } = await world(tx, handler);
      const nobody = { id: randomUUID(), roles: ['nobody'] };

      const seen = await manager.preview(salesOrderId, edit, nobody);

      expect(seen).toMatchObject({ allowed: false, token: null, refusal: { code: 'ORDER_EDIT_NOT_PERMITTED' } });
      expect(seen.refusal?.message).toContain('이 편집에 필요한 권한이 없습니다: ');
      expect(seen.refusal?.message).toContain(findPermission('fulfillment.warehouse.operate')?.label);
      expect(handler.previewCalls).toBe(0);
    });
  });

  it('refuses a state-dependent permission in preview and forbids it at apply', async () => {
    await inRollbackTx(db, async (tx) => {
      const handler = new FakeHandler({ version: 1 }, null, false, [], ['fulfillment.shipment.reopen']);
      const { salesOrderId, manager, edit } = await world(tx, handler);

      const seen = await manager.preview(salesOrderId, edit, MASTER);
      expect(seen).toMatchObject({ allowed: false, refusal: { code: 'ORDER_EDIT_NOT_PERMITTED' } });
      expect(seen.refusal?.message).toBe('이 편집에 필요한 권한이 없습니다: 출고 재개방');

      // 토큰은 다른 사람(권한 있음)이 미리 봐서 얻은 것으로 가정 — 같은 편집의 토큰은 사람과 무관하다
      const other = new FakeHandler({ version: 1 });
      const { manager: lenient } = wireOrderEdit(savepointDbService(tx), [other], checkpoints);
      const token = (await lenient.preview(salesOrderId, edit, MASTER)).token as string;

      const outcome = manager.apply({ salesOrderId, edit, previewToken: token, ...REASON }, 'k-perm', MASTER);
      await expect(outcome).rejects.toBeInstanceOf(ForbiddenError);
      await expect(outcome).rejects.toThrow('이 편집에 필요한 권한이 없습니다: 출고 재개방');
      expect(handler.applyCalls).toBe(0);
      expect(await amendmentsOf(tx, salesOrderId)).toHaveLength(0);
    });
  });

  it('previews a token and applies once with it', async () => {
    await inRollbackTx(db, async (tx) => {
      const handler = new FakeHandler();
      const { salesOrderId, manager, edit } = await world(tx, handler);

      const seen = await manager.preview(salesOrderId, edit, MASTER);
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

  it('previews once per apply and hands that plan to the handler', async () => {
    await inRollbackTx(db, async (tx) => {
      const handler = new FakeHandler();
      const { salesOrderId, manager, edit } = await world(tx, handler);

      const seen = await manager.preview(salesOrderId, edit, MASTER);
      expect(handler.previewCalls).toBe(1);
      await manager.apply({ salesOrderId, edit, previewToken: seen.token as string, ...REASON }, 'k-plan', MASTER);

      // 미리보기 1 + 적용 안의 미리보기 1 — 처리기 적용이 미리보기를 또 부르지 않는다
      expect(handler.previewCalls).toBe(2);
      expect(handler.appliedPlan?.marker).toEqual(expect.any(String));
      expect(handler.lastPreviewMarker).toBe(handler.appliedPlan?.marker);
    });
  });

  it('replays the same response for the same idempotency key', async () => {
    await inRollbackTx(db, async (tx) => {
      const handler = new FakeHandler();
      const { salesOrderId, manager, edit } = await world(tx, handler);
      const seen = await manager.preview(salesOrderId, edit, MASTER);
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
      const seen = await manager.preview(salesOrderId, edit, MASTER);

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
      const seen = await manager.preview(salesOrderId, edit, MASTER);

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
      const seen = await manager.preview(salesOrderId, edit, MASTER);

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

  async function codeOf(outcome: Promise<unknown>): Promise<string> {
    const error: unknown = await outcome.then(
      () => {
        throw new Error('거절될 줄 알았는데 끝났다');
      },
      (caught: unknown) => caught,
    );
    if (!(error instanceof ConflictError)) throw error;
    expect(error.getHttpStatus()).toBe(409);
    return error.getErrorCode();
  }

  it('previews the handler refusal without a token', async () => {
    await inRollbackTx(db, async (tx) => {
      const handler = new FakeHandler({ version: 1 }, { code: 'ORDER_EDIT_BOX_NOT_DRAFT', message: '작성 중 아님' });
      const { salesOrderId, manager, edit } = await world(tx, handler);

      const seen = await manager.preview(salesOrderId, edit, MASTER);
      expect(seen).toEqual({
        kind: 'split_unreserved',
        allowed: false,
        refusal: { code: 'ORDER_EDIT_BOX_NOT_DRAFT', message: '작성 중 아님' },
        token: null,
        effects: [],
      });
    });
  });

  it('refuses at apply when the handler preview refuses', async () => {
    await inRollbackTx(db, async (tx) => {
      const handler = new FakeHandler();
      const { salesOrderId, manager, edit } = await world(tx, handler);
      const seen = await manager.preview(salesOrderId, edit, MASTER);

      handler.refusal = { code: 'ORDER_EDIT_BOX_NOT_DRAFT', message: '작성 중 아님' };
      const outcome = manager.apply(
        { salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-refused',
        MASTER,
      );
      await expect(outcome).rejects.toBeInstanceOf(OrderEditRefusedError);
      expect(await codeOf(outcome)).toBe('ORDER_EDIT_BOX_NOT_DRAFT');
      expect(await amendmentsOf(tx, salesOrderId)).toHaveLength(0);
      expect(handler.applyCalls).toBe(0);
    });
  });

  it('refuses at apply on a cancelled order', async () => {
    await inRollbackTx(db, async (tx) => {
      const handler = new FakeHandler();
      const { salesOrderId, manager, edit } = await world(tx, handler);
      const seen = await manager.preview(salesOrderId, edit, MASTER);
      await tx
        .update(wmsTables.salesOrders)
        .set({ status: 'cancelled' })
        .where(eq(wmsTables.salesOrders.id, salesOrderId));

      const outcome = manager.apply(
        { salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-closed',
        MASTER,
      );
      await expect(outcome).rejects.toBeInstanceOf(OrderEditRefusedError);
      expect(await codeOf(outcome)).toBe('ORDER_EDIT_ORDER_CLOSED');
      expect(await amendmentsOf(tx, salesOrderId)).toHaveLength(0);
      expect(handler.applyCalls).toBe(0);
    });
  });

  it('rejects the same idempotency key with a different body', async () => {
    await inRollbackTx(db, async (tx) => {
      const handler = new FakeHandler();
      const { salesOrderId, manager, edit } = await world(tx, handler);
      const seen = await manager.preview(salesOrderId, edit, MASTER);
      const input = { salesOrderId, edit, previewToken: seen.token as string, ...REASON };
      await manager.apply(input, 'k-mismatch', MASTER);

      const outcome = manager.apply({ ...input, reason: '다른 사유' }, 'k-mismatch', MASTER);
      await expect(outcome).rejects.toBeInstanceOf(ConflictException);
      await outcome.catch((error: ConflictException) => {
        expect(error.getResponse()).toMatchObject({ code: 'FULFILLMENT_IDEMPOTENCY_MISMATCH' });
      });
      expect(handler.applyCalls).toBe(1);
      expect(await amendmentsOf(tx, salesOrderId)).toHaveLength(1);
    });
  });

  it('is stale when applying a different edit with the token of another', async () => {
    await inRollbackTx(db, async (tx) => {
      const handler = new FakeHandler();
      const { salesOrderId, manager, edit } = await world(tx, handler);
      const seen = await manager.preview(salesOrderId, edit, MASTER);

      const other = { kind: 'split_unreserved' as const, shipmentId: randomUUID() };
      const outcome = manager.apply(
        { salesOrderId, edit: other, previewToken: seen.token as string, ...REASON },
        'k-swap',
        MASTER,
      );
      expect(await codeOf(outcome)).toBe('ORDER_EDIT_PREVIEW_STALE');
      expect(await amendmentsOf(tx, salesOrderId)).toHaveLength(0);
      expect(handler.applyCalls).toBe(0);
    });
  });

  it('holds the per-order lock while applying', async () => {
    await inRollbackTx(db, async (tx) => {
      const handler = new FakeHandler();
      const { salesOrderId, manager, edit } = await world(tx, handler);
      const seen = await manager.preview(salesOrderId, edit, MASTER);
      const held: number[] = [];
      handler.probe = async (trx) => {
        // bigint 잠금 키는 pg_locks 에 (classid=상위 32비트, objid=하위 32비트, objsubid=1) 로 보인다
        const rows = await trx.execute<{ held: number }>(sql`
          SELECT count(*)::int AS held FROM pg_locks
          WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND objsubid = 1
            AND objid = ((hashtext(${`order_edit:${salesOrderId}`})::bigint & 4294967295)::text)::oid`);
        held.push(rows[0].held);
      };

      await manager.apply({ salesOrderId, edit, previewToken: seen.token as string, ...REASON }, 'k-lock', MASTER);
      expect(held).toEqual([1]);
    });
  });

  it('refuses edits on a cancelled order', async () => {
    await inRollbackTx(db, async (tx) => {
      const handler = new FakeHandler();
      const { salesOrderId, manager, edit } = await world(tx, handler);
      await tx
        .update(wmsTables.salesOrders)
        .set({ status: 'cancelled' })
        .where(eq(wmsTables.salesOrders.id, salesOrderId));

      const seen = await manager.preview(salesOrderId, edit, MASTER);
      expect(seen.allowed).toBe(false);
      expect(seen.token).toBeNull();
      expect(seen.refusal?.code).toBe('ORDER_EDIT_ORDER_CLOSED');
    });
  });

  it('writes one row per related order', async () => {
    await inRollbackTx(db, async (tx) => {
      const { salesOrderId: other } = await seedSalesOrder(tx, { lines: [{ variantId: randomUUID(), quantity: 1 }] });
      const handler = new FakeHandler({ version: 1 }, null, false, [other]);
      const { salesOrderId, manager, edit } = await world(tx, handler);
      const seen = await manager.preview(salesOrderId, edit, MASTER);

      const result = await manager.apply(
        { salesOrderId, edit, previewToken: seen.token as string, ...REASON, note: '메모' },
        'k-related',
        MASTER,
      );

      const [own] = await amendmentsOf(tx, salesOrderId);
      const [related, ...rest] = await amendmentsOf(tx, other);
      expect(rest).toHaveLength(0);
      expect(result.relatedAmendmentIds).toEqual([related.id]);
      expect(own.reasonCode).toBe(related.reasonCode);
      expect(own.note).toBe(related.note);
      expect(related.createdBy).toBe(MASTER.id);
    });
  });

  it('rejects a related record for the edited order itself', async () => {
    await inRollbackTx(db, async (tx) => {
      const { salesOrderId: seeded } = await seedSalesOrder(tx, { lines: [{ variantId: randomUUID(), quantity: 1 }] });
      const handler = new FakeHandler({ version: 1 }, null, false, [seeded]);
      const { manager, edit } = await world(tx, handler);
      const seen = await manager.preview(seeded, edit, MASTER);

      await expect(
        manager.apply({ salesOrderId: seeded, edit, previewToken: seen.token as string, ...REASON }, 'k-self', MASTER),
      ).rejects.toThrow();
      expect(await amendmentsOf(tx, seeded)).toHaveLength(0);
    });
  });
});
