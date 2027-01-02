import { isPreparationBlocked } from './outbound-preparation-result';
import { randomUUID } from 'crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { FULFILLMENT_PERMISSION } from '../../../platform/auth/fulfillment-permissions';
import { inRollbackTx, makeDb, seedPickableShipment, seedShipmentForExistingStock } from './__support__';
import { addSecondSimpleOutboundLine } from './__support__/simple-outbound-fixtures';
import { grantedPermissionDecision } from './__support__/force-dispatch-decision';
import { assembleOutbound, assembleSimpleOutbound, startBatchFor } from './__support__/simple-outbound-wiring';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('SimpleOutboundService.prepare', () => {
  const { sql, db } = makeDb(DATABASE_URL as string);

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it('배치를 시작(배정·세션)하고 피커 claim 까지 세운다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);
      const actor = { id: fixture.actorId, roles: ['logistics_worker'] };

      const contextPrepared = await service.prepare(fixture.shipmentId, actor, `prep-${randomUUID()}`, tx);
      if (contextPrepared.outcome !== 'ready') throw new Error('Expected ready preparation');
      const context = contextPrepared.context;

      expect(context.batchId).toBe(fixture.batchId);
      expect(context.workItemId).toBe(fixture.workItemId);
      expect(context.sessionId).toBeTruthy();

      const [workItem] = await tx
        .select()
        .from(wmsTables.outboundBatchWorkItems)
        .where(eq(wmsTables.outboundBatchWorkItems.id, fixture.workItemId))
        .limit(1);
      expect(workItem.status).toBe('picking');
      expect(workItem.pickerId).toBe(actor.id);
      expect(context.leaseVersion).toBe(workItem.leaseVersion);

      const [allocation] = await tx
        .select()
        .from(wmsTables.pickingSourceAllocations)
        .where(eq(wmsTables.pickingSourceAllocations.workItemId, context.workItemId))
        .limit(1);
      expect(allocation.shipmentLineId).toBe(fixture.shipmentLineId);
      expect(allocation.sourceLocationId).toBe(fixture.locationId);
      expect(allocation.qty).toBe(fixture.qty);
    });
  });

  it('두 번 불러도 같은 세션을 재사용한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);
      const actor = { id: fixture.actorId, roles: ['logistics_worker'] };

      const firstPrepared = await service.prepare(fixture.shipmentId, actor, `prep-a-${randomUUID()}`, tx);
      if (firstPrepared.outcome !== 'ready') throw new Error('Expected ready preparation');
      const first = firstPrepared.context;
      const secondPrepared = await service.prepare(fixture.shipmentId, actor, `prep-b-${randomUUID()}`, tx);
      if (secondPrepared.outcome !== 'ready') throw new Error('Expected ready preparation');
      const second = secondPrepared.context;

      expect(second.sessionId).toBe(first.sessionId);
      expect(second.leaseVersion).toBe(first.leaseVersion);
    });
  });

  it('배치에 없는 shipment 는 409 로 거부한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx);
      await tx
        .delete(wmsTables.outboundBatchWorkItems)
        .where(eq(wmsTables.outboundBatchWorkItems.id, fixture.workItemId));
      const service = assembleSimpleOutbound(tx);

      await expect(
        service.prepare(
          fixture.shipmentId,
          { id: fixture.actorId, roles: ['logistics_worker'] },
          `prep-${randomUUID()}`,
          tx,
        ),
      ).rejects.toMatchObject({ response: { code: 'SIMPLE_OUTBOUND_WORK_ITEM_MISSING' } });
    });
  });

  // 창고에 aggregate_then_sort/pick_to_tote 가 켜지면 관리자가 그 방식의 배치를 만들 수 있다.
  // 단순출고는 DiscretePickingStrategy 절차만 재현하므로 plan 을 만들기 전에 거절해야 한다.
  it('개별피킹이 아닌 배치는 409 SIMPLE_OUTBOUND_METHOD_UNSUPPORTED 로 거부한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx);
      // total_picking 을 쓰는 이유: ck_outbound_batches_cart_capacity 가 multi_order 에만
      // cart_capacity NOT NULL 을 요구하므로 한 컬럼만 바꾸면 되는 쪽을 고른다.
      await tx
        .update(wmsTables.outboundBatches)
        .set({ pickingMethod: 'total_picking' })
        .where(eq(wmsTables.outboundBatches.id, fixture.batchId));
      const service = assembleSimpleOutbound(tx);

      await expect(
        service.prepare(
          fixture.shipmentId,
          { id: fixture.actorId, roles: ['logistics_worker'] },
          `prep-${randomUUID()}`,
          tx,
        ),
      ).rejects.toMatchObject({ response: { code: 'SIMPLE_OUTBOUND_METHOD_UNSUPPORTED' } });
    });
  });

  it('다른 작업자가 피킹 중이면 409 로 거부한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);
      // 다른 작업자가 준비해 이 박스를 claim 한다 — 시작 전 배치에 picking 을
      // 손으로 박으면 계획 흡수 전 상태가 된다.
      const otherPrepared = await service.prepare(
        fixture.shipmentId,
        { id: randomUUID(), roles: ['logistics_worker'] },
        `prep-other-${randomUUID()}`,
        tx,
      );
      expect(otherPrepared.outcome).toBe('ready');

      await expect(
        service.prepare(
          fixture.shipmentId,
          { id: fixture.actorId, roles: ['logistics_worker'] },
          `prep-${randomUUID()}`,
          tx,
        ),
      ).rejects.toMatchObject({ response: { code: 'SIMPLE_OUTBOUND_CLAIMED_BY_OTHER' } });
    });
  });

  // 배치 시작은 「작업 시작」 하나뿐이다(스펙 §6). 시작 안 된 배치의 prepare 는 배치를 시작하지 않고 막힌다.
  it('시작 안 된 배치의 prepare 는 BATCH_NOT_STARTED 로 막히고 배정·세션을 만들지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 1);
      const service = assembleSimpleOutbound(tx);

      const prepared = await service.prepare(
        fixture.shipmentId,
        { id: fixture.actorId, roles: ['logistics_worker'] },
        `prep-${randomUUID()}`,
        tx,
      );

      expect(prepared).toMatchObject({
        outcome: 'preparation_blocked',
        code: 'SIMPLE_OUTBOUND_PLAN_INVALIDATED',
        reasonCode: 'BATCH_NOT_STARTED',
        recovery: 'retry_preparation',
        batchId: fixture.batchId,
        invalidatedPlanId: null,
      });
      const [batch] = await tx
        .select({ startedAt: wmsTables.outboundBatches.startedAt })
        .from(wmsTables.outboundBatches)
        .where(eq(wmsTables.outboundBatches.id, fixture.batchId));
      expect(batch.startedAt).toBeNull();
      const allocations = await tx
        .select()
        .from(wmsTables.pickingSourceAllocations)
        .where(eq(wmsTables.pickingSourceAllocations.workItemId, fixture.workItemId));
      expect(allocations).toEqual([]);
      const sessions = await tx
        .select()
        .from(wmsTables.batchInventorySessions)
        .where(eq(wmsTables.batchInventorySessions.batchId, fixture.batchId));
      expect(sessions).toEqual([]);
    });
  });

  // 단독 picker-claim 은 시작 전 배치의 작업 항목도 queued → picking 으로 옮긴다. 인계 전이라 커스터디가
  // 없으므로 그 항목도 시작 대상이다 — 막으면 그 배치는 영영 시작하지 못한다.
  it('시작 전 배치에서 다른 상자가 먼저 picker-claim 됐어도 「작업 시작」이 두 상자를 모두 배정한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 1);
      const [shipment] = await tx
        .select({ shippingProfileId: wmsTables.shipments.shippingProfileId })
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, fixture.shipmentId));
      const sibling = await seedShipmentForExistingStock(
        tx,
        { ...fixture, deliveryProfileId: shipment.shippingProfileId ?? '' },
        1,
      );
      // 두 박스(각 1개)를 같은 로케이션 재고로 채울 수 있게 원장을 2로 올리고, 형제를 같은 배치로 옮긴다.
      await tx
        .update(wmsTables.stockLedgers)
        .set({ qty: 2 })
        .where(
          and(
            eq(wmsTables.stockLedgers.skuId, fixture.skuId),
            eq(wmsTables.stockLedgers.locationId, fixture.locationId),
          ),
        );
      await tx
        .update(wmsTables.outboundBatchWorkItems)
        .set({ batchId: fixture.batchId })
        .where(eq(wmsTables.outboundBatchWorkItems.id, sibling.workItemId));
      const { simple, batches } = assembleOutbound(tx);
      const otherPicker = { id: randomUUID(), roles: ['logistics_worker'] };
      await batches.claimPicker(
        sibling.workItemId,
        { expectedLeaseVersion: 0 },
        `claim-${randomUUID()}`,
        otherPicker,
        tx,
      );
      const [claimed] = await tx
        .select()
        .from(wmsTables.outboundBatchWorkItems)
        .where(eq(wmsTables.outboundBatchWorkItems.id, sibling.workItemId));
      expect(claimed).toMatchObject({ status: 'picking', pickerId: otherPicker.id });

      await startBatchFor(tx, fixture);
      const prepared = await simple.prepare(
        fixture.shipmentId,
        { id: fixture.actorId, roles: ['logistics_worker'] },
        `prep-${randomUUID()}`,
        tx,
      );

      expect(prepared.outcome).toBe('ready');
      const [batch] = await tx
        .select({ startedAt: wmsTables.outboundBatches.startedAt })
        .from(wmsTables.outboundBatches)
        .where(eq(wmsTables.outboundBatches.id, fixture.batchId));
      expect(batch.startedAt).not.toBeNull();
      const allocations = await tx
        .select({
          workItemId: wmsTables.pickingSourceAllocations.workItemId,
          shipmentLineId: wmsTables.pickingSourceAllocations.shipmentLineId,
          qty: wmsTables.pickingSourceAllocations.qty,
        })
        .from(wmsTables.pickingSourceAllocations)
        .where(inArray(wmsTables.pickingSourceAllocations.workItemId, [fixture.workItemId, sibling.workItemId]));
      expect(allocations).toEqual(
        expect.arrayContaining([
          { workItemId: fixture.workItemId, shipmentLineId: fixture.shipmentLineId, qty: 1 },
          { workItemId: sibling.workItemId, shipmentLineId: sibling.shipmentLineId, qty: 1 },
        ]),
      );
      expect(allocations).toHaveLength(2);
      // 형제의 claim 은 그대로 남는다.
      const [siblingAfter] = await tx
        .select()
        .from(wmsTables.outboundBatchWorkItems)
        .where(eq(wmsTables.outboundBatchWorkItems.id, sibling.workItemId));
      expect(siblingAfter).toMatchObject({ status: 'picking', pickerId: otherPicker.id });
    });
  });

  // 스테이션은 박스를 «내려놓고» 다른 송장을 찍는다(스테이션 UI 스펙 U13). 작업자당 피커 점유는 하나라,
  // 앞 박스 점유가 리스(15분) 동안 남으면 다음 박스가 WORKER_ACTIVE_CLAIM_EXISTS 로 막혔다(10-03 실기).
  // 단순출고에서 같은 작업자가 다른 박스를 잡으면 앞 박스의 리스를 지금 끝낸다 — 15분이 지난 것과 같은 상태다.
  describe('같은 작업자가 다른 상자로 옮겨 가면', () => {
    async function twoBoxesInOneBatch(tx: Parameters<Parameters<typeof inRollbackTx>[1]>[0]) {
      const fixture = await seedPickableShipment(tx, 1);
      const [shipment] = await tx
        .select({ shippingProfileId: wmsTables.shipments.shippingProfileId })
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, fixture.shipmentId));
      const sibling = await seedShipmentForExistingStock(
        tx,
        { ...fixture, deliveryProfileId: shipment.shippingProfileId ?? '' },
        1,
      );
      await tx
        .update(wmsTables.stockLedgers)
        .set({ qty: 2 })
        .where(
          and(
            eq(wmsTables.stockLedgers.skuId, fixture.skuId),
            eq(wmsTables.stockLedgers.locationId, fixture.locationId),
          ),
        );
      await tx
        .update(wmsTables.outboundBatchWorkItems)
        .set({ batchId: fixture.batchId })
        .where(eq(wmsTables.outboundBatchWorkItems.id, sibling.workItemId));
      await startBatchFor(tx, fixture);
      return { fixture, sibling };
    }

    async function itemOf(tx: Parameters<Parameters<typeof inRollbackTx>[1]>[0], workItemId: string) {
      const [row] = await tx
        .select()
        .from(wmsTables.outboundBatchWorkItems)
        .where(eq(wmsTables.outboundBatchWorkItems.id, workItemId));
      return row;
    }

    it('앞 상자의 리스를 끝내고 새 상자를 잡는다 — 되돌아가면 반대로', async () => {
      await inRollbackTx(db, async (tx) => {
        const { fixture, sibling } = await twoBoxesInOneBatch(tx);
        const service = assembleSimpleOutbound(tx);
        const actor = { id: fixture.actorId, roles: ['logistics_worker'] };

        const first = await service.prepare(fixture.shipmentId, actor, `prep-a-${randomUUID()}`, tx);
        expect(first.outcome).toBe('ready');
        const holding = await itemOf(tx, fixture.workItemId);

        const second = await service.prepare(sibling.shipmentId, actor, `prep-b-${randomUUID()}`, tx);
        expect(second.outcome).toBe('ready');

        const putDown = await itemOf(tx, fixture.workItemId);
        // 내려놓은 박스: 상태·작업자는 그대로(찍은 수량은 남는다), 리스만 끝났고 버전이 올라 옛 리스로는 못 쓴다.
        expect(putDown).toMatchObject({ status: 'picking', pickerId: actor.id });
        expect((putDown.leaseExpiresAt as Date).getTime()).toBeLessThanOrEqual(Date.now());
        expect(putDown.leaseVersion).toBe(holding.leaseVersion + 1);
        expect(await itemOf(tx, sibling.workItemId)).toMatchObject({ status: 'picking', pickerId: actor.id });

        const back = await service.prepare(fixture.shipmentId, actor, `prep-c-${randomUUID()}`, tx);
        expect(back.outcome).toBe('ready');
        expect(((await itemOf(tx, fixture.workItemId)).leaseExpiresAt as Date).getTime()).toBeGreaterThan(Date.now());
        expect(((await itemOf(tx, sibling.workItemId)).leaseExpiresAt as Date).getTime()).toBeLessThanOrEqual(
          Date.now(),
        );
      });
    });

    it('일반 피커 점유(v2)는 지금처럼 WORKER_ACTIVE_CLAIM_EXISTS 로 거절한다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { fixture, sibling } = await twoBoxesInOneBatch(tx);
        const { simple, batches } = assembleOutbound(tx);
        const actor = { id: fixture.actorId, roles: ['logistics_worker'] };
        expect((await simple.prepare(fixture.shipmentId, actor, `prep-${randomUUID()}`, tx)).outcome).toBe('ready');
        const siblingItem = await itemOf(tx, sibling.workItemId);

        await expect(
          batches.claimPicker(
            sibling.workItemId,
            { expectedLeaseVersion: siblingItem.leaseVersion },
            `claim-${randomUUID()}`,
            actor,
            tx,
          ),
        ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'WORKER_ACTIVE_CLAIM_EXISTS' }) });
      });
    });
  });

  it('내 리스가 만료됐으면 조용히 재-claim 해 연장한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);
      const actor = { id: fixture.actorId, roles: ['logistics_worker'] };

      const firstPrepared = await service.prepare(fixture.shipmentId, actor, `prep-a-${randomUUID()}`, tx);
      if (firstPrepared.outcome !== 'ready') throw new Error('Expected ready preparation');
      const first = firstPrepared.context;

      await tx
        .update(wmsTables.outboundBatchWorkItems)
        .set({ leaseExpiresAt: new Date(Date.now() - 60_000) })
        .where(eq(wmsTables.outboundBatchWorkItems.id, fixture.workItemId));

      const secondPrepared = await service.prepare(fixture.shipmentId, actor, `prep-b-${randomUUID()}`, tx);
      if (secondPrepared.outcome !== 'ready') throw new Error('Expected ready preparation');
      const second = secondPrepared.context;

      expect(second.leaseVersion).toBeGreaterThan(first.leaseVersion);

      const [workItem] = await tx
        .select()
        .from(wmsTables.outboundBatchWorkItems)
        .where(eq(wmsTables.outboundBatchWorkItems.id, fixture.workItemId))
        .limit(1);
      expect(workItem.leaseExpiresAt).not.toBeNull();
      expect((workItem.leaseExpiresAt as Date).getTime()).toBeGreaterThan(Date.now());
    });
  });

  // 리뷰 지적 3(계획 시절): 같은 배치 안의 다른 shipment 가 ready_to_pack 이면 그 shipment 까지
  // 계획 멤버십에 끼어들어 배치 전체가 막혔다. 지금은 ready_to_pack 이 «시작된» 배치에서만 생기고,
  // 시작된 배치의 준비는 자기 작업 항목만 잠그므로 형제 상태와 무관하게 스캔이 흘러야 한다.
  it('배치 안의 다른 shipment 가 ready_to_pack 이어도 queued 항목은 스캔할 수 있다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 1);
      await startBatchFor(tx, fixture);
      const blocker = await seedPickableShipment(tx, 1);
      const service = assembleSimpleOutbound(tx);
      const actor = { id: fixture.actorId, roles: ['logistics_worker'] };
      // 배치를 먼저 시작한다(배정·세션·started_at).
      const prepared = await service.prepare(fixture.shipmentId, actor, `prep-${randomUUID()}`, tx);
      expect(prepared.outcome).toBe('ready');
      // blocker 의 work item 을 시작된 배치로 옮기고 ready_to_pack 으로 둔다. batchId·shipmentId 만
      // FK 라 warehouse 가 달라도 이 이동 자체는 허용된다.
      await tx
        .update(wmsTables.outboundBatchWorkItems)
        .set({
          batchId: fixture.batchId,
          status: 'ready_to_pack',
          pickerId: blocker.actorId,
          pickerClaimedAt: new Date(Date.now() - 60_000),
          pickerReleasedAt: new Date(),
          leaseExpiresAt: null,
        })
        .where(eq(wmsTables.outboundBatchWorkItems.id, blocker.workItemId));

      const state = await service.scan(
        fixture.shipmentId,
        { barcode: fixture.barcode, quantity: 1, actor, idempotencyKey: `scan-${randomUUID()}` },
        tx,
      );
      if (isPreparationBlocked(state)) throw new Error('Expected prepared outbound state');

      expect(state.status).toBe('shipped');
    });
  });
});

