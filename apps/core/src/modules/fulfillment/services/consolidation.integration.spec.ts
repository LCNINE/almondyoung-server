import { createCheckpointsForTesting } from '@app/authorization';
import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { and, eq, inArray } from 'drizzle-orm';
import * as postgres from 'postgres';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { FULFILLMENT_PERMISSION } from '../../../platform/auth/fulfillment-permissions';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import {
  CONSOLIDATION_RECIPIENT,
  ConsolidationBase,
  consolidationBase,
  consolidationSources,
  createConsolidationSource,
  inRollbackTx,
  makeConsolidationService,
  makeDb,
  makeDbService,
  pendingConsolidationBlockedByWaybill,
  wireLogistics,
  Wired,
} from './__support__';
import { ConsolidationService } from './consolidation.service';
import { canonicalFulfillmentRequestHash, FulfillmentCommandService } from './fulfillment-command.service';
import { FulfillmentInvariantService } from './fulfillment-invariant.service';
import { FulfillmentWorkflowGate } from './fulfillment-workflow-gate.service';
import { ShipmentPlanningService } from './shipment-planning.service';
import { assembleBoxWithdrawal } from './__support__/box-withdrawal-wiring';
import { seedHandedOverOrder } from './__support__/sellmate-handed-over-fixtures';
import { MetricsService } from '../../inventory/shared/services/metrics.service';
import { setDiscoveredAt } from '../stock-allocation/__support__/allocation-world';
import { StockAllocationJudge } from '../stock-allocation/stock-allocation.judge';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;
const RECIPIENT = CONSOLIDATION_RECIPIENT;

