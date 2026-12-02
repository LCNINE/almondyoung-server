import { createHash, randomUUID } from 'crypto';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle, PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as postgres from 'postgres';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { wireAllocationTier } from '../allocation-tier/__support__/allocation-tier-wiring';
import { makeDb, makeDbService, wireLogistics, Wired } from '../services/__support__';
import { FulfillmentCommandService } from '../services/fulfillment-command.service';
import { addOrder, putInBatch, seedWorld } from '../stock-allocation/__support__/allocation-world';
import { AllocationExclusionManager } from './allocation-exclusion.manager';

const DATABASE_URL = process.env.STOCK_HOLD_TEST_DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('배정 제외 명령과 부분 실패 재시도 (격리 DB)', () => {
  jest.setTimeout(60_000);
  let client: postgres.Sql;
  let contender: postgres.Sql;
  let contenderDb: PostgresJsDatabase<typeof wmsSchema>;
  let observer: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let wired: Wired;
  let tierKernel: ReturnType<typeof wireAllocationTier>;
  let manager: AllocationExclusionManager;
  let parentAudit: jest.Mock;
  const actor = { id: randomUUID(), roles: ['master'] };

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
    // makeDb의 풀은 max:1이다. 경합 상대는 별도 연결을 Drizzle 트랜잭션으로 감싸야 DB 행 잠금을 실제로 기다린다.
    contender = postgres(DATABASE_URL as string, { max: 1 });
    contenderDb = drizzle(contender, { schema: wmsSchema });
    observer = postgres(DATABASE_URL as string, { max: 1 });
    const dbService = makeDbService(db);
    wired = wireLogistics(dbService, 'v2');
    tierKernel = wireAllocationTier(dbService, wired.allocationSettler, wired.workflowGate);
    parentAudit = jest.fn().mockResolvedValue(undefined);
    manager = new AllocationExclusionManager(
      new FulfillmentCommandService(dbService),
      tierKernel.manager,
      tierKernel.reader,
      { logUserActionRequired: parentAudit } as unknown as AuditService,
      wired.workflowGate,
    );
  });

  afterAll(async () => {
    await Promise.all([client.end(), contender.end(), observer.end()]);
  });

  async function twoOrders() {
    return db.transaction(async (tx) => {
      const world = await seedWorld(tx as DbTx, 1);
      const first = await addOrder(tx as DbTx, wired, world, {
        qty: 1,
        discoveredAt: '2026-01-01T00:00:00Z',
      });
      const second = await addOrder(tx as DbTx, wired, world, {
        qty: 1,
        discoveredAt: '2026-01-02T00:00:00Z',
      });
      const [item] = await tx
        .select({ id: wmsTables.shipmentLines.fulfillmentOrderItemId })
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.id, first.lineId));
      return { world, first, second, itemId: item.id };
    });
  }

  async function itemState(itemId: string) {
    const [item] = await db
      .select({
        tier: wmsTables.fulfillmentOrderItems.allocationTier,
        previousTier: wmsTables.fulfillmentOrderItems.allocationExcludePreviousTier,
      })
      .from(wmsTables.fulfillmentOrderItems)
      .where(eq(wmsTables.fulfillmentOrderItems.id, itemId));
    return item;
  }

  async function confirmed(lineId: string): Promise<number> {
    const rows = await db
      .select({ quantity: wmsTables.stockReservations.quantity })
      .from(wmsTables.stockReservations)
      .where(
        and(
          eq(wmsTables.stockReservations.shipmentLineId, lineId),
          eq(wmsTables.stockReservations.status, 'confirmed'),
        ),
      );
    return rows.reduce((sum, row) => sum + row.quantity, 0);
  }

  async function waitForBlockedPeer(): Promise<void> {
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const [row] = await observer`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database()
          AND pid <> pg_backend_pid()
          AND wait_event_type = 'Lock'
      `;
      if (row.n > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('순위 변경/제외가 잠금을 기다리지 않았다');
  }

  it('자식 명령 뒤 부모가 실패하면 전부 롤백되고 같은 키로 다시 성공한다', async () => {
    const { first, second, itemId } = await twoOrders();
    const key = `exclude-${randomUUID()}`;
    const childKey = createHash('sha256').update(`stock-hold:exclude:${key}`).digest('hex');
    parentAudit.mockRejectedValueOnce(new Error('parent audit failure'));

    await expect(manager.exclude(first.shipmentId, { reason: '격리 테스트' }, key, actor)).rejects.toThrow(
      'parent audit failure',
    );
    expect(await itemState(itemId)).toEqual({ tier: 'normal', previousTier: null });
    expect(await confirmed(first.lineId)).toBe(1);
    expect(await confirmed(second.lineId)).toBe(0);
    expect(
      await db
        .select({ id: wmsTables.fulfillmentCommandRequests.id })
        .from(wmsTables.fulfillmentCommandRequests)
        .where(eq(wmsTables.fulfillmentCommandRequests.idempotencyKey, childKey)),
    ).toHaveLength(0);

    const result = await manager.exclude(first.shipmentId, { reason: '격리 테스트' }, key, actor);
    expect(result).toEqual({ shipmentId: first.shipmentId, changedItems: 1 });
    expect(await itemState(itemId)).toEqual({ tier: 'hold', previousTier: 'normal' });
    expect(await confirmed(first.lineId)).toBe(0);
    expect(await confirmed(second.lineId)).toBe(1);

    expect(await manager.exclude(first.shipmentId, { reason: '격리 테스트' }, key, actor)).toEqual(result);
    expect(
      await db
        .select({ id: wmsTables.fulfillmentCommandRequests.id })
        .from(wmsTables.fulfillmentCommandRequests)
        .where(eq(wmsTables.fulfillmentCommandRequests.idempotencyKey, childKey)),
    ).toHaveLength(1);

    const cancelKey = `cancel-${randomUUID()}`;
    const cancelChildKey = createHash('sha256').update(`stock-hold:cancel:normal:${cancelKey}`).digest('hex');
    parentAudit.mockRejectedValueOnce(new Error('cancel audit failure'));
    await expect(manager.cancel(first.shipmentId, { reason: '격리 해제' }, cancelKey, actor)).rejects.toThrow(
      'cancel audit failure',
    );
    expect(await itemState(itemId)).toEqual({ tier: 'hold', previousTier: 'normal' });
    expect(await confirmed(first.lineId)).toBe(0);
    expect(
      await db
        .select({ id: wmsTables.fulfillmentCommandRequests.id })
        .from(wmsTables.fulfillmentCommandRequests)
        .where(eq(wmsTables.fulfillmentCommandRequests.idempotencyKey, cancelChildKey)),
    ).toHaveLength(0);

    await manager.cancel(first.shipmentId, { reason: '격리 해제' }, cancelKey, actor);
    expect(await itemState(itemId)).toEqual({ tier: 'normal', previousTier: null });
    expect(await confirmed(first.lineId)).toBe(1);
    expect(await confirmed(second.lineId)).toBe(0);
    expect(
      await db
        .select({ id: wmsTables.fulfillmentCommandRequests.id })
        .from(wmsTables.fulfillmentCommandRequests)
        .where(eq(wmsTables.fulfillmentCommandRequests.idempotencyKey, cancelChildKey)),
    ).toHaveLength(1);
  });

  it('제외 커밋을 기다린 순위 변경은 잠금 뒤 409로 끝나고 이전 등급 표지를 지킨다', async () => {
    const { first, itemId } = await twoOrders();
    const target = { fulfillmentOrderId: first.fulfillmentOrderId, tier: 'priority' as const };
    const preview = await tierKernel.reader.preview(target);
    let marked!: () => void;
    let release!: () => void;
    const markerWritten = new Promise<void>((resolve) => {
      marked = resolve;
    });
    const finish = new Promise<void>((resolve) => {
      release = resolve;
    });

    const excluding = db.transaction(async (tx) => {
      await manager.exclude(first.shipmentId, { reason: 'CS 확인' }, `exclude-${randomUUID()}`, actor, tx as DbTx);
      marked();
      await finish;
    });
    await markerWritten;

    const changing = contenderDb
      .transaction((tx) =>
        tierKernel.manager.change(
          { ...target, previewToken: preview.token, reason: '우선 처리', reasonCode: 'promised_next_arrival' },
          `tier-${randomUUID()}`,
          actor,
          tx as DbTx,
        ),
      )
      .then(
        () => null,
        (error: unknown) => error,
      );
    try {
      await waitForBlockedPeer();
    } finally {
      release();
    }
    await excluding;
    const error = await changing;

    expect(error).toHaveProperty('getErrorCode');
    expect((error as { getErrorCode(): string }).getErrorCode()).toBe('ALLOCATION_TIER_BLOCKED');
    expect((error as { getHttpStatus(): number }).getHttpStatus()).toBe(409);
    expect(await itemState(itemId)).toEqual({ tier: 'hold', previousTier: 'normal' });
  });

  it('순위 변경이 먼저 커밋되면 이어진 제외는 새 등급을 이전 등급으로 기억한다', async () => {
    const { first, itemId } = await twoOrders();
    const target = { fulfillmentOrderId: first.fulfillmentOrderId, tier: 'priority' as const };
    const preview = await tierKernel.reader.preview(target);
    let changed!: () => void;
    let release!: () => void;
    const tierWritten = new Promise<void>((resolve) => {
      changed = resolve;
    });
    const finish = new Promise<void>((resolve) => {
      release = resolve;
    });

    const changing = db.transaction(async (tx) => {
      await tierKernel.manager.change(
        { ...target, previewToken: preview.token, reason: '우선 처리', reasonCode: 'promised_next_arrival' },
        `tier-${randomUUID()}`,
        actor,
        tx as DbTx,
      );
      changed();
      await finish;
    });
    await tierWritten;

    const excluding = contenderDb.transaction((tx) =>
      manager.exclude(first.shipmentId, { reason: 'CS 확인' }, `exclude-${randomUUID()}`, actor, tx as DbTx),
    );
    try {
      await waitForBlockedPeer();
    } finally {
      release();
    }
    await changing;
    await excluding;

    expect(await itemState(itemId)).toEqual({ tier: 'hold', previousTier: 'priority' });
  });

  it('상자가 진행 중으로 바뀌는 동안 시작한 제외 명령은 잠금 뒤 다시 읽고 거절한다', async () => {
    const { first, itemId } = await twoOrders();
    let ready!: () => void;
    let release!: () => void;
    const changed = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const finish = new Promise<void>((resolve) => {
      release = resolve;
    });
    const changing = contender.begin(async (tx) => {
      const query = tx as unknown as postgres.Sql;
      await query`UPDATE shipments SET status = 'planned' WHERE id = ${first.shipmentId}`;
      ready();
      await finish;
    });

    await changed;
    const outcome = manager.exclude(first.shipmentId, { reason: '격리 테스트' }, `race-${randomUUID()}`, actor).then(
      () => null,
      (error: unknown) => error,
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    release();
    await changing;
    expect(await outcome).toMatchObject({ response: { reason: 'IN_PROGRESS' } });
    expect(await itemState(itemId)).toEqual({ tier: 'normal', previousTier: null });
  });

  it('작업 행 선잠금과 제외 명령이 교차하면 한쪽만 끝나고 다른 쪽은 교착으로 끝난다', async () => {
    const { world, first, itemId } = await twoOrders();
    const workItemId = await db.transaction(async (tx) => {
      await putInBatch(tx as DbTx, world, first.shipmentId);
      const [work] = await tx
        .update(wmsTables.outboundBatchWorkItems)
        .set({ status: 'excluded', exclusionReason: '격리 테스트' })
        .where(eq(wmsTables.outboundBatchWorkItems.shipmentId, first.shipmentId))
        .returning({ id: wmsTables.outboundBatchWorkItems.id });
      return work.id;
    });
    let itemLocked!: () => void;
    let workLocked!: () => void;
    const itemReady = new Promise<void>((resolve) => {
      itemLocked = resolve;
    });
    const workReady = new Promise<void>((resolve) => {
      workLocked = resolve;
    });

    const excluding = db
      .transaction(async (tx) => {
        await tx
          .select({ id: wmsTables.fulfillmentOrderItems.id })
          .from(wmsTables.fulfillmentOrderItems)
          .where(eq(wmsTables.fulfillmentOrderItems.id, itemId))
          .for('update');
        itemLocked();
        await workReady;
        return manager.exclude(first.shipmentId, { reason: '격리 테스트' }, `cross-${randomUUID()}`, actor, tx as DbTx);
      })
      .then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      );
    const working = contender
      .begin(async (tx) => {
        const query = tx as unknown as postgres.Sql;
        await itemReady;
        await query`SELECT id FROM outbound_batch_work_items WHERE id = ${workItemId} FOR UPDATE`;
        workLocked();
        // 제외 명령이 작업 행을 기다릴 때 기존 경로가 항목 잠금을 요청한다.
        let waiting = false;
        for (let attempt = 0; attempt < 80; attempt += 1) {
          await query`SELECT pg_stat_clear_snapshot()`;
          const [row] = await query`
            SELECT count(*)::int AS n FROM pg_stat_activity
             WHERE datname = current_database()
               AND pid <> pg_backend_pid()
               AND wait_event_type = 'Lock'
               AND query LIKE '%outbound_batch_work_items%'
          `;
          if (row.n > 0) {
            waiting = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        expect(waiting).toBe(true);
        await query`SELECT id FROM fulfillment_order_items WHERE id = ${itemId} FOR UPDATE`;
      })
      .then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      );

    const [excluded, worked] = await Promise.all([excluding, working]);
    expect(Number(excluded.ok) + Number(worked.ok)).toBe(1);
    if (!excluded.ok) expect(excluded.error).toMatchObject({ busyReason: 'deadlock' });
    if (!worked.ok) expect(worked.error).toMatchObject({ code: '40P01' });
    expect(await itemState(itemId)).toEqual(
      excluded.ok ? { tier: 'hold', previousTier: 'normal' } : { tier: 'normal', previousTier: null },
    );
  });

  it('제외 명령이 교착 피해자이면 409로 끝나고 부모·자식 쓰기는 남지 않는다', async () => {
    const { world, first, itemId } = await twoOrders();
    const workItemId = await db.transaction(async (tx) => {
      await putInBatch(tx as DbTx, world, first.shipmentId);
      const [work] = await tx
        .update(wmsTables.outboundBatchWorkItems)
        .set({ status: 'excluded', exclusionReason: '격리 테스트' })
        .where(eq(wmsTables.outboundBatchWorkItems.shipmentId, first.shipmentId))
        .returning({ id: wmsTables.outboundBatchWorkItems.id });
      return work.id;
    });
    let itemLocked!: () => void;
    let workLocked!: () => void;
    const itemReady = new Promise<void>((resolve) => {
      itemLocked = resolve;
    });
    const workReady = new Promise<void>((resolve) => {
      workLocked = resolve;
    });

    const excluding = db
      .transaction(async (tx) => {
        await tx
          .select({ id: wmsTables.fulfillmentOrderItems.id })
          .from(wmsTables.fulfillmentOrderItems)
          .where(eq(wmsTables.fulfillmentOrderItems.id, itemId))
          .for('update');
        itemLocked();
        await workReady;
        let peerWaiting = false;
        for (let attempt = 0; attempt < 80; attempt += 1) {
          const [row] = await observer`
            SELECT count(*)::int AS n FROM pg_stat_activity
             WHERE datname = current_database()
               AND pid <> pg_backend_pid()
               AND wait_event_type = 'Lock'
               AND query LIKE '%fulfillment_order_items%'
          `;
          if (row.n > 0) {
            peerWaiting = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        expect(peerWaiting).toBe(true);
        await tx.execute(sql`SET LOCAL deadlock_timeout = '50ms'`);
        return manager.exclude(
          first.shipmentId,
          { reason: '격리 테스트' },
          `victim-${randomUUID()}`,
          actor,
          tx as DbTx,
        );
      })
      .then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      );
    const working = contender
      .begin(async (tx) => {
        const query = tx as unknown as postgres.Sql;
        await itemReady;
        await query`SELECT id FROM outbound_batch_work_items WHERE id = ${workItemId} FOR UPDATE`;
        workLocked();
        await query`SELECT id FROM fulfillment_order_items WHERE id = ${itemId} FOR UPDATE`;
      })
      .then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      );

    const [excluded, worked] = await Promise.all([excluding, working]);
    expect(excluded.ok).toBe(false);
    if (!excluded.ok) {
      expect(excluded.error).toMatchObject({ busyReason: 'deadlock' });
      expect(excluded.error).toHaveProperty('getHttpStatus');
      expect((excluded.error as { getHttpStatus(): number }).getHttpStatus()).toBe(409);
    }
    expect(worked.ok).toBe(true);
    expect(await itemState(itemId)).toEqual({ tier: 'normal', previousTier: null });
  });
});