describeIfDb('SimpleOutboundService.scan — 피킹', () => {
  const { sql, db } = makeDb(DATABASE_URL as string);

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it('바코드 1개 스캔이 그 라인의 pickedQty 를 올린다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);

      const state = await service.scan(
        fixture.shipmentId,
        {
          barcode: fixture.barcode,
          quantity: 1,
          actor: { id: fixture.actorId, roles: ['logistics_worker'] },
          idempotencyKey: `scan-${randomUUID()}`,
        },
        tx,
      );
      if (isPreparationBlocked(state)) throw new Error('Expected prepared outbound state');

      expect(state.status).toBe('in_progress');
      expect(state.lines).toEqual([
        { shipmentLineId: fixture.shipmentLineId, skuId: fixture.skuId, qty: 2, pickedQty: 1, inspectedQty: 0 },
      ]);
    });
  });

  it('필요 수량을 넘는 스캔은 409 로 거부한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);
      const actor = { id: fixture.actorId, roles: ['logistics_worker'] };

      await expect(
        service.scan(
          fixture.shipmentId,
          { barcode: fixture.barcode, quantity: 3, actor, idempotencyKey: `scan-${randomUUID()}` },
          tx,
        ),
      ).rejects.toMatchObject({ response: { code: 'SIMPLE_OUTBOUND_OVERSCAN' } });
    });
  });

  it('이 송장에 없는 바코드는 찍은 상품 이름과 함께 409 로 거부한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      await startBatchFor(tx, fixture);
      const other = await seedPickableShipment(tx, 1);
      await tx.update(wmsTables.skus).set({ name: '잘못 집은 상품' }).where(eq(wmsTables.skus.id, other.skuId));
      const service = assembleSimpleOutbound(tx);

      await expect(
        service.scan(
          fixture.shipmentId,
          {
            barcode: other.barcode,
            quantity: 1,
            actor: { id: fixture.actorId, roles: ['logistics_worker'] },
            idempotencyKey: `scan-${randomUUID()}`,
          },
          tx,
        ),
      ).rejects.toMatchObject({
        response: { code: 'SIMPLE_OUTBOUND_SKU_NOT_IN_SHIPMENT', scannedSkuName: '잘못 집은 상품' },
      });
    });
  });

  // 리뷰 지적 1: 바코드 해석이 검수(resolveInspectionLine)와 같은 공유 헬퍼를 쓰는지 —
  // 등록된 barcode 문자열이 아니라 SKU 의 UUID 자체(라벨이 QR 로 SKU id 를 인코딩한 경우)로
  // 스캔해도 등록 바코드 스캔과 같은 진행이 나와야 한다.
  it('등록 바코드 대신 SKU UUID 로 스캔해도 같은 pickedQty 로 성공한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);

      const state = await service.scan(
        fixture.shipmentId,
        {
          barcode: fixture.skuId,
          quantity: 1,
          actor: { id: fixture.actorId, roles: ['logistics_worker'] },
          idempotencyKey: `scan-${randomUUID()}`,
        },
        tx,
      );
      if (isPreparationBlocked(state)) throw new Error('Expected prepared outbound state');

      expect(state.status).toBe('in_progress');
      expect(state.lines).toEqual([
        { shipmentLineId: fixture.shipmentLineId, skuId: fixture.skuId, qty: 2, pickedQty: 1, inspectedQty: 0 },
      ]);
    });
  });

  it('아무 것도 해석되지 않는 바코드는 SIMPLE_OUTBOUND_BARCODE_UNKNOWN 으로 거부한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);

      await expect(
        service.scan(
          fixture.shipmentId,
          {
            barcode: `no-such-barcode-${randomUUID()}`,
            quantity: 1,
            actor: { id: fixture.actorId, roles: ['logistics_worker'] },
            idempotencyKey: `scan-${randomUUID()}`,
          },
          tx,
        ),
      ).rejects.toMatchObject({ response: { code: 'SIMPLE_OUTBOUND_BARCODE_UNKNOWN' } });
    });
  });

  // 리뷰 지적 2: 한 라인이 여러 소스 로케이션에서 나올 때 스캔 수량이 여러
  // picking_source_allocations 로 분배되는지 — seedPickableShipment 는 로케이션이
  // 하나뿐이라 이 분배 경로(free<=0 skip, Math.min 산술, 로케이션간 누적)를 어떤
  // 기존 테스트도 밟지 않는다. 공유 픽스처는 건드리지 않고 이 스펙 안에서만
  // 두 번째 로케이션·ledger·allocation·AT_SOURCE 커스터디를 직접 심는다.
  it('한 라인이 두 로케이션에 나뉘어 할당되면 스캔 하나가 두 할당을 모두 소진한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 3);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);
      const actor = { id: fixture.actorId, roles: ['logistics_worker'] };

      // prepare() 먼저 호출해 배치를 시작한다 — 시작이 만든 단일
      // allocation(전체 qty=3, fixture.locationId)을 아래서 둘로 쪼갠다.
      const contextPrepared = await service.prepare(fixture.shipmentId, actor, `prep-${randomUUID()}`, tx);
      if (contextPrepared.outcome !== 'ready') throw new Error('Expected ready preparation');
      const context = contextPrepared.context;

      const [originalAllocation] = await tx
        .select({ id: wmsTables.pickingSourceAllocations.id })
        .from(wmsTables.pickingSourceAllocations)
        .where(
          and(
            eq(wmsTables.pickingSourceAllocations.workItemId, context.workItemId),
            eq(wmsTables.pickingSourceAllocations.shipmentLineId, fixture.shipmentLineId),
          ),
        )
        .limit(1);

      // 원래 할당(qty=3)을 2로 줄여, 나머지 1은 두 번째 로케이션에서 나오도록 강제한다.
      await tx
        .update(wmsTables.pickingSourceAllocations)
        .set({ qty: 2 })
        .where(eq(wmsTables.pickingSourceAllocations.id, originalAllocation.id));
      // session.handedInQty(=3, prepare() 의 HAND_IN 이 기록)와 실제 AT_SOURCE 잔량
      // 합계가 어긋나면 assertConservation 이 막는다 — 새 로케이션에 얹는 1만큼
      // 원래 로케이션의 AT_SOURCE 를 줄여 총량 3을 그대로 지킨다(재고를 늘리는 게
      // 아니라 같은 재고를 두 로케이션으로 재배치하는 시나리오).
      await tx
        .update(wmsTables.batchInventorySessionBalances)
        .set({ qty: 2 })
        .where(
          and(
            eq(wmsTables.batchInventorySessionBalances.sessionId, context.sessionId),
            eq(wmsTables.batchInventorySessionBalances.sourceLocationId, fixture.locationId),
            eq(wmsTables.batchInventorySessionBalances.custodyType, 'AT_SOURCE'),
          ),
        );

      const [location2] = await tx
        .insert(wmsTables.locations)
        .values({ warehouseId: fixture.warehouseId, code: `SPLIT-ZONE-${randomUUID()}`, locationType: 'zone' })
        .returning();
      const [ledger2] = await tx
        .insert(wmsTables.stockLedgers)
        .values({
          skuId: fixture.skuId,
          warehouseId: fixture.warehouseId,
          locationId: location2.id,
          stockState: 'ON_HAND',
          qty: 1,
        })
        .returning();
      await tx.insert(wmsTables.pickingSourceAllocations).values({
        workItemId: context.workItemId,
        shipmentLineId: fixture.shipmentLineId,
        sourceLocationId: location2.id,
        qty: 1,
        sourceStockVersion: ledger2.version,
      });
      // session start() 의 HAND_IN 은 prepare() 시점에 이미 돌아, 그때 있던 단일
      // allocation 만큼만 AT_SOURCE 커스터디를 심었다. 방금 추가한 두 번째
      // 로케이션 할당은 그 HAND_IN 을 다시 타지 않으므로, 같은 모양의 AT_SOURCE
      // 잔량을 이 스펙에서 직접 심어야 스캔이 거기서 꺼내갈 재고가 있다.
      await tx.insert(wmsTables.batchInventorySessionBalances).values({
        sessionId: context.sessionId,
        skuId: fixture.skuId,
        sourceLocationId: location2.id,
        custodyType: 'AT_SOURCE',
        qty: 1,
      });

      const state = await service.scan(
        fixture.shipmentId,
        { barcode: fixture.barcode, quantity: 3, actor, idempotencyKey: `scan-${randomUUID()}` },
        tx,
      );
      if (isPreparationBlocked(state)) throw new Error('Expected prepared outbound state');

      // 이 라인이 유일한 라인이라 스캔 3개로 전량이 찬다 — Task 5 의 settleIfFullyPicked
      // 가 같은 스캔 안에서 완료·검수까지 이어붙이므로 inspectedQty 도 3으로 찬다.
      // 이 테스트의 본래 관심사(두 로케이션 분배)는 아래 balances 검증이 커버한다.
      expect(state.lines).toEqual([
        { shipmentLineId: fixture.shipmentLineId, skuId: fixture.skuId, qty: 3, pickedQty: 3, inspectedQty: 3 },
      ]);

      const balances = await tx
        .select({
          sourceLocationId: wmsTables.batchInventorySessionBalances.sourceLocationId,
          qty: wmsTables.batchInventorySessionBalances.qty,
        })
        .from(wmsTables.batchInventorySessionBalances)
        .where(
          and(
            eq(wmsTables.batchInventorySessionBalances.sessionId, context.sessionId),
            eq(wmsTables.batchInventorySessionBalances.shipmentLineId, fixture.shipmentLineId),
          ),
        );

      const bySourceLocation = new Map<string | null, number>();
      for (const row of balances) {
        bySourceLocation.set(row.sourceLocationId, (bySourceLocation.get(row.sourceLocationId) ?? 0) + row.qty);
      }
      expect(bySourceLocation.size).toBe(2);
      expect(bySourceLocation.get(fixture.locationId)).toBe(2);
      expect(bySourceLocation.get(location2.id)).toBe(1);
    });
  });
});