describeIfDb('V2 explicit shipment consolidation (DB integration)', () => {
  jest.setTimeout(120_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let dbService: ReturnType<typeof makeDbService>;
  let wired: Wired;
  let consolidation: ConsolidationService;
  let planning: ShipmentPlanningService;
  const actor = { id: randomUUID(), roles: ['logistics_manager'] };
  const customerId = randomUUID();

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
    dbService = makeDbService(db);
    wired = wireLogistics(dbService, 'v2');
    consolidation = makeConsolidationService(dbService, wired);
    planning = new ShipmentPlanningService(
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
  });

  afterAll(async () => {
    await client.end();
  });

  const baseFixture = consolidationBase;
  const createOrderShipment = (
    tx: DbTx,
    base: ConsolidationBase,
    options: Omit<Parameters<typeof createConsolidationSource>[3], 'customerId'> & { customerId?: string },
  ) => createConsolidationSource(tx, wired, base, { ...options, customerId: options.customerId ?? customerId });
  const requestFor = consolidationSources;

  it("carries the most recent order's entrance password onto the consolidated target", async () => {
    await inRollbackTx(db, async (tx) => {
      const base = await baseFixture(tx);
      const older = await createOrderShipment(tx, base, {
        quantity: 3,
        entrancePassword: '#1111',
        orderDate: new Date('2026-08-01T00:00:00.000Z'),
      });
      const newer = await createOrderShipment(tx, base, {
        quantity: 2,
        entrancePassword: '#2222',
        orderDate: new Date('2026-08-03T00:00:00.000Z'),
      });

      const result = await consolidation.consolidate(
        {
          sources: requestFor(older, newer),
          recipientSourceShipmentId: older.shipment.id,
          reason: 'customer approved one box',
        },
        `consolidate-entrance-${randomUUID()}`,
        actor,
        tx,
      );

      const [target] = await tx
        .select()
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, result.targetShipmentId!));
      // 안 이어받으면 이 한 장의 송장으로 나가는 모든 주문이 문 앞에서 막힌다.
      // 값이 갈리면 최신 주문이 이긴다 — 고객이 중간에 바꾼 것으로 해석한다.
      expect(target.entrancePassword).toBe('#2222');
    });
  });

  it('셀메이트 상자가 끼면 합치기를 409 로 거절하고 원본은 draft 로 남긴다', async () => {
    await inRollbackTx(db, async (tx) => {
      const base = await baseFixture(tx);
      const first = await createOrderShipment(tx, base, { quantity: 1 });
      const second = await createOrderShipment(tx, base, { quantity: 1 });
      const dto = {
        sources: requestFor(second, first),
        recipientSourceShipmentId: first.shipment.id,
        reason: 'customer approved one box',
      };

      await seedHandedOverOrder(tx, first.salesOrderId);

      await expect(consolidation.consolidate(dto, `consolidate-${randomUUID()}`, actor, tx)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'SHIPMENT_HANDED_OVER_TO_SELLMATE' }),
      });

      const sources = await tx
        .select()
        .from(wmsTables.shipments)
        .where(inArray(wmsTables.shipments.id, [first.shipment.id, second.shipment.id]));

      expect(sources.map((source) => source.status)).toEqual(['draft', 'draft']);
    });
  });

  it('supersedes two FO shipments into one Draft target and replays the same operation', async () => {
    await inRollbackTx(db, async (tx) => {
      const base = await baseFixture(tx);
      const first = await createOrderShipment(tx, base, { quantity: 3 });
      const second = await createOrderShipment(tx, base, { quantity: 2 });
      const dto = {
        sources: requestFor(second, first),
        recipientSourceShipmentId: first.shipment.id,
        reason: 'customer approved one box',
      };
      const key = `consolidate-${randomUUID()}`;
      const result = await consolidation.consolidate(dto, key, actor, tx);

      expect(result).toMatchObject({ operationStatus: 'completed', targetShipmentId: expect.any(String) });
      expect(result.sourceShipmentIds).toEqual([first.shipment.id, second.shipment.id].sort());
      const sources = await tx
        .select()
        .from(wmsTables.shipments)
        .where(inArray(wmsTables.shipments.id, [first.shipment.id, second.shipment.id]));
      expect(sources.every((source) => source.status === 'superseded' && source.supersededAt)).toBe(true);
      expect(sources.every((source) => source.manifestVersion === 2 && source.reservationVersion === 3)).toBe(true);
      const [target] = await tx
        .select()
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, result.targetShipmentId!));
      expect(target).toMatchObject({
        status: 'draft',
        openedForFulfillmentOrderId: null,
        shippingProfileId: base.profileId,
        manifestVersion: 1,
        reservationVersion: 2,
        recipientSnapshot: RECIPIENT,
      });
      const targetLines = await tx
        .select()
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.shipmentId, target.id));
      expect(targetLines).toHaveLength(2);
      expect(targetLines.reduce((sum, line) => sum + line.qty, 0)).toBe(5);
      expect(targetLines.reduce((sum, line) => sum + line.reservedQty, 0)).toBe(5);
      const confirmed = await tx
        .select()
        .from(wmsTables.stockReservations)
        .where(
          and(
            inArray(
              wmsTables.stockReservations.shipmentLineId,
              targetLines.map((line) => line.id),
            ),
            eq(wmsTables.stockReservations.status, 'confirmed'),
          ),
        );
      expect(confirmed.reduce((sum, row) => sum + row.quantity, 0)).toBe(5);
      const members = await tx
        .select()
        .from(wmsTables.shipmentOperationMembers)
        .where(eq(wmsTables.shipmentOperationMembers.operationId, result.operationId));
      expect(members.filter((member) => member.role === 'source')).toHaveLength(2);
      expect(members.filter((member) => member.role === 'target')).toHaveLength(1);
      const [operation] = await tx
        .select()
        .from(wmsTables.shipmentOperations)
        .where(eq(wmsTables.shipmentOperations.id, result.operationId));
      expect(operation).toMatchObject({ status: 'completed', operatorId: actor.id });
      expect(operation.beforeManifestSnapshot).toBeTruthy();
      expect(operation.afterManifestSnapshot).toBeTruthy();
      const replay = await consolidation.consolidate(dto, key, actor, tx);
      expect(replay).toEqual(result);
    });
  });

  it('K2 특성: 막힘 없는 planned 원본은 대기 없이 superseded 가 된다', async () => {
    await inRollbackTx(db, async (tx) => {
      const base = await baseFixture(tx);
      const plannedSource = await createOrderShipment(tx, base, { quantity: 3 });
      const draftSource = await createOrderShipment(tx, base, { quantity: 2 });
      await tx
        .update(wmsTables.deliveryProfiles)
        .set({
          senderSnapshot: { name: 'Sender' },
          originAddressSnapshot: { address: 'Origin' },
          returnAddressSnapshot: { address: 'Return' },
          carrierAccountRef: 'consolidation-carrier-account',
        })
        .where(eq(wmsTables.deliveryProfiles.id, base.profileId));
      const [draftRow] = await tx
        .select()
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, plannedSource.shipment.id));
      await planning.plan(
        plannedSource.shipment.id,
        {
          shippingProfileId: base.profileId,
          expectedManifestVersion: draftRow.manifestVersion,
          expectedReservationVersion: draftRow.reservationVersion,
        },
        `k2-plan-source-${randomUUID()}`,
        actor,
        tx,
      );
      const [before] = await tx
        .select()
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, plannedSource.shipment.id));
      expect(before.status).toBe('planned');

      const result = await consolidation.consolidate(
        {
          sources: requestFor(plannedSource, draftSource),
          recipientSourceShipmentId: plannedSource.shipment.id,
          reason: 'k2 characterization',
        },
        `k2-consolidate-${randomUUID()}`,
        actor,
        tx,
      );

      expect(result.operationStatus).toBe('completed');
      const [operation] = await tx
        .select()
        .from(wmsTables.shipmentOperations)
        .where(eq(wmsTables.shipmentOperations.id, result.operationId));
      expect(operation.status).toBe('completed');
      const [after] = await tx
        .select()
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, plannedSource.shipment.id));
      expect(after).toMatchObject({ status: 'superseded', recoveryCode: null });
      expect(after.plannedAt).not.toBeNull();
      expect(after.manifestVersion - before.manifestVersion).toBe(1);
      const [target] = await tx
        .select()
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, result.targetShipmentId!));
      expect(target).toMatchObject({ status: 'draft', manifestVersion: 1 });
    });
  });

  it("cancels one source order's consolidated line and replans the surviving target", async () => {
    await inRollbackTx(db, async (tx) => {
      const base = await baseFixture(tx);
      const canceledSource = await createOrderShipment(tx, base, { quantity: 3 });
      const survivingSource = await createOrderShipment(tx, base, { quantity: 2 });
      const consolidated = await consolidation.consolidate(
        {
          sources: requestFor(canceledSource, survivingSource),
          recipientSourceShipmentId: canceledSource.shipment.id,
          reason: 'consolidate before source cancellation',
        },
        `consolidate-before-cancel-${randomUUID()}`,
        actor,
        tx,
      );
      const targetShipmentId = consolidated.targetShipmentId!;
      const targetLines = await tx
        .select()
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.shipmentId, targetShipmentId));
      const canceledTargetLine = targetLines.find(
        (line) => line.fulfillmentOrderItemId === canceledSource.fulfillmentOrderItemId,
      );
      expect(canceledTargetLine).toBeDefined();

      const cancelDto = {
        expectedManifestVersion: consolidated.target!.manifestVersion,
        reason: 'source order canceled after consolidation',
        lines: [
          {
            shipmentLineId: canceledTargetLine!.id,
            expectedLineVersion: canceledTargetLine!.lineVersion,
            qty: canceledTargetLine!.qty,
          },
        ],
      };
      const cancelKey = `cancel-consolidated-source-${randomUUID()}`;
      // #1016 30번: 완료된 합포장의 대상이라는 것은 더 이상 막힘이 아니다 — 대기 없이 그 자리에서 끝난다(스펙 §4.1).
      const cancellation = await planning.cancelOutstanding(targetShipmentId, cancelDto, cancelKey, actor, null, tx);
      expect(cancellation).toMatchObject({ operationStatus: 'completed', shipmentId: targetShipmentId });
      expect(await planning.cancelOutstanding(targetShipmentId, cancelDto, cancelKey, actor, null, tx)).toEqual(
        cancellation,
      );

      const [targetAfterCancellation] = await tx
        .select()
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, targetShipmentId));
      const remainingLines = await tx
        .select()
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.shipmentId, targetShipmentId));
      expect(targetAfterCancellation.status).toBe('draft');
      expect(remainingLines).toHaveLength(1);
      expect(remainingLines[0]).toMatchObject({
        fulfillmentOrderItemId: survivingSource.fulfillmentOrderItemId,
        qty: 2,
        reservedQty: 2,
      });

      const [canceledLineAfter] = await tx
        .select()
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.id, canceledTargetLine!.id));
      const [cancellationTombstone] = await tx
        .select()
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, canceledLineAfter.shipmentId));
      expect(cancellationTombstone).toMatchObject({ status: 'canceled', shippingProfileId: base.profileId });
      expect(canceledLineAfter).toMatchObject({ qty: 3, reservedQty: 0 });

      await tx
        .update(wmsTables.deliveryProfiles)
        .set({
          senderSnapshot: { name: 'Sender' },
          originAddressSnapshot: { address: 'Origin' },
          returnAddressSnapshot: { address: 'Return' },
          carrierAccountRef: 'consolidation-carrier-account',
        })
        .where(eq(wmsTables.deliveryProfiles.id, base.profileId));
      const planned = await planning.plan(
        targetShipmentId,
        {
          shippingProfileId: base.profileId,
          expectedManifestVersion: targetAfterCancellation.manifestVersion,
          expectedReservationVersion: targetAfterCancellation.reservationVersion,
        },
        `replan-after-source-cancel-${randomUUID()}`,
        actor,
        tx,
      );
      expect(planned.shipment).toMatchObject({ shipmentId: targetShipmentId, status: 'planned' });

      const items = await tx
        .select()
        .from(wmsTables.fulfillmentOrderItems)
        .where(
          inArray(wmsTables.fulfillmentOrderItems.id, [
            canceledSource.fulfillmentOrderItemId,
            survivingSource.fulfillmentOrderItemId,
          ]),
        );
      expect(items.find((item) => item.id === canceledSource.fulfillmentOrderItemId)).toMatchObject({
        qty: 3,
        canceledQty: 3,
        reservedQty: 0,
      });
      expect(items.find((item) => item.id === survivingSource.fulfillmentOrderItemId)).toMatchObject({
        qty: 2,
        canceledQty: 0,
        reservedQty: 2,
      });
      await new FulfillmentInvariantService().assertFulfillmentOrders(
        [canceledSource.fulfillmentOrderId, survivingSource.fulfillmentOrderId],
        tx,
      );
    });
  });

  // 스펙 §6.4: 합포장 대상이 planned 여도 «완료된 합포장의 대상»은 막힘이 아니다 — 대기 없이 그 자리에서 끝난다.
  it("cancels one source order's line on a planned consolidated target immediately", async () => {
    await inRollbackTx(db, async (tx) => {
      const base = await baseFixture(tx);
      const canceledSource = await createOrderShipment(tx, base, { quantity: 3 });
      const survivingSource = await createOrderShipment(tx, base, { quantity: 2 });
      const consolidated = await consolidation.consolidate(
        {
          sources: requestFor(canceledSource, survivingSource),
          recipientSourceShipmentId: canceledSource.shipment.id,
          reason: 'consolidate before planning',
        },
        `consolidate-before-plan-${randomUUID()}`,
        actor,
        tx,
      );
      const targetShipmentId = consolidated.targetShipmentId!;
      await tx
        .update(wmsTables.deliveryProfiles)
        .set({
          senderSnapshot: { name: 'Sender' },
          originAddressSnapshot: { address: 'Origin' },
          returnAddressSnapshot: { address: 'Return' },
          carrierAccountRef: 'consolidation-carrier-account',
        })
        .where(eq(wmsTables.deliveryProfiles.id, base.profileId));
      const [draftTarget] = await tx
        .select()
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, targetShipmentId));
      const planned = await planning.plan(
        targetShipmentId,
        {
          shippingProfileId: base.profileId,
          expectedManifestVersion: draftTarget.manifestVersion,
          expectedReservationVersion: draftTarget.reservationVersion,
        },
        `plan-consolidated-target-${randomUUID()}`,
        actor,
        tx,
      );
      expect(planned.shipment).toMatchObject({ shipmentId: targetShipmentId, status: 'planned' });
      const targetLines = await tx
        .select()
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.shipmentId, targetShipmentId));
      const canceledTargetLine = targetLines.find(
        (line) => line.fulfillmentOrderItemId === canceledSource.fulfillmentOrderItemId,
      );

      const cancellation = await planning.cancelOutstanding(
        targetShipmentId,
        {
          expectedManifestVersion: planned.shipment.manifestVersion,
          reason: 'source order canceled after planning',
          lines: [
            {
              shipmentLineId: canceledTargetLine!.id,
              expectedLineVersion: canceledTargetLine!.lineVersion,
              qty: canceledTargetLine!.qty,
            },
          ],
        },
        `cancel-planned-consolidated-${randomUUID()}`,
        actor,
        null,
        tx,
      );

      expect(cancellation).toMatchObject({ operationStatus: 'completed', shipmentId: targetShipmentId });
      const [targetAfter] = await tx
        .select()
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, targetShipmentId));
      expect(targetAfter).toMatchObject({ status: 'draft', plannedAt: null, recoveryCode: null });
      const remainingLines = await tx
        .select()
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.shipmentId, targetShipmentId));
      expect(remainingLines).toHaveLength(1);
      expect(remainingLines[0]).toMatchObject({
        fulfillmentOrderItemId: survivingSource.fulfillmentOrderItemId,
        qty: 2,
        reservedQty: 2,
      });
      await new FulfillmentInvariantService().assertFulfillmentOrders(
        [canceledSource.fulfillmentOrderId, survivingSource.fulfillmentOrderId],
        tx,
      );
    });
  });

  it('coalesces split lines of the same FOI and the merged line receives the same reservation', async () => {
    await inRollbackTx(db, async (tx) => {
      const base = await baseFixture(tx, 6);
      const fixture = await createOrderShipment(tx, base, { quantity: 10 });
      const [reservationBefore] = await tx
        .select()
        .from(wmsTables.stockReservations)
        .where(eq(wmsTables.stockReservations.shipmentLineId, fixture.line.id));
      await tx.update(wmsTables.shipmentLines).set({ qty: 6 }).where(eq(wmsTables.shipmentLines.id, fixture.line.id));
      const earlierCreatedAt = new Date(fixture.line.createdAt.getTime() - 60_000);
      const [secondShipment] = await tx
        .insert(wmsTables.shipments)
        .values({
          warehouseId: base.warehouseId,
          status: 'draft',
          shippingProfileId: base.profileId,
          recipientSnapshot: RECIPIENT,
          openedBy: actor.id,
        })
        .returning();
      await tx.insert(wmsTables.shipmentLines).values({
        shipmentId: secondShipment.id,
        fulfillmentOrderItemId: fixture.fulfillmentOrderItemId,
        skuId: base.skuId,
        qty: 4,
        createdFromLineId: fixture.line.id,
        createdAt: earlierCreatedAt,
      });
      const result = await consolidation.consolidate(
        {
          sources: [
            {
              shipmentId: fixture.shipment.id,
              expectedManifestVersion: fixture.shipment.manifestVersion,
              expectedReservationVersion: fixture.shipment.reservationVersion,
            },
            {
              shipmentId: secondShipment.id,
              expectedManifestVersion: secondShipment.manifestVersion,
              expectedReservationVersion: secondShipment.reservationVersion,
            },
          ],
          recipientSourceShipmentId: fixture.shipment.id,
          reason: 'merge split backorder lines',
        },
        `coalesce-${randomUUID()}`,
        actor,
        tx,
      );

      const [targetLine] = await tx
        .select()
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.shipmentId, result.targetShipmentId!));
      expect(targetLine).toMatchObject({ qty: 10, reservedQty: 6, createdFromLineId: null });
      expect(targetLine.createdAt.getTime()).toBe(earlierCreatedAt.getTime());
      // 예약 행을 옮기지 않는다 — 원본 줄의 행은 떠돌이로 풀리고, 합친 줄이 같은 수량을 새 행으로 받는다
      const [reservationAfter] = await tx
        .select()
        .from(wmsTables.stockReservations)
        .where(eq(wmsTables.stockReservations.id, reservationBefore.id));
      expect(reservationAfter).toMatchObject({ shipmentLineId: fixture.line.id, status: 'released' });
      const targetReservations = await tx
        .select()
        .from(wmsTables.stockReservations)
        .where(
          and(
            eq(wmsTables.stockReservations.shipmentLineId, targetLine.id),
            eq(wmsTables.stockReservations.status, 'confirmed'),
          ),
        );
      expect(targetReservations.map((row) => row.quantity)).toEqual([6]);
    });
  });

  it('keeps the oldest demand moment on a coalesced line (demand_requested_at, falling back to created_at)', async () => {
    await inRollbackTx(db, async (tx) => {
      const base = await baseFixture(tx, 6);
      const fixture = await createOrderShipment(tx, base, { quantity: 10 });
      const demandAt = new Date(fixture.line.createdAt.getTime() - 3_600_000);
      await tx
        .update(wmsTables.shipmentLines)
        .set({ qty: 6, demandRequestedAt: demandAt })
        .where(eq(wmsTables.shipmentLines.id, fixture.line.id));
      // 두 번째 몫은 demand 가 없고 created_at 이 더 늦다 — coalesce 한 값 중 가장 이른 것은 첫 몫의 demandAt
      const [secondShipment] = await tx
        .insert(wmsTables.shipments)
        .values({
          warehouseId: base.warehouseId,
          status: 'draft',
          shippingProfileId: base.profileId,
          recipientSnapshot: RECIPIENT,
          openedBy: actor.id,
        })
        .returning();
      await tx.insert(wmsTables.shipmentLines).values({
        shipmentId: secondShipment.id,
        fulfillmentOrderItemId: fixture.fulfillmentOrderItemId,
        skuId: base.skuId,
        qty: 4,
        createdFromLineId: fixture.line.id,
        createdAt: new Date(fixture.line.createdAt.getTime() - 60_000),
      });
      const result = await consolidation.consolidate(
        {
          sources: [
            {
              shipmentId: fixture.shipment.id,
              expectedManifestVersion: fixture.shipment.manifestVersion,
              expectedReservationVersion: fixture.shipment.reservationVersion,
            },
            {
              shipmentId: secondShipment.id,
              expectedManifestVersion: secondShipment.manifestVersion,
              expectedReservationVersion: secondShipment.reservationVersion,
            },
          ],
          recipientSourceShipmentId: fixture.shipment.id,
          reason: 'merge keeps demand moment',
        },
        `coalesce-demand-${randomUUID()}`,
        actor,
        tx,
      );
      const [targetLine] = await tx
        .select()
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.shipmentId, result.targetShipmentId!));
      expect(targetLine.demandRequestedAt?.getTime()).toBe(demandAt.getTime());
    });
  });

  it('returns only conservative same-recipient groups while allowing mixed sales channels', async () => {
    await inRollbackTx(db, async (tx) => {
      const base = await baseFixture(tx);
      const first = await createOrderShipment(tx, base, { quantity: 1, salesChannel: 'medusa' });
      const second = await createOrderShipment(tx, base, { quantity: 1, salesChannel: 'naver' });
      await createOrderShipment(tx, base, {
        quantity: 1,
        salesChannel: 'coupang',
        recipient: { ...RECIPIENT, detailAddress: 'different unit' },
      });
      await createOrderShipment(tx, base, {
        quantity: 1,
        customerId: randomUUID(),
      });

      const groups = await consolidation.findCandidates(base.warehouseId, first.shipment.id, tx);
      expect(groups).toHaveLength(1);
      expect(groups[0].shipments.map((shipment) => shipment.shipmentId)).toEqual(
        [first.shipment.id, second.shipment.id].sort(),
      );
      expect(groups[0].shipments.flatMap((shipment) => shipment.salesChannels).sort()).toEqual(['medusa', 'naver']);
      const repeated = await consolidation.findCandidates(base.warehouseId, first.shipment.id, tx);
      expect(repeated).toEqual(groups);
    });
  });

  it('requires recipient override scope for mismatched addresses and persists an authorized snapshot', async () => {
    await inRollbackTx(db, async (tx) => {
      const base = await baseFixture(tx);
      const first = await createOrderShipment(tx, base, { quantity: 1 });
      const secondRecipient = { ...RECIPIENT, detailAddress: '202' };
      const second = await createOrderShipment(tx, base, { quantity: 1, recipient: secondRecipient });
      const dto = {
        sources: requestFor(first, second),
        recipientSourceShipmentId: first.shipment.id,
        reason: 'CS approved first address',
      };
      const withoutOverride = new ConsolidationService(
        dbService,
        new FulfillmentCommandService(dbService),
        wired.shipmentReservations,
        new FulfillmentInvariantService(),
        new AuditService(dbService),
        new FulfillmentWorkflowGate(new ConfigService({ FULFILLMENT_WORKFLOW_MODE: 'v2' })),
        createCheckpointsForTesting({ limited: ['fulfillment.shipment.consolidate'] }),
        wired.allocationSettler,
      );
      await expect(
        withoutOverride.consolidate(dto, `override-denied-${randomUUID()}`, { ...actor, roles: ['limited'] }, tx),
      ).rejects.toThrow(`Missing required scope: ${FULFILLMENT_PERMISSION.SHIPMENT_OVERRIDE_RECIPIENT}`);

      const authorized = await consolidation.consolidate(dto, `override-allowed-${randomUUID()}`, actor, tx);
      const [target] = await tx
        .select({ recipient: wmsTables.shipments.recipientSnapshot })
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, authorized.targetShipmentId!));
      expect(target.recipient).toEqual(RECIPIENT);
      const [audit] = await tx
        .select()
        .from(wmsTables.auditLogs)
        .where(and(eq(wmsTables.auditLogs.action, 'shipment.consolidate'), eq(wmsTables.auditLogs.userId, actor.id)));
      expect(audit.metadata).toMatchObject({ reason: dto.reason, sourceShipmentIds: expect.any(Array) });
    });
  });

  it('keeps a blocked operation target-free, then resumes by exact operation ID and refreshes replay', async () => {
    await inRollbackTx(db, async (tx) => {
      const base = await baseFixture(tx);
      const first = await createOrderShipment(tx, base, { quantity: 1 });
      const second = await createOrderShipment(tx, base, { quantity: 1 });
      await tx
        .update(wmsTables.shipments)
        .set({ status: 'planned' })
        .where(eq(wmsTables.shipments.id, first.shipment.id));
      const [waybill] = await tx
        .insert(wmsTables.waybills)
        .values({
          shipmentId: first.shipment.id,
          source: 'manual',
          carrier: 'HANJIN',
          status: 'registered',
          trackingNo: `consolidation-waybill-${randomUUID()}`,
          manifestVersion: first.shipment.manifestVersion,
          recipientHash: canonicalFulfillmentRequestHash(first.shipment.recipientSnapshot),
        })
        .returning();
      const dto = {
        sources: requestFor(first, second),
        recipientSourceShipmentId: first.shipment.id,
        reason: 'wait for waybill void',
      };
      const key = `pending-consolidation-${randomUUID()}`;
      const pending = await consolidation.consolidate(dto, key, actor, tx);
      expect(pending).toMatchObject({
        operationStatus: 'pending',
        targetShipmentId: null,
        blockers: expect.arrayContaining([
          expect.objectContaining({ shipmentId: first.shipment.id, codes: expect.arrayContaining(['ACTIVE_INVOICE']) }),
        ]),
      });
      expect(
        await tx.select().from(wmsTables.shipments).where(eq(wmsTables.shipments.warehouseId, base.warehouseId)),
      ).toHaveLength(2);
      const waitingSources = await tx
        .select()
        .from(wmsTables.shipments)
        .where(inArray(wmsTables.shipments.id, [first.shipment.id, second.shipment.id]));
      expect(
        waitingSources.every(
          (shipment) => shipment.status === 'recovery_required' && shipment.recoveryCode === 'CONSOLIDATION_PENDING',
        ),
      ).toBe(true);
      await expect(consolidation.consolidate(dto, `second-pending-${randomUUID()}`, actor, tx)).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'CONSOLIDATION_ALREADY_PENDING',
          operationId: pending.operationId,
        }),
      });
      const waitingOrders = await tx
        .select({ status: wmsTables.fulfillmentOrders.status })
        .from(wmsTables.fulfillmentOrders)
        .where(inArray(wmsTables.fulfillmentOrders.id, [first.fulfillmentOrderId, second.fulfillmentOrderId]));
      expect(waitingOrders.every((order) => order.status === 'recovery_required')).toBe(true);

      await tx
        .update(wmsTables.waybills)
        .set({ status: 'voided', voidedAt: new Date() })
        .where(eq(wmsTables.waybills.id, waybill.id));
      const completed = await consolidation.resumePending(pending.operationId, tx);
      expect(completed).toMatchObject({
        operationId: pending.operationId,
        operationStatus: 'completed',
        targetShipmentId: expect.any(String),
      });
      const resumedOrders = await tx
        .select({ status: wmsTables.fulfillmentOrders.status })
        .from(wmsTables.fulfillmentOrders)
        .where(inArray(wmsTables.fulfillmentOrders.id, [first.fulfillmentOrderId, second.fulfillmentOrderId]));
      expect(resumedOrders.every((order) => order.status === 'ready')).toBe(true);
      const replay = await consolidation.consolidate(dto, key, actor, tx);
      expect(replay).toEqual(completed);
      const members = await tx
        .select()
        .from(wmsTables.shipmentOperationMembers)
        .where(eq(wmsTables.shipmentOperationMembers.operationId, pending.operationId));
      expect(members.filter((member) => member.role === 'source')).toHaveLength(2);
      expect(members.filter((member) => member.role === 'target')).toHaveLength(1);
    });
  });

  it('rolls back manifests, lineage and command claim when required audit fails', async () => {
    const committed = await db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as DbTx;
      const base = await baseFixture(tx);
      const first = await createOrderShipment(tx, base, { quantity: 1 });
      const second = await createOrderShipment(tx, base, { quantity: 1 });
      return { base, first, second };
    });
    const failingAudit = new ConsolidationService(
      dbService,
      new FulfillmentCommandService(dbService),
      wired.shipmentReservations,
      new FulfillmentInvariantService(),
      { logUserActionRequired: () => Promise.reject(new Error('required audit unavailable')) } as never,
      new FulfillmentWorkflowGate(new ConfigService({ FULFILLMENT_WORKFLOW_MODE: 'v2' })),
      createCheckpointsForTesting(),
      wired.allocationSettler,
    );
    const key = `audit-rollback-${randomUUID()}`;
    await expect(
      failingAudit.consolidate(
        {
          sources: requestFor(committed.first, committed.second),
          recipientSourceShipmentId: committed.first.shipment.id,
          reason: 'must audit atomically',
        },
        key,
        actor,
      ),
    ).rejects.toThrow('required audit unavailable');

    const shipments = await db
      .select()
      .from(wmsTables.shipments)
      .where(eq(wmsTables.shipments.warehouseId, committed.base.warehouseId));
    expect(shipments).toHaveLength(2);
    expect(shipments.every((shipment) => shipment.status === 'draft')).toBe(true);
    expect(
      await db.select().from(wmsTables.shipmentOperations).where(eq(wmsTables.shipmentOperations.idempotencyKey, key)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(wmsTables.fulfillmentCommandRequests)
        .where(eq(wmsTables.fulfillmentCommandRequests.idempotencyKey, key)),
    ).toHaveLength(0);
  });

  it('serializes different-key concurrent consolidation so only one target is created', async () => {
    const committed = await db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as DbTx;
      const base = await baseFixture(tx);
      const first = await createOrderShipment(tx, base, { quantity: 1 });
      const second = await createOrderShipment(tx, base, { quantity: 1 });
      return { base, first, second };
    });
    const firstConnection = makeDb(DATABASE_URL as string);
    const secondConnection = makeDb(DATABASE_URL as string);
    const serviceFor = (database: PostgresJsDatabase<typeof wmsSchema>) => {
      const serviceDb = makeDbService(database);
      const logistics = wireLogistics(serviceDb, 'v2');
      return new ConsolidationService(
        serviceDb,
        new FulfillmentCommandService(serviceDb),
        logistics.shipmentReservations,
        new FulfillmentInvariantService(),
        new AuditService(serviceDb),
        new FulfillmentWorkflowGate(new ConfigService({ FULFILLMENT_WORKFLOW_MODE: 'v2' })),
        createCheckpointsForTesting(),
        logistics.allocationSettler,
      );
    };
    const dto = {
      sources: requestFor(committed.first, committed.second),
      recipientSourceShipmentId: committed.first.shipment.id,
      reason: 'concurrent explicit consolidation',
    };
    try {
      const settled = await Promise.allSettled([
        serviceFor(firstConnection.db).consolidate(dto, `concurrent-a-${randomUUID()}`, actor),
        serviceFor(secondConnection.db).consolidate(dto, `concurrent-b-${randomUUID()}`, actor),
      ]);
      expect(settled.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(settled.filter((result) => result.status === 'rejected')).toHaveLength(1);
      const sourceMembers = await db
        .select({ operationId: wmsTables.shipmentOperationMembers.operationId })
        .from(wmsTables.shipmentOperationMembers)
        .innerJoin(
          wmsTables.shipmentOperations,
          eq(wmsTables.shipmentOperations.id, wmsTables.shipmentOperationMembers.operationId),
        )
        .where(
          and(
            inArray(wmsTables.shipmentOperationMembers.shipmentId, [
              committed.first.shipment.id,
              committed.second.shipment.id,
            ]),
            eq(wmsTables.shipmentOperationMembers.role, 'source'),
            eq(wmsTables.shipmentOperations.type, 'consolidate'),
          ),
        );
      const operationIds = [...new Set(sourceMembers.map((member) => member.operationId))];
      expect(operationIds).toHaveLength(1);
      const targetMembers = await db
        .select({ shipmentId: wmsTables.shipmentOperationMembers.shipmentId })
        .from(wmsTables.shipmentOperationMembers)
        .where(
          and(
            eq(wmsTables.shipmentOperationMembers.operationId, operationIds[0]),
            eq(wmsTables.shipmentOperationMembers.role, 'target'),
          ),
        );
      expect(targetMembers).toHaveLength(1);
    } finally {
      await firstConnection.sql.end();
      await secondConnection.sql.end();
    }
  });

  it('findPendingOperationIdForSource: 대기 중 합포장의 원본이면 그 작업, 끝나면 null', async () => {
    await inRollbackTx(db, async (tx) => {
      const p = await pendingConsolidationBlockedByWaybill(tx, wired, consolidation, customerId);
      expect(await consolidation.findPendingOperationIdForSource(p.first.shipment.id, tx)).toBe(p.operationId);
      expect(await consolidation.findPendingOperationIdForSource(p.second.shipment.id, tx)).toBe(p.operationId);
      await p.voidWaybill();
      await consolidation.resumePending(p.operationId, tx);
      expect(await consolidation.findPendingOperationIdForSource(p.first.shipment.id, tx)).toBeNull();
    });
  });

  it('resumeReadiness·tryResumePending: 송장이 막는 동안은 blocked, 송장을 취소하면 completed, 다시 부르면 already_completed', async () => {
    await inRollbackTx(db, async (tx) => {
      const p = await pendingConsolidationBlockedByWaybill(tx, wired, consolidation, customerId);

      const blocked = await consolidation.resumeReadiness(p.operationId, tx);
      expect(blocked?.blockers).toEqual([
        expect.objectContaining({ shipmentId: p.first.shipment.id, codes: expect.arrayContaining(['ACTIVE_INVOICE']) }),
      ]);
      expect(blocked?.sources.map((s) => [s.status, s.recoveryCode])).toEqual([
        ['recovery_required', 'CONSOLIDATION_PENDING'],
        ['recovery_required', 'CONSOLIDATION_PENDING'],
      ]);
      expect(await consolidation.tryResumePending(p.operationId, tx)).toBe('blocked');

      await p.voidWaybill();
      expect((await consolidation.resumeReadiness(p.operationId, tx))?.blockers).toEqual([]);
      expect(await consolidation.tryResumePending(p.operationId, tx)).toBe('completed');
      expect(await consolidation.resumeReadiness(p.operationId, tx)).toBeNull();
      expect(await consolidation.tryResumePending(p.operationId, tx)).toBe('already_completed');
    });
  });

  /** 합포장은 대상 상자에 줄을 만들고 원본을 superseded 로 바꾼 뒤 맞춘다 — 예약 행을 옮기지 않는다 (재고 배정 설계 §4·§11) */
  describe('합포장 뒤 배정 맞추기', () => {
    async function driftOf(tx: DbTx, base: ConsolidationBase) {
      const judge = new StockAllocationJudge(makeDbService(db), {
        setStockAllocationDrift: () => undefined,
      } as unknown as MetricsService);
      const summary = await judge.judgeIn(tx, [{ warehouseId: base.warehouseId, skuId: base.skuId }]);
      return { driftedLines: summary.driftedLines, strayReservations: summary.strayReservations };
    }

    async function confirmedOn(tx: DbTx, lineIds: string[]): Promise<number> {
      const rows = await tx
        .select({ quantity: wmsTables.stockReservations.quantity })
        .from(wmsTables.stockReservations)
        .where(
          and(
            inArray(wmsTables.stockReservations.shipmentLineId, lineIds),
            eq(wmsTables.stockReservations.status, 'confirmed'),
          ),
        );
      return rows.reduce((total, row) => total + row.quantity, 0);
    }

    it('합포장 뒤 대상 줄의 예약 = 원본 줄 예약의 합이고 떠돌이가 없다', async () => {
      await inRollbackTx(db, async (tx) => {
        const base = await baseFixture(tx, 4);
        const first = await createOrderShipment(tx, base, { quantity: 3 });
        const second = await createOrderShipment(tx, base, { quantity: 2 });
        // 재고 4 — 먼저 발견한 첫 주문이 3, 둘째가 1
        const sourceLineIds = [first.line.id, second.line.id];
        expect(await confirmedOn(tx, [first.line.id])).toBe(3);
        expect(await confirmedOn(tx, [second.line.id])).toBe(1);

        const result = await consolidation.consolidate(
          {
            sources: requestFor(first, second),
            recipientSourceShipmentId: first.shipment.id,
            reason: 'customer approved one box',
          },
          `consolidate-settle-${randomUUID()}`,
          actor,
          tx,
        );

        const byItem = new Map(result.target!.lines.map((line) => [line.fulfillmentOrderItemId, line]));
        expect(byItem.get(first.fulfillmentOrderItemId)).toMatchObject({ qty: 3, reservedQty: 3 });
        expect(byItem.get(second.fulfillmentOrderItemId)).toMatchObject({ qty: 2, reservedQty: 1 });
        expect(
          await confirmedOn(
            tx,
            result.target!.lines.map((line) => line.id),
          ),
        ).toBe(4);
        expect(await confirmedOn(tx, sourceLineIds)).toBe(0);
        const sourceLines = await tx
          .select({ reservedQty: wmsTables.shipmentLines.reservedQty })
          .from(wmsTables.shipmentLines)
          .where(inArray(wmsTables.shipmentLines.id, sourceLineIds));
        expect(sourceLines.map((line) => line.reservedQty)).toEqual([0, 0]);
        expect(await driftOf(tx, base)).toEqual({ driftedLines: 0, strayReservations: 0 });
      });
    });

    it('원본이 planned 였으면 고정분이 수요 줄로 돌아와 먼저 발견한 대기 주문이 먼저 받고, 결과에 그대로 드러난다', async () => {
      await inRollbackTx(db, async (tx) => {
        // 재고 3. 계획한 상자(3)가 전부 쥐고 있어, 먼저 발견한 다른 고객의 주문(2)이 기다린다
        const base = await baseFixture(tx, 3);
        const planned = await createOrderShipment(tx, base, { quantity: 3 });
        await tx
          .update(wmsTables.shipments)
          .set({ status: 'planned', plannedAt: new Date() })
          .where(eq(wmsTables.shipments.id, planned.shipment.id));
        const waiting = await createOrderShipment(tx, base, { quantity: 2, customerId: randomUUID() });
        await setDiscoveredAt(tx, waiting.salesOrderId, '2020-01-01T00:00:00Z');
        const draft = await createOrderShipment(tx, base, { quantity: 1 });
        expect(await confirmedOn(tx, [waiting.line.id])).toBe(0);
        expect(await driftOf(tx, base)).toEqual({ driftedLines: 0, strayReservations: 0 });

        const result = await consolidation.consolidate(
          {
            sources: requestFor(planned, draft),
            recipientSourceShipmentId: planned.shipment.id,
            reason: 'customer approved one box',
          },
          `consolidate-planned-${randomUUID()}`,
          actor,
          tx,
        );

        // 고정분 3 이 풀려 발견 순으로 다시 나뉜다 — 대기 주문 2, 합친 상자의 계획했던 항목 1, 나머지 0
        expect(result.operationStatus).toBe('completed');
        const byItem = new Map(result.target!.lines.map((line) => [line.fulfillmentOrderItemId, line]));
        expect(byItem.get(planned.fulfillmentOrderItemId)).toMatchObject({ qty: 3, reservedQty: 1 });
        expect(byItem.get(draft.fulfillmentOrderItemId)).toMatchObject({ qty: 1, reservedQty: 0 });
        expect(result.target).toMatchObject({ status: 'draft' });
        expect(await confirmedOn(tx, [waiting.line.id])).toBe(2);
        expect(await driftOf(tx, base)).toEqual({ driftedLines: 0, strayReservations: 0 });
      });
    });

    it('막혀 기다리던 합포장을 재개하면 끝나는 자리에서 맞춘다', async () => {
      await inRollbackTx(db, async (tx) => {
        const p = await pendingConsolidationBlockedByWaybill(tx, wired, consolidation, customerId);
        await p.voidWaybill();

        const result = await consolidation.resumePending(p.operationId, tx);

        expect(result.operationStatus).toBe('completed');
        expect(result.target!.lines.map((line) => line.reservedQty)).toEqual([1, 1]);
        expect(await confirmedOn(tx, [p.first.line.id, p.second.line.id])).toBe(0);
        expect(await driftOf(tx, p.base)).toEqual({ driftedLines: 0, strayReservations: 0 });
      });
    });
  });
});
