import { randomUUID } from 'crypto';
import { and, eq } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { MetricsService } from '../../inventory/shared/services/metrics.service';
import { StockAllocationJudge } from '../stock-allocation/stock-allocation.judge';
import { ambientDbService, inRollbackTx, makeDb } from './__support__';
import { assertFulfillmentInvariantsFor } from './__support__/logistics-assertions';
import { seedShortPickOperation } from './__support__/short-pick-fixtures';
import { PickableShipmentFixture, seedPickableShipment } from './__support__/logistics-fixtures';
import { seedReturnBin } from './__support__/simple-outbound-fixtures';
import { assembleOutbound } from './__support__/simple-outbound-wiring';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('결품 이탈의 마무리 (스펙 §9-5, PR 4)', () => {
  const { sql, db } = makeDb(DATABASE_URL as string);
  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  /** 박스(A 3개)를 시작하고 picked 개를 집은 뒤, 2개 결품(못 채움) 상태로 이탈을 시작한다. */
  async function withdrawingForShortPick(
    tx: DbTx,
    picked: number,
    beforeBegin?: (box: PickableShipmentFixture) => Promise<void>,
  ) {
    const box = await seedPickableShipment(tx, 3);
    const wiring = assembleOutbound(tx);
    const run = await wiring.picking.start(
      { batchId: box.batchId, actorId: box.actorId, idempotencyKey: `s-${randomUUID()}` },
      tx,
    );
    if (picked) {
      await wiring.sessions.moveCustody(
        {
          sessionId: run.sessionId,
          idempotencyKey: `pick-${randomUUID()}`,
          actorId: box.actorId,
          quantity: picked,
          from: { skuId: box.skuId, sourceLocationId: box.locationId, custodyType: 'AT_SOURCE' },
          to: {
            skuId: box.skuId,
            sourceLocationId: box.locationId,
            custodyType: 'WORKER',
            custodyRef: box.actorId,
            shipmentLineId: box.shipmentLineId,
          },
        },
        tx,
      );
    }
    const session = await wiring.boxes.lockOpenSession(box.batchId, tx);
    if (!session) throw new Error('session missing');
    const operation = await seedShortPickOperation(tx, {
      shipmentId: box.shipmentId,
      workItemId: box.workItemId,
      sessionId: session.id,
      actorId: box.actorId,
      lines: [{ shipmentLineId: box.shipmentLineId, sourceLocationId: box.locationId, shortQty: 2, allocationQty: 3 }],
    });
    const planned = await wiring.boxes.planShortages(
      {
        session,
        workItemId: box.workItemId,
        shortages: [{ shipmentLineId: box.shipmentLineId, sourceLocationId: box.locationId, qty: 2 }],
      },
      tx,
    );
    await wiring.boxes.approveShortages(
      {
        session,
        workItemId: box.workItemId,
        shortPickOperationId: operation.id,
        actorId: box.actorId,
        reasonCode: 'MISSING',
        reason: operation.reason,
        planned,
      },
      tx,
    );
    const [workItem] = await tx
      .select()
      .from(wmsTables.outboundBatchWorkItems)
      .where(eq(wmsTables.outboundBatchWorkItems.id, box.workItemId))
      .for('update');
    await beforeBegin?.(box);
    const outcome = await wiring.withdrawals.begin(
      {
        batchId: box.batchId,
        shipmentId: box.shipmentId,
        shipmentStatus: 'planned',
        workItem,
        lines: [{ id: box.shipmentLineId, skuId: box.skuId }],
        exitTo: 'draft',
        reason: `short_pick:${operation.reason}`,
        waitingOperationId: operation.id,
        actorId: box.actorId,
        operationId: randomUUID(),
      },
      tx,
    );
    return { box, wiring, sessionId: run.sessionId, operation, outcome };
  }

  async function stateOf(
    tx: DbTx,
    box: { shipmentId: string; shipmentLineId: string; workItemId: string },
    operationId: string,
  ) {
    const [shipment] = await tx.select().from(wmsTables.shipments).where(eq(wmsTables.shipments.id, box.shipmentId));
    const [workItem] = await tx
      .select()
      .from(wmsTables.outboundBatchWorkItems)
      .where(eq(wmsTables.outboundBatchWorkItems.id, box.workItemId));
    const waybills = await tx
      .select()
      .from(wmsTables.waybills)
      .where(eq(wmsTables.waybills.shipmentId, box.shipmentId));
    const reservations = await tx
      .select()
      .from(wmsTables.stockReservations)
      .where(eq(wmsTables.stockReservations.shipmentLineId, box.shipmentLineId));
    const [operation] = await tx
      .select()
      .from(wmsTables.shipmentOperations)
      .where(eq(wmsTables.shipmentOperations.id, operationId));
    return { shipment, workItem, waybills, reservations, operation };
  }

  it('집은 게 없으면 그 트랜잭션에서 나가며 결품을 마무리한다 — 송장 무효, 상자 draft, 오퍼레이션 completed', async () => {
    await inRollbackTx(db, async (tx) => {
      const { box, wiring, sessionId, operation, outcome } = await withdrawingForShortPick(tx, 0);
      expect(outcome.kind).toBe('exited');
      const state = await stateOf(tx, box, operation.id);
      expect(state.workItem).toMatchObject({ status: 'excluded', exitTo: 'draft', waitingOperationId: null });
      expect(state.shipment).toMatchObject({
        status: 'draft',
        manifestVersion: 2,
        plannedAt: null,
        recoveryCode: null,
      });
      expect(state.waybills.map((w) => w.status)).toEqual(['voided']);
      expect(state.operation).toMatchObject({ status: 'completed' });
      expect(state.operation.afterManifestSnapshot).toMatchObject({ voidedWaybillId: box.waybillId });
      await expect(wiring.recovery.reconcile(sessionId, tx)).resolves.toMatchObject({ healthy: true });
      await assertFulfillmentInvariantsFor(tx, [box.shipmentId]);
    });
  });

  it('피킹 중 실물 부족으로 draft 에 돌아온 상자는 원장이 그대로면 같은 줄이 곧바로 다시 받는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { box, operation, outcome } = await withdrawingForShortPick(tx, 0);
      expect(outcome.kind).toBe('exited');

      const state = await stateOf(tx, box, operation.id);
      expect(state.shipment.status).toBe('draft');
      // 부족이라고 신고했어도 결품은 원장을 고치지 않는다(실사·조정의 몫) — draft 로 돌아온 줄이 제 순서대로 전량을 다시 받는다(설계 §11).
      // 예약 행을 풀었다 다시 잡지 않는다: 맞추기는 지금 배정이 이미 목표와 같으면 아무것도 쓰지 않는다
      expect(state.reservations.map(({ status, quantity }) => ({ status, quantity }))).toEqual([
        { status: 'confirmed', quantity: 3 },
      ]);
      const [line] = await tx
        .select({ reservedQty: wmsTables.shipmentLines.reservedQty })
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.id, box.shipmentLineId));
      expect(line.reservedQty).toBe(3);
      const [ledger] = await tx
        .select({ qty: wmsTables.stockLedgers.qty })
        .from(wmsTables.stockLedgers)
        .where(
          and(
            eq(wmsTables.stockLedgers.skuId, box.skuId),
            eq(wmsTables.stockLedgers.locationId, box.locationId),
            eq(wmsTables.stockLedgers.stockState, 'ON_HAND'),
          ),
        );
      expect(ledger.qty).toBe(3);
      const judge = new StockAllocationJudge(ambientDbService(tx), {
        setStockAllocationDrift: () => undefined,
      } as unknown as MetricsService);
      expect(await judge.judgeIn(tx, [{ warehouseId: box.warehouseId, skuId: box.skuId }])).toMatchObject({
        driftedLines: 0,
        strayReservations: 0,
      });
      await assertFulfillmentInvariantsFor(tx, [box.shipmentId]);
    });
  });

  it('K2 특성(D1): 결품 이탈은 manifest +1, 줄 버전 그대로', async () => {
    await inRollbackTx(db, async (tx) => {
      const readBox = async (shipmentId: string) => {
        const [shipment] = await tx.select().from(wmsTables.shipments).where(eq(wmsTables.shipments.id, shipmentId));
        const lines = await tx
          .select()
          .from(wmsTables.shipmentLines)
          .where(eq(wmsTables.shipmentLines.shipmentId, shipmentId));
        return { shipment, lines };
      };
      let before: Awaited<ReturnType<typeof readBox>> | undefined;
      const { box, outcome } = await withdrawingForShortPick(tx, 0, async (b) => {
        before = await readBox(b.shipmentId);
      });
      expect(outcome.kind).toBe('exited');
      if (!before) throw new Error('before snapshot missing');
      expect(before.lines.length).toBeGreaterThan(0);
      for (const line of before.lines) expect(line.inspectedQty).toBe(0);

      const after = await readBox(box.shipmentId);
      expect(after.shipment.manifestVersion - before.shipment.manifestVersion).toBe(1);
      expect(after.lines).toHaveLength(before.lines.length);
      for (const line of after.lines) {
        const prev = before.lines.find((l) => l.id === line.id)!;
        expect(line.lineVersion - prev.lineVersion).toBe(0);
      }
    });
  });

  it('집은 게 있으면 withdrawing 동안 상자·송장·예약이 그대로이고, 마지막 되돌림에서 마무리한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { box, wiring, sessionId, operation, outcome } = await withdrawingForShortPick(tx, 1);
      expect(outcome.kind).toBe('withdrawing');
      const during = await stateOf(tx, box, operation.id);
      expect(during.shipment).toMatchObject({ status: 'planned', manifestVersion: 1 });
      expect(during.waybills.map((w) => w.status)).toEqual(['registered']);
      expect(during.reservations).toEqual([expect.objectContaining({ status: 'confirmed', quantity: 3 })]);
      expect(during.operation.status).toBe('pending');
      await assertFulfillmentInvariantsFor(tx, [box.shipmentId]);

      const bin = await seedReturnBin(tx, box.warehouseId, box.actorId);
      const removed = await wiring.returns.removeToReturnBin(
        box.shipmentId,
        { barcode: box.barcode, returnBinBarcode: bin.barcode, quantity: 1 },
        { id: box.actorId, roles: ['master'] },
        `rb-${randomUUID()}`,
        tx,
      );
      expect(removed).toMatchObject({ exited: true, exitTo: 'draft', waitingOperationId: null });
      const after = await stateOf(tx, box, operation.id);
      expect(after.shipment).toMatchObject({ status: 'draft', manifestVersion: 2 });
      expect(after.waybills.map((w) => w.status)).toEqual(['voided']);
      expect(after.operation.status).toBe('completed');
      await expect(wiring.recovery.reconcile(sessionId, tx)).resolves.toMatchObject({ healthy: true });
      await assertFulfillmentInvariantsFor(tx, [box.shipmentId]);
    });
  });

  /** 박스(A 3개) 하나의 배치를 시작하고 안 집은 3개를 전부 부족 승인한다 — 세션 보관이 0 이 되어 세션이 settled 로 닫힌다. */
  async function drainedByFullShortage(tx: DbTx) {
    const box = await seedPickableShipment(tx, 3);
    const wiring = assembleOutbound(tx);
    const run = await wiring.picking.start(
      { batchId: box.batchId, actorId: box.actorId, idempotencyKey: `s-${randomUUID()}` },
      tx,
    );
    const session = await wiring.boxes.lockOpenSession(box.batchId, tx);
    if (!session) throw new Error('session missing');
    const operation = await seedShortPickOperation(tx, {
      shipmentId: box.shipmentId,
      workItemId: box.workItemId,
      sessionId: session.id,
      actorId: box.actorId,
      lines: [{ shipmentLineId: box.shipmentLineId, sourceLocationId: box.locationId, shortQty: 3, allocationQty: 3 }],
    });
    const planned = await wiring.boxes.planShortages(
      {
        session,
        workItemId: box.workItemId,
        shortages: [{ shipmentLineId: box.shipmentLineId, sourceLocationId: box.locationId, qty: 3 }],
      },
      tx,
    );
    await wiring.boxes.approveShortages(
      {
        session,
        workItemId: box.workItemId,
        shortPickOperationId: operation.id,
        actorId: box.actorId,
        reasonCode: 'MISSING',
        reason: operation.reason,
        planned,
      },
      tx,
    );
    const [settled] = await tx
      .select()
      .from(wmsTables.batchInventorySessions)
      .where(eq(wmsTables.batchInventorySessions.id, run.sessionId));
    expect(settled.status).toBe('settled');
    return { box, wiring, sessionId: run.sessionId, operation };
  }

  const beginFor = async (
    tx: DbTx,
    wiring: ReturnType<typeof assembleOutbound>,
    box: PickableShipmentFixture,
    waitingOperationId: string | null,
  ) => {
    const [workItem] = await tx
      .select()
      .from(wmsTables.outboundBatchWorkItems)
      .where(eq(wmsTables.outboundBatchWorkItems.id, box.workItemId))
      .for('update');
    return wiring.withdrawals.begin(
      {
        batchId: box.batchId,
        shipmentId: box.shipmentId,
        shipmentStatus: 'planned',
        workItem,
        lines: [{ id: box.shipmentLineId, skuId: box.skuId }],
        exitTo: 'draft',
        reason: waitingOperationId ? 'short_pick:inventory_shortage' : 'test',
        waitingOperationId,
        actorId: box.actorId,
        operationId: randomUUID(),
      },
      tx,
    );
  };

  it('세션이 이번 부족 승인으로 닫혔고 배정이 0 이면 열린 세션 없이 나간다 — 결품이 마무리된다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { box, wiring, sessionId, operation } = await drainedByFullShortage(tx);
      const outcome = await beginFor(tx, wiring, box, operation.id);
      expect(outcome).toMatchObject({ kind: 'exited', handedBackQty: 0 });
      const state = await stateOf(tx, box, operation.id);
      expect(state.workItem).toMatchObject({ status: 'excluded', exitTo: 'draft', waitingOperationId: null });
      expect(state.shipment.status).toBe('draft');
      expect(state.waybills.map((w) => w.status)).toEqual(['voided']);
      expect(state.operation.status).toBe('completed');
      await expect(wiring.recovery.reconcile(sessionId, tx)).resolves.toMatchObject({ healthy: true });
      await assertFulfillmentInvariantsFor(tx, [box.shipmentId]);
    });
  });

  it('열린 세션이 없는데 배정이 남았으면 여전히 PICKING_SESSION_NOT_ACTIVE', async () => {
    await inRollbackTx(db, async (tx) => {
      const box = await seedPickableShipment(tx, 3);
      const wiring = assembleOutbound(tx);
      const run = await wiring.picking.start(
        { batchId: box.batchId, actorId: box.actorId, idempotencyKey: `s-${randomUUID()}` },
        tx,
      );
      await tx
        .update(wmsTables.batchInventorySessions)
        .set({ status: 'settled' })
        .where(eq(wmsTables.batchInventorySessions.id, run.sessionId));
      await expect(tx.transaction((trx) => beginFor(trx, wiring, box, null))).rejects.toMatchObject({
        response: { code: 'PICKING_SESSION_NOT_ACTIVE' },
      });
    });
  });

  it('세션이 recovery_required 면 배정이 0 이어도 PICKING_SESSION_NOT_ACTIVE', async () => {
    await inRollbackTx(db, async (tx) => {
      const { box, wiring, sessionId, operation } = await drainedByFullShortage(tx);
      await tx
        .update(wmsTables.batchInventorySessions)
        .set({ status: 'recovery_required', recoveryReason: 'test drift' })
        .where(eq(wmsTables.batchInventorySessions.id, sessionId));
      await expect(tx.transaction((trx) => beginFor(trx, wiring, box, operation.id))).rejects.toMatchObject({
        response: { code: 'PICKING_SESSION_NOT_ACTIVE' },
      });
    });
  });

  it('전체 취소가 결품으로 빼는 중인 상자를 넘겨받는다 — 결품 오퍼레이션은 닫히고 취소가 마지막 되돌림에서 완료된다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { box, wiring, operation } = await withdrawingForShortPick(tx, 1);
      const [line] = await tx
        .select()
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.id, box.shipmentLineId));
      const canceled = await wiring.planning.cancelOutstanding(
        box.shipmentId,
        {
          expectedManifestVersion: 1,
          lines: [{ shipmentLineId: line.id, expectedLineVersion: line.lineVersion, qty: 3 }],
          reason: '고객 취소',
        },
        `c-${randomUUID()}`,
        { id: box.actorId, roles: ['master'] },
        null,
        tx,
      );
      expect(canceled.operationStatus).toBe('pending');
      const [shortPick] = await tx
        .select()
        .from(wmsTables.shipmentOperations)
        .where(eq(wmsTables.shipmentOperations.id, operation.id));
      expect(shortPick.status).toBe('completed');
      expect(shortPick.afterManifestSnapshot).toMatchObject({ supersededByOperationId: canceled.operationId });
      const [workItem] = await tx
        .select()
        .from(wmsTables.outboundBatchWorkItems)
        .where(eq(wmsTables.outboundBatchWorkItems.id, box.workItemId));
      expect(workItem).toMatchObject({
        status: 'withdrawing',
        exitTo: 'canceled',
        waitingOperationId: canceled.operationId,
      });

      const bin = await seedReturnBin(tx, box.warehouseId, box.actorId);
      await wiring.returns.removeToReturnBin(
        box.shipmentId,
        { barcode: box.barcode, returnBinBarcode: bin.barcode, quantity: 1 },
        { id: box.actorId, roles: ['master'] },
        `rb-${randomUUID()}`,
        tx,
      );
      const [shipment] = await tx.select().from(wmsTables.shipments).where(eq(wmsTables.shipments.id, box.shipmentId));
      expect(shipment.status).toBe('canceled');
      const confirmed = await tx
        .select()
        .from(wmsTables.stockReservations)
        .where(
          and(
            eq(wmsTables.stockReservations.shipmentLineId, box.shipmentLineId),
            eq(wmsTables.stockReservations.status, 'confirmed'),
          ),
        );
      expect(confirmed).toEqual([]);
      await assertFulfillmentInvariantsFor(tx, [box.shipmentId]);
    });
  });
});