describeIfDb('SimpleOutboundService.scan — 완결', () => {
  const { sql, db } = makeDb(DATABASE_URL as string);

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it('마지막 스캔에서 완료·검수·출고까지 한 번에 끝난다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);
      const actor = { id: fixture.actorId, roles: ['logistics_worker'] };

      const first = await service.scan(
        fixture.shipmentId,
        { barcode: fixture.barcode, quantity: 1, actor, idempotencyKey: `scan-a-${randomUUID()}` },
        tx,
      );
      if (isPreparationBlocked(first)) throw new Error('Expected prepared outbound state');
      expect(first.status).toBe('in_progress');

      const second = await service.scan(
        fixture.shipmentId,
        { barcode: fixture.barcode, quantity: 1, actor, idempotencyKey: `scan-b-${randomUUID()}` },
        tx,
      );
      if (isPreparationBlocked(second)) throw new Error('Expected prepared outbound state');

      expect(second.status).toBe('shipped');
      expect(second.dispatchAttemptId).not.toBeNull();
      expect(second.lines[0]).toMatchObject({ qty: 2, pickedQty: 2, inspectedQty: 2 });

      const [shipment] = await tx
        .select()
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, fixture.shipmentId))
        .limit(1);
      expect(shipment.status).toBe('shipped');

      // 리뷰 지적 5(design spec §9): 단순출고가 존재하는 이유 — 검수·완료 상태만 보고
      // 원장(SHIP 이벤트)과 예약 소진을 안 보면, 상태는 맞는데 재고가 안 빠지는
      // 회귀를 놓친다. assertOutboundV2Checkpoint 는 여러 shipment/holder 를 넘나드는
      // dispatch 시나리오용이라 이 단일 라인 픽스처엔 맞지 않아, 직접 단언한다.
      const shipEvents = await tx
        .select()
        .from(wmsTables.stockEvents)
        .where(
          and(
            eq(wmsTables.stockEvents.skuId, fixture.skuId),
            eq(wmsTables.stockEvents.transitionType, 'SHIP'),
            eq(wmsTables.stockEvents.fromWarehouseId, fixture.warehouseId),
          ),
        );
      expect(shipEvents).toHaveLength(1);
      expect(shipEvents[0].quantity).toBe(fixture.qty);

      const [reservation] = await tx
        .select()
        .from(wmsTables.stockReservations)
        .where(eq(wmsTables.stockReservations.shipmentLineId, fixture.shipmentLineId));
      expect(reservation.status).toBe('released');
    });
  });

  it('한 번 스캔으로 전량이면 그 스캔에서 바로 출고된다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);

      const state = await service.scan(
        fixture.shipmentId,
        {
          barcode: fixture.barcode,
          quantity: 2,
          actor: { id: fixture.actorId, roles: ['logistics_worker'] },
          idempotencyKey: `scan-${randomUUID()}`,
        },
        tx,
      );
      if (isPreparationBlocked(state)) throw new Error('Expected prepared outbound state');

      expect(state.status).toBe('shipped');
      expect(state.workItemStatus).toBe('completed');
    });
  });

  it('같은 idempotency-key 재요청은 이중 계상하지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);
      const actor = { id: fixture.actorId, roles: ['logistics_worker'] };
      const key = `scan-retry-${randomUUID()}`;

      const first = await service.scan(
        fixture.shipmentId,
        { barcode: fixture.barcode, quantity: 1, actor, idempotencyKey: key },
        tx,
      );
      if (isPreparationBlocked(first)) throw new Error('Expected prepared outbound state');
      const replay = await service.scan(
        fixture.shipmentId,
        { barcode: fixture.barcode, quantity: 1, actor, idempotencyKey: key },
        tx,
      );
      if (isPreparationBlocked(replay)) throw new Error('Expected prepared outbound state');

      expect(replay).toEqual(first);
      const [line] = await tx
        .select()
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.id, fixture.shipmentLineId))
        .limit(1);
      expect(line.inspectedQty).toBe(0);
    });
  });
});

