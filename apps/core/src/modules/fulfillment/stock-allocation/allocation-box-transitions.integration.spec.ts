import { createCheckpointsForTesting } from '@app/authorization';
import { FULFILLMENT_V2_STREAM, SHIPMENT_STREAM } from '@packages/event-contracts/streams';
import { randomUUID } from 'crypto';
import { and, eq } from 'drizzle-orm';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as postgres from 'postgres';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { outboxPublisherFor } from '../outbox/__support__/outbox-publisher.factory';
import {
  ambientDbService,
  inRollbackTx,
  makeDb,
  receiveStock,
  seedHolder,
  seedSku,
  seedWarehouseWithZone,
} from '../services/__support__';
import { FulfillmentCommandService } from '../services/fulfillment-command.service';
import { FulfillmentInvariantService } from '../services/fulfillment-invariant.service';
import { ShipmentRecallService } from '../services/shipment-recall.service';
import { BoundServices, placeOrder, ScenarioWorld, servicesOn } from './__support__/scenario-world';
import type { AllocationTier } from './allocate';

/**
 * 상자가 draft 에 들어오고 나갈 때 배정을 맞춘다 (설계 §4·§5·§11).
 * draft 로 돌아온 상자(planned·회수)는 고정분이 수요 줄로 바뀌어 제 순서대로 다시 받는다. 출고는 실물과 고정분이 같이 줄어
 * 다른 상자의 배정이 그대로다. 전량 취소는 떠돌이를 남기지 않는다.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

const key = (name: string) => `box-transition-${name}-${randomUUID()}`;

interface Box {
  shipmentId: string;
  lineId: string;
  itemId: string;
}

describeIfDb('상자가 draft 에 들어오고 나갈 때의 배정 (DB integration)', () => {
  jest.setTimeout(120_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
  });

  afterAll(async () => {
    await client.end();
  });

  /** 창고 하나·SKU 하나(배송 프로필·바코드·회수 재작업 위치까지). 재고 `onHand`. */
  async function seedWorld(tx: DbTx, onHand: number): Promise<ScenarioWorld> {
    const { warehouseId, locationId } = await seedWarehouseWithZone(tx);
    await tx.insert(wmsTables.locations).values({
      warehouseId,
      code: `REWORK-${randomUUID().slice(0, 8)}`,
      locationType: 'zone',
      isSystem: true,
      systemRole: 'outbound_rework',
      isActive: true,
    });
    const { holderId } = await seedHolder(tx);
    const [profile] = await tx
      .insert(wmsTables.deliveryProfiles)
      .values({
        name: `transition-profile-${randomUUID()}`,
        sourceType: 'in_house',
        senderSnapshot: { name: 'Transition Sender', phone: '02-0000-0000' },
        originAddressSnapshot: { address: 'Origin' },
        returnAddressSnapshot: { address: 'Return' },
        carrierAccountRef: 'transition-center',
        supportedFulfillmentModes: ['in_house'],
      })
      .returning();
    const { skuId } = await seedSku(tx, holderId);
    await tx.update(wmsTables.skus).set({ deliveryProfileId: profile.id }).where(eq(wmsTables.skus.id, skuId));
    const barcode = `883${randomUUID().replaceAll('-', '').slice(0, 10)}`;
    await tx.insert(wmsTables.skuBarcodes).values({ skuId, barcode, isPrimary: true });
    const world: ScenarioWorld = {
      warehouseId,
      locationId,
      holderId,
      profileId: profile.id,
      skuIds: [skuId],
      barcodes: { [skuId]: barcode },
      orders: [],
      boxOrdinals: new Map(),
      actor: { id: randomUUID(), roles: ['master'] },
      services: { on: servicesOn },
    };
    if (onHand > 0) {
      await receiveStock(servicesOn(tx).logistics.command, tx, { skuId, warehouseId, locationId, quantity: onHand });
    }
    return world;
  }

  async function order(tx: DbTx, world: ScenarioWorld, qty: number, discoveredAt: string): Promise<Box> {
    const placed = await placeOrder(tx, world, {
      lines: [{ skuId: world.skuIds[0], qty }],
      discoveredAt: new Date(discoveredAt),
    });
    const [row] = await tx
      .select({
        shipmentId: wmsTables.shipmentLines.shipmentId,
        lineId: wmsTables.shipmentLines.id,
        itemId: wmsTables.fulfillmentOrderItems.id,
      })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .where(eq(wmsTables.fulfillmentOrderItems.salesOrderId, placed.salesOrderId));
    return row;
  }

  async function confirmedOf(tx: DbTx, lineId: string): Promise<number> {
    const rows = await tx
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

  async function shipmentOf(tx: DbTx, shipmentId: string) {
    const [shipment] = await tx.select().from(wmsTables.shipments).where(eq(wmsTables.shipments.id, shipmentId));
    return shipment;
  }

  async function setTier(tx: DbTx, box: Box, tier: AllocationTier): Promise<void> {
    await tx
      .update(wmsTables.fulfillmentOrderItems)
      .set({ allocationTier: tier })
      .where(eq(wmsTables.fulfillmentOrderItems.id, box.itemId));
  }

  async function plan(tx: DbTx, world: ScenarioWorld, box: Box): Promise<void> {
    const shipment = await shipmentOf(tx, box.shipmentId);
    await servicesOn(tx).outbound.planning.plan(
      box.shipmentId,
      {
        shippingProfileId: world.profileId,
        expectedManifestVersion: shipment.manifestVersion,
        expectedReservationVersion: shipment.reservationVersion,
      },
      key('plan'),
      world.actor,
      tx,
    );
    expect((await shipmentOf(tx, box.shipmentId)).status).toBe('planned');
  }

  /** 송장 등록 → 배치 담기 → 작업 시작 → 단순출고 스캔(전량). 마지막 스캔이 출고 지시까지 간다. 출고 시도 id 를 돌려준다. */
  async function dispatch(tx: DbTx, services: BoundServices, world: ScenarioWorld, box: Box, qty: number) {
    const { outbound } = services;
    const shipment = await shipmentOf(tx, box.shipmentId);
    await outbound.waybills.registerManual(
      box.shipmentId,
      { carrier: 'HANJIN', trackingNo: key('tracking'), expectedManifestVersion: shipment.manifestVersion },
      key('waybill'),
      world.actor,
      tx,
    );
    const { batchId } = await outbound.batches.createBatch(
      { warehouseId: world.warehouseId, pickingMethod: 'individual', name: key('batch') },
      key('batch'),
      world.actor,
      tx,
    );
    await outbound.batches.addShipment(batchId, box.shipmentId, key('batch-add'), world.actor, tx);
    await outbound.picking.start({ batchId, actorId: world.actor.id, idempotencyKey: key('start') }, tx);
    await outbound.simple.scan(
      box.shipmentId,
      { barcode: world.barcodes[world.skuIds[0]], quantity: qty, actor: world.actor, idempotencyKey: key('scan') },
      tx,
    );
    expect((await shipmentOf(tx, box.shipmentId)).status).toBe('shipped');
    const [attempt] = await tx
      .select({ id: wmsTables.dispatchAttempts.id })
      .from(wmsTables.dispatchAttempts)
      .where(eq(wmsTables.dispatchAttempts.shipmentId, box.shipmentId));
    return attempt.id;
  }

  function recallServiceOn(tx: DbTx, services: BoundServices): ShipmentRecallService {
    const dbService = ambientDbService(tx);
    return new ShipmentRecallService(
      dbService,
      new FulfillmentCommandService(dbService),
      services.outbound.waybills,
      services.logistics.command,
      services.logistics.shipmentReservations,
      outboxPublisherFor(SHIPMENT_STREAM, dbService),
      outboxPublisherFor(FULFILLMENT_V2_STREAM, dbService),
      new AuditService(dbService),
      services.logistics.workflowGate,
      createCheckpointsForTesting(),
      new FulfillmentInvariantService(),
      services.settler,
    );
  }

  async function driftOf(tx: DbTx, world: ScenarioWorld) {
    return servicesOn(tx).judge.judgeIn(tx, [{ warehouseId: world.warehouseId, skuId: world.skuIds[0] }]);
  }

  it('planned 상자가 draft 로 돌아오면 제 순서대로 다시 받는다 — 더 앞선 주문이 기다리면 내준다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 3);
      // 늦게 발견된 주문이 먼저 상자를 열어 전량을 받고 계획됐다 — 고정분이라 앞선 주문이 와도 그대로다
      const late = await order(tx, world, 3, '2026-01-01T02:00:00Z');
      await plan(tx, world, late);
      const early = await order(tx, world, 3, '2026-01-01T01:00:00Z');
      expect(await confirmedOf(tx, early.lineId)).toBe(0);

      const returned = await servicesOn(tx).waybillManager.returnIdleToDraft(late.shipmentId, new Date(), tx);

      expect(returned).toBe(true);
      expect((await shipmentOf(tx, late.shipmentId)).status).toBe('draft');
      expect(await confirmedOf(tx, early.lineId)).toBe(3);
      expect(await confirmedOf(tx, late.lineId)).toBe(0);
      expect(await driftOf(tx, world)).toMatchObject({ driftedLines: 0, strayReservations: 0 });
    });
  });

  it('무효 뒤 다시 계획된 상자는 옛 무효 시각으로 draft에 돌리지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 1);
      const box = await order(tx, world, 1, '2026-01-01T01:00:00Z');
      await plan(tx, world, box);
      const before = await shipmentOf(tx, box.shipmentId);
      const earlierVoid = new Date('2000-01-01T00:00:00Z');

      const returned = await servicesOn(tx).waybillManager.returnIdleToDraft(box.shipmentId, earlierVoid, tx);

      expect(returned).toBe(false);
      expect(await shipmentOf(tx, box.shipmentId)).toMatchObject({
        status: 'planned',
        plannedAt: before.plannedAt,
        manifestVersion: before.manifestVersion,
      });
    });
  });

  it('새 송장이 등록된 상자는 draft에 돌리지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 1);
      const box = await order(tx, world, 1, '2026-01-01T01:00:00Z');
      await plan(tx, world, box);
      const before = await shipmentOf(tx, box.shipmentId);
      const services = servicesOn(tx);
      const waybill = await services.outbound.waybills.registerManual(
        box.shipmentId,
        { carrier: 'HANJIN', trackingNo: key('tracking'), expectedManifestVersion: before.manifestVersion },
        key('waybill'),
        world.actor,
        tx,
      );

      const returned = await services.waybillManager.returnIdleToDraft(box.shipmentId, new Date(), tx);

      expect(returned).toBe(false);
      expect(await shipmentOf(tx, box.shipmentId)).toMatchObject({ status: 'planned' });
      expect(await services.outbound.waybills.getActiveWaybill(box.shipmentId, tx)).toMatchObject({ id: waybill.id });
    });
  });

  it('회수로 draft 에 돌아온 상자는 순위가 낮으면 앞선 주문에 재고를 내준다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 3);
      const recalled = await order(tx, world, 3, '2026-01-01T01:00:00Z');
      await plan(tx, world, recalled);
      const services = servicesOn(tx);
      const attemptId = await dispatch(tx, services, world, recalled, 3);
      // 출고 뒤 재고 0 — 뒤에 온 주문은 기다린다. 회수할 상자는 후순위로 내려 둔다(작업 밖이라 값만 바뀐다)
      const waiting = await order(tx, world, 3, '2026-01-01T02:00:00Z');
      expect(await confirmedOf(tx, waiting.lineId)).toBe(0);
      await setTier(tx, recalled, 'low');

      const shipment = await shipmentOf(tx, recalled.shipmentId);
      const reported = await recallServiceOn(tx, services).report(
        recalled.shipmentId,
        attemptId,
        {
          dispatchAttemptId: attemptId,
          expectedManifestVersion: shipment.manifestVersion,
          physicalRecoveryConfirmed: true,
          reason: 'package_recovered',
        },
        key('recall'),
        world.actor,
      );

      expect(reported.operationStatus).toBe('completed');
      expect((await shipmentOf(tx, recalled.shipmentId)).status).toBe('draft');
      expect(await confirmedOf(tx, waiting.lineId)).toBe(3);
      expect(await confirmedOf(tx, recalled.lineId)).toBe(0);
      expect(await driftOf(tx, world)).toMatchObject({ driftedLines: 0, strayReservations: 0 });
    });
  });

  it('회수는 원장을 되돌리기 전에 배정이 바뀔 상자를 잠근다 — 줄마다 되돌아올 실물만큼의 변화로', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 3);
      const recalled = await order(tx, world, 3, '2026-01-01T01:00:00Z');
      await plan(tx, world, recalled);
      const services = servicesOn(tx);
      const attemptId = await dispatch(tx, services, world, recalled, 3);
      await order(tx, world, 3, '2026-01-01T02:00:00Z');
      const lockBoxes = jest.spyOn(services.logistics.command, 'lockAllocationBoxes');
      const reverse = jest.spyOn(services.logistics.command, 'reverseShipmentDispatch');
      const shipment = await shipmentOf(tx, recalled.shipmentId);

      await recallServiceOn(tx, services).report(
        recalled.shipmentId,
        attemptId,
        {
          dispatchAttemptId: attemptId,
          expectedManifestVersion: shipment.manifestVersion,
          physicalRecoveryConfirmed: true,
          reason: 'package_recovered',
        },
        key('recall'),
        world.actor,
      );

      // 잠금 순서(상자 묶음 → 재고): 원장 되돌림이 (SKU, 창고) 잠금을 잡기 전에 바뀔 상자를 잠근다
      expect(lockBoxes.mock.calls.map(([changes]) => [...changes])).toEqual([
        [{ skuId: world.skuIds[0], warehouseId: world.warehouseId, delta: 3 }],
      ]);
      expect(reverse).toHaveBeenCalledTimes(1);
      expect(lockBoxes.mock.invocationCallOrder[0]).toBeLessThan(reverse.mock.invocationCallOrder[0]);
    });
  });

  it('출고 뒤 다른 draft 상자의 배정은 그대로다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 4);
      const shipped = await order(tx, world, 2, '2026-01-01T01:00:00Z');
      await plan(tx, world, shipped);
      const other = await order(tx, world, 3, '2026-01-01T02:00:00Z');
      expect(await confirmedOf(tx, other.lineId)).toBe(2);
      const otherBefore = await shipmentOf(tx, other.shipmentId);
      const services = servicesOn(tx);
      const settle = jest.spyOn(services.outbound.allocationSettler, 'settle');

      await dispatch(tx, services, world, shipped, 2);

      // 출고는 끝에서 한 번 맞춘다 — 그 상자 줄의 (창고, SKU), 판매 가능 수량은 출고 마무리가 다시 계산한다
      expect(settle.mock.calls.map(([keys, cause, , options]) => ({ keys: [...keys], cause, options }))).toEqual([
        {
          keys: [{ warehouseId: world.warehouseId, skuId: world.skuIds[0] }],
          cause: { kind: 'shipment', operation: 'dispatch', shipmentId: shipped.shipmentId },
          options: { sellableByCaller: true },
        },
      ]);
      expect(await confirmedOf(tx, other.lineId)).toBe(2);
      expect((await shipmentOf(tx, other.shipmentId)).reservationVersion).toBe(otherBefore.reservationVersion);
      expect(await driftOf(tx, world)).toMatchObject({ driftedLines: 0, strayReservations: 0 });
    });
  });

  it('전량 취소된 상자에 떠돌이 예약이 남지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 3);
      // 계획된 상자를 통째로 취소한다 — 취소 손질이 planned → draft 로 돌린 뒤 canceled 로 보낸다
      const canceled = await order(tx, world, 3, '2026-01-01T01:00:00Z');
      await plan(tx, world, canceled);
      const waiting = await order(tx, world, 3, '2026-01-01T02:00:00Z');
      expect(await confirmedOf(tx, waiting.lineId)).toBe(0);
      const shipment = await shipmentOf(tx, canceled.shipmentId);
      const [line] = await tx
        .select({ lineVersion: wmsTables.shipmentLines.lineVersion })
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.id, canceled.lineId));

      await servicesOn(tx).outbound.planning.cancelOutstanding(
        canceled.shipmentId,
        {
          expectedManifestVersion: shipment.manifestVersion,
          reason: '전량 취소',
          lines: [{ shipmentLineId: canceled.lineId, expectedLineVersion: line.lineVersion, qty: 3 }],
        },
        key('cancel'),
        world.actor,
        null,
        tx,
      );

      expect((await shipmentOf(tx, canceled.shipmentId)).status).toBe('canceled');
      expect(await confirmedOf(tx, canceled.lineId)).toBe(0);
      expect(await confirmedOf(tx, waiting.lineId)).toBe(3);
      expect(await driftOf(tx, world)).toMatchObject({ driftedLines: 0, strayReservations: 0 });
    });
  });
});