describeIfDb('SimpleOutboundService.forceComplete', () => {
  const { sql, db } = makeDb(DATABASE_URL as string);

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  const authorization = grantedPermissionDecision(FULFILLMENT_PERMISSION.DISPATCH_FORCE);

  const stationAuthorization = grantedPermissionDecision(FULFILLMENT_PERMISSION.DISPATCH_STATION_FORCE);

  it('스테이션 강제출고 판정으로도 남은 수량을 채워 출고한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);
      const actor = { id: fixture.actorId, roles: ['logistics_worker'] };

      const state = await service.forceComplete(
        fixture.shipmentId,
        {
          reason: 'station_force_command',
          actor,
          idempotencyKey: `force-${randomUUID()}`,
          authorization: stationAuthorization,
        },
        tx,
      );
      if (isPreparationBlocked(state)) throw new Error('Expected prepared outbound state');
      expect(state.status).toBe('shipped');

      // 스펙 U15 — 사후 감사 검토가 유일한 방어선이다. 작업자 강제는 station 스코프로 남아야 하고,
      // 누군가 dispatch.force 로 정규화하면 이 단언이 깨진다.
      const [auditRow] = await tx
        .select({ metadata: wmsTables.auditLogs.metadata })
        .from(wmsTables.auditLogs)
        .where(
          and(
            eq(wmsTables.auditLogs.action, 'shipment.dispatch.force'),
            eq(wmsTables.auditLogs.userId, fixture.actorId),
          ),
        )
        .limit(1);
      expect(auditRow?.metadata).toMatchObject({
        authorization: {
          scope: FULFILLMENT_PERMISSION.DISPATCH_STATION_FORCE,
          granted: true,
          source: 'permission_guard',
        },
      });
    });
  });

  it('간편 강제 출고는 사유 코드 없이 긴 사유 글 그대로 작업 기록에 남는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);
      const actor = { id: fixture.actorId, roles: ['logistics_worker'] };
      const reason = '가'.repeat(300);

      await service.forceComplete(
        fixture.shipmentId,
        { reason, actor, idempotencyKey: `force-${randomUUID()}`, authorization },
        tx,
      );

      const rows = await tx
        .select({
          reason: wmsTables.shipmentOperations.reason,
          reasonCode: wmsTables.shipmentOperations.reasonCode,
          requestChannel: wmsTables.shipmentOperations.requestChannel,
          status: wmsTables.shipmentOperations.status,
        })
        .from(wmsTables.shipmentOperations)
        .innerJoin(
          wmsTables.shipmentOperationMembers,
          eq(wmsTables.shipmentOperationMembers.operationId, wmsTables.shipmentOperations.id),
        )
        .where(
          and(
            eq(wmsTables.shipmentOperationMembers.shipmentId, fixture.shipmentId),
            eq(wmsTables.shipmentOperations.type, 'force_dispatch'),
          ),
        );
      expect(rows).toEqual([{ reason, reasonCode: null, requestChannel: null, status: 'completed' }]);
    });
  });

  it('uuid 가 아닌 CS 번호로도 강제 출고되고 작업 기록 칸은 비며 감사 로그에는 그대로 남는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);
      const actor = { id: fixture.actorId, roles: ['logistics_worker'] };

      const state = await service.forceComplete(
        fixture.shipmentId,
        { reason: '스캔 생략', csCaseId: 'CS-1234', actor, idempotencyKey: `force-${randomUUID()}`, authorization },
        tx,
      );
      if (isPreparationBlocked(state)) throw new Error('Expected prepared outbound state');
      expect(state.status).toBe('shipped');

      const [operation] = await tx
        .select({ csCaseId: wmsTables.shipmentOperations.csCaseId })
        .from(wmsTables.shipmentOperations)
        .innerJoin(
          wmsTables.shipmentOperationMembers,
          eq(wmsTables.shipmentOperationMembers.operationId, wmsTables.shipmentOperations.id),
        )
        .where(
          and(
            eq(wmsTables.shipmentOperationMembers.shipmentId, fixture.shipmentId),
            eq(wmsTables.shipmentOperations.type, 'force_dispatch'),
          ),
        );
      expect(operation.csCaseId).toBeNull();
      const [auditRow] = await tx
        .select({ metadata: wmsTables.auditLogs.metadata })
        .from(wmsTables.auditLogs)
        .where(
          and(
            eq(wmsTables.auditLogs.action, 'shipment.dispatch.force'),
            eq(wmsTables.auditLogs.userId, fixture.actorId),
          ),
        )
        .limit(1);
      expect(auditRow?.metadata).toMatchObject({ csCaseId: 'CS-1234' });
    });
  });

  it('미피킹 수량을 강제로 채워 출고한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);
      const actor = { id: fixture.actorId, roles: ['logistics_worker'] };

      await service.scan(
        fixture.shipmentId,
        { barcode: fixture.barcode, quantity: 1, actor, idempotencyKey: `scan-${randomUUID()}` },
        tx,
      );

      const state = await service.forceComplete(
        fixture.shipmentId,
        {
          reason: '재고 실물 확인 후 스캔 생략',
          actor,
          idempotencyKey: `force-${randomUUID()}`,
          authorization,
        },
        tx,
      );
      if (isPreparationBlocked(state)) throw new Error('Expected prepared outbound state');

      expect(state.status).toBe('shipped');
      const [line] = await tx
        .select()
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.id, fixture.shipmentLineId))
        .limit(1);
      expect(line.inspectedQty).toBe(2);
      expect(line.forced).toBe(true);

      // 리뷰 지적 5: forceComplete 도 scan 과 같은 dispatch 경로(inspectShipmentLines →
      // 자동 dispatch)를 타므로 같은 원장 효과를 낸다 — 스캔 생략 경로가 이 보장을
      // 우회하지 않는지 여기서도 직접 확인한다.
      const shipEvents = await tx
        .select()
        .from(wmsTables.stockEvents)
        .where(
          and(
            eq(wmsTables.stockEvents.skuId, fixture.skuId),
            eq(wmsTables.stockEvents.transitionType, 'SHIP'),
            eq(wmsTables.stockEvents.fromWarehouseId, fixture.warehouseId),
          ),
        );
      expect(shipEvents).toHaveLength(1);
      expect(shipEvents[0].quantity).toBe(fixture.qty);

      const [reservation] = await tx
        .select()
        .from(wmsTables.stockReservations)
        .where(eq(wmsTables.stockReservations.shipmentLineId, fixture.shipmentLineId));
      expect(reservation.status).toBe('released');
    });
  });

  it('강제출고 스코프가 없으면 403 이다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 1);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);

      await expect(
        service.forceComplete(
          fixture.shipmentId,
          {
            reason: '권한 없음 확인',
            actor: { id: fixture.actorId, roles: ['logistics_worker'] },
            idempotencyKey: `force-${randomUUID()}`,
            authorization: undefined,
          },
          tx,
        ),
      ).rejects.toMatchObject({ response: { code: 'FULFILLMENT_DISPATCH_FORCE_FORBIDDEN' } });
    });
  });
});

describeIfDb('SimpleOutboundService.scan — 두 라인', () => {
  const { sql, db } = makeDb(DATABASE_URL as string);

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  // 리뷰 지적 6: 모든 기존 픽스처가 라인 하나뿐이라 settleIfFullyPicked 의
  // "라인 A 는 다 찼지만 라인 B 는 아직 → return null" 분기(completePick 을 막는
  // 그 자체)를 어떤 테스트도 밟지 않았다. 두 라인 shipment 로 그 분기를 직접 검증한다.
  it('한 라인만 다 찬 상태에서는 완료·출고되지 않고, 나머지 라인까지 차야 출고된다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 1);
      const second = await addSecondSimpleOutboundLine(tx, fixture, 1);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);
      const actor = { id: fixture.actorId, roles: ['logistics_worker'] };

      const afterLineA = await service.scan(
        fixture.shipmentId,
        { barcode: fixture.barcode, quantity: 1, actor, idempotencyKey: `scan-a-${randomUUID()}` },
        tx,
      );
      if (isPreparationBlocked(afterLineA)) throw new Error('Expected prepared outbound state');

      expect(afterLineA.status).toBe('in_progress');
      expect(afterLineA.workItemStatus).toBe('picking');
      const [shipmentAfterA] = await tx
        .select()
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, fixture.shipmentId))
        .limit(1);
      expect(shipmentAfterA.status).not.toBe('shipped');
      const [workItemAfterA] = await tx
        .select()
        .from(wmsTables.outboundBatchWorkItems)
        .where(eq(wmsTables.outboundBatchWorkItems.id, fixture.workItemId))
        .limit(1);
      // completePick 이 잘못 불렸다면 여기서 'ready_to_pack' 이 됐을 것이다.
      expect(workItemAfterA.status).toBe('picking');

      const afterLineB = await service.scan(
        fixture.shipmentId,
        { barcode: second.barcode, quantity: 1, actor, idempotencyKey: `scan-b-${randomUUID()}` },
        tx,
      );
      if (isPreparationBlocked(afterLineB)) throw new Error('Expected prepared outbound state');

      expect(afterLineB.status).toBe('shipped');
      const [shipmentAfterB] = await tx
        .select()
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, fixture.shipmentId))
        .limit(1);
      expect(shipmentAfterB.status).toBe('shipped');
    });
  });
});

describeIfDb('SimpleOutboundService.reset', () => {
  const { sql, db } = makeDb(DATABASE_URL as string);

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it('찍은 상품을 전부 제자리로 되돌리고 작업 항목을 queued 로 돌린다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 3);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);
      const actor = { id: fixture.actorId, roles: ['logistics_worker'] };

      const scanned = await service.scan(
        fixture.shipmentId,
        { barcode: fixture.barcode, quantity: 2, actor, idempotencyKey: `scan-${randomUUID()}` },
        tx,
      );
      if (isPreparationBlocked(scanned)) throw new Error('Expected prepared outbound state');
      expect(scanned.lines[0].pickedQty).toBe(2);

      const state = await service.reset(fixture.shipmentId, { actor, idempotencyKey: `reset-${randomUUID()}` }, tx);
      if (isPreparationBlocked(state)) throw new Error('Expected prepared outbound state');

      expect(state.status).toBe('in_progress');
      expect(state.workItemStatus).toBe('queued');
      expect(state.lines).toEqual([
        { shipmentLineId: fixture.shipmentLineId, skuId: fixture.skuId, qty: 3, pickedQty: 0, inspectedQty: 0 },
      ]);

      const [workItem] = await tx
        .select()
        .from(wmsTables.outboundBatchWorkItems)
        .where(eq(wmsTables.outboundBatchWorkItems.id, fixture.workItemId))
        .limit(1);
      expect(workItem.status).toBe('queued');
      expect(workItem.leaseExpiresAt).toBeNull();

      const custody = await tx
        .select()
        .from(wmsTables.batchInventorySessionBalances)
        .where(
          and(
            eq(wmsTables.batchInventorySessionBalances.skuId, fixture.skuId),
            eq(wmsTables.batchInventorySessionBalances.sourceLocationId, fixture.locationId),
          ),
        );
      const held = custody.filter((row) => row.custodyType !== 'AT_SOURCE' && row.qty > 0);
      expect(held).toEqual([]);
      expect(custody.filter((row) => row.custodyType === 'AT_SOURCE').reduce((sum, row) => sum + row.qty, 0)).toBe(
        fixture.qty,
      );

      const again = await service.scan(
        fixture.shipmentId,
        { barcode: fixture.barcode, quantity: 1, actor, idempotencyKey: `scan-${randomUUID()}` },
        tx,
      );
      if (isPreparationBlocked(again)) throw new Error('Expected prepared outbound state');
      expect(again.lines[0].pickedQty).toBe(1);
    });
  });

  it('다 찍어 포장 대기(ready_to_pack)가 된 상자도 제자리로 되돌리고 queued 로 돌린다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      await startBatchFor(tx, fixture);
      const outbound = assembleOutbound(tx);
      const service = outbound.simple;
      const actor = { id: fixture.actorId, roles: ['logistics_worker'] };

      const prepared = await service.prepare(fixture.shipmentId, actor, `prepare-${randomUUID()}`, tx);
      if (prepared.outcome !== 'ready') throw new Error('Expected ready preparation');

      const context = prepared.context;
      await service.pickScanned(context, fixture.skuId, 2, actor, `pick-${randomUUID()}`, tx);
      await outbound.picking.completePick(
        {
          batchId: context.batchId,
          sessionId: context.sessionId,
          workItemId: context.workItemId,
          shipmentId: context.shipmentId,
          actor,
          expectedLeaseVersion: context.leaseVersion,
          idempotencyKey: `complete-${randomUUID()}`,
        },
        tx,
      );
      const [readyItem] = await tx
        .select()
        .from(wmsTables.outboundBatchWorkItems)
        .where(eq(wmsTables.outboundBatchWorkItems.id, fixture.workItemId))
        .limit(1);
      expect(readyItem.status).toBe('ready_to_pack');

      const state = await service.reset(fixture.shipmentId, { actor, idempotencyKey: `reset-${randomUUID()}` }, tx);
      if (isPreparationBlocked(state)) throw new Error('Expected prepared outbound state');

      expect(state.status).toBe('in_progress');
      expect(state.workItemStatus).toBe('queued');
      expect(state.lines[0].pickedQty).toBe(0);

      const custody = await tx
        .select()
        .from(wmsTables.batchInventorySessionBalances)
        .where(
          and(
            eq(wmsTables.batchInventorySessionBalances.skuId, fixture.skuId),
            eq(wmsTables.batchInventorySessionBalances.sourceLocationId, fixture.locationId),
          ),
        );
      expect(custody.filter((row) => row.custodyType !== 'AT_SOURCE' && row.qty > 0)).toEqual([]);
      expect(custody.filter((row) => row.custodyType === 'AT_SOURCE').reduce((sum, row) => sum + row.qty, 0)).toBe(
        fixture.qty,
      );

      const [shipment] = await tx
        .select()
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, fixture.shipmentId))
        .limit(1);
      expect(shipment.status).not.toBe('shipped');

      const again = await service.scan(
        fixture.shipmentId,
        { barcode: fixture.barcode, quantity: 1, actor, idempotencyKey: `scan-${randomUUID()}` },
        tx,
      );
      if (isPreparationBlocked(again)) throw new Error('Expected prepared outbound state');
      expect(again.lines[0].pickedQty).toBe(1);
    });
  });

  it('리스가 끝난 내 상자도 다시 잡아 되돌린다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);
      const actor = { id: fixture.actorId, roles: ['logistics_worker'] };

      await service.scan(
        fixture.shipmentId,
        { barcode: fixture.barcode, quantity: 1, actor, idempotencyKey: `scan-${randomUUID()}` },
        tx,
      );
      await tx
        .update(wmsTables.outboundBatchWorkItems)
        .set({ leaseExpiresAt: new Date(Date.now() - 60_000) })
        .where(eq(wmsTables.outboundBatchWorkItems.id, fixture.workItemId));

      const state = await service.reset(fixture.shipmentId, { actor, idempotencyKey: `reset-${randomUUID()}` }, tx);
      if (isPreparationBlocked(state)) throw new Error('Expected prepared outbound state');

      expect(state.workItemStatus).toBe('queued');
      expect(state.lines[0].pickedQty).toBe(0);
    });
  });

  it('찍은 것이 없는 상자는 아무것도 바꾸지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);
      const actor = { id: fixture.actorId, roles: ['logistics_worker'] };
      const [before] = await tx
        .select()
        .from(wmsTables.outboundBatchWorkItems)
        .where(eq(wmsTables.outboundBatchWorkItems.id, fixture.workItemId))
        .limit(1);

      const state = await service.reset(fixture.shipmentId, { actor, idempotencyKey: `reset-${randomUUID()}` }, tx);
      if (isPreparationBlocked(state)) throw new Error('Expected prepared outbound state');

      expect(state.workItemStatus).toBe('queued');
      expect(state.lines[0].pickedQty).toBe(0);
      const [after] = await tx
        .select()
        .from(wmsTables.outboundBatchWorkItems)
        .where(eq(wmsTables.outboundBatchWorkItems.id, fixture.workItemId))
        .limit(1);
      expect(after).toEqual(before);
    });
  });

  it('출고된 상자는 409 SIMPLE_OUTBOUND_ALREADY_SHIPPED 로 거절한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 1);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);
      const actor = { id: fixture.actorId, roles: ['logistics_worker'] };

      const shipped = await service.scan(
        fixture.shipmentId,
        { barcode: fixture.barcode, quantity: 1, actor, idempotencyKey: `scan-${randomUUID()}` },
        tx,
      );
      if (isPreparationBlocked(shipped)) throw new Error('Expected prepared outbound state');
      expect(shipped.status).toBe('shipped');

      await expect(
        service.reset(fixture.shipmentId, { actor, idempotencyKey: `reset-${randomUUID()}` }, tx),
      ).rejects.toMatchObject({ response: { code: 'SIMPLE_OUTBOUND_ALREADY_SHIPPED' } });
    });
  });

  it('다른 작업자가 잡은 상자는 409 SIMPLE_OUTBOUND_CLAIMED_BY_OTHER 로 거절하고 되돌리지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);
      const actor = { id: fixture.actorId, roles: ['logistics_worker'] };

      await service.scan(
        fixture.shipmentId,
        { barcode: fixture.barcode, quantity: 1, actor, idempotencyKey: `scan-${randomUUID()}` },
        tx,
      );

      await expect(
        service.reset(
          fixture.shipmentId,
          { actor: { id: randomUUID(), roles: ['logistics_worker'] }, idempotencyKey: `reset-${randomUUID()}` },
          tx,
        ),
      ).rejects.toMatchObject({ response: { code: 'SIMPLE_OUTBOUND_CLAIMED_BY_OTHER' } });
      const [workItem] = await tx
        .select()
        .from(wmsTables.outboundBatchWorkItems)
        .where(eq(wmsTables.outboundBatchWorkItems.id, fixture.workItemId))
        .limit(1);
      expect(workItem.status).toBe('picking');
    });
  });

  it('같은 idempotency-key 재요청은 저장된 응답을 그대로 돌려준다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);
      const actor = { id: fixture.actorId, roles: ['logistics_worker'] };
      const key = `reset-retry-${randomUUID()}`;

      await service.scan(
        fixture.shipmentId,
        { barcode: fixture.barcode, quantity: 1, actor, idempotencyKey: `scan-${randomUUID()}` },
        tx,
      );
      const first = await service.reset(fixture.shipmentId, { actor, idempotencyKey: key }, tx);
      await service.scan(
        fixture.shipmentId,
        { barcode: fixture.barcode, quantity: 1, actor, idempotencyKey: `scan-${randomUUID()}` },
        tx,
      );
      const replay = await service.reset(fixture.shipmentId, { actor, idempotencyKey: key }, tx);

      expect(replay).toEqual(first);
      const [workItem] = await tx
        .select()
        .from(wmsTables.outboundBatchWorkItems)
        .where(eq(wmsTables.outboundBatchWorkItems.id, fixture.workItemId))
        .limit(1);
      expect(workItem.status).toBe('picking');
    });
  });
});
