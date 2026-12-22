import { isPreparationBlocked } from '../services/outbound-preparation-result';
import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { NotFoundException } from '@nestjs/common';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import {
  ambientDbService,
  assembleSimpleOutbound,
  inRollbackTx,
  makeDb,
  seedPickableShipment,
} from '../services/__support__';
import { startBatchFor } from '../services/__support__/simple-outbound-wiring';
import { assembleLabels, promoteToCarrierWaybill } from '../waybill/__support__/label-fixtures';
import { ShipmentWaybillReader } from './shipment-waybill.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('ShipmentWaybillReader', () => {
  const { sql, db } = makeDb(DATABASE_URL as string);

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it('운송장번호로 상자와 라인 진행을 돌려준다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      const reader = new ShipmentWaybillReader(ambientDbService(tx), assembleLabels(ambientDbService(tx)).states);

      const result = await reader.byTrackingNo(fixture.trackingNo);

      expect(result.shipmentId).toBe(fixture.shipmentId);
      expect(result).toHaveProperty('warehouseId', fixture.warehouseId);
      expect(result.carrier).toBe('HANJIN');
      expect(result.batchId).toBe(fixture.batchId);
      expect(result.workItemId).toBe(fixture.workItemId);
      expect(result.workItemStatus).toBe('queued');
      expect(result).toMatchObject({ labelState: 'not_started', labelChanges: [], labelIssue: null });
      expect(result.recipientMasked).toBe('Simple*****');
      expect(result).toMatchObject({
        recipientAddressMasked: 'Teheran-ro ***',
        recipientPhoneMasked: '010-****-4444',
        orderAmount: null,
      });
      expect(result.lines).toEqual([
        {
          shipmentLineId: fixture.shipmentLineId,
          skuId: fixture.skuId,
          skuCode: fixture.skuCode,
          skuName: 'Simple SKU',
          barcodes: [fixture.barcode],
          imageFileIds: [],
          qty: 2,
          pickedQty: 0,
          inspectedQty: 0,
          lineVersion: 1,
          allocations: [],
        },
      ]);
    });
  });

  it('나누기로 이어진 상자면 묶음 안의 번호와 수량을 싣는다 — 나누지 않은 상자는 null', async () => {
    await inRollbackTx(db, async (tx) => {
      const first = await seedPickableShipment(tx, 2);
      const second = await seedPickableShipment(tx, 3);
      const reader = new ShipmentWaybillReader(ambientDbService(tx), assembleLabels(ambientDbService(tx)).states);

      expect((await reader.byTrackingNo(first.trackingNo)).split).toBeNull();

      await tx
        .update(wmsTables.shipments)
        .set({ createdAt: new Date(Date.now() + 60_000) })
        .where(eq(wmsTables.shipments.id, second.shipmentId));
      const [operation] = await tx
        .insert(wmsTables.shipmentOperations)
        .values({
          type: 'split',
          status: 'completed',
          operatorId: randomUUID(),
          reason: '나눠 보내기',
          idempotencyKey: randomUUID(),
          requestHash: 'a'.repeat(64),
          completedAt: new Date(),
        })
        .returning();
      await tx.insert(wmsTables.shipmentOperationMembers).values([
        { operationId: operation.id, shipmentId: first.shipmentId, role: 'source' },
        { operationId: operation.id, shipmentId: second.shipmentId, role: 'target' },
      ]);

      expect((await reader.byTrackingNo(first.trackingNo)).split).toEqual({
        boxQty: 2,
        orderQty: 5,
        boxNo: 1,
        boxCount: 2,
        reasonCode: null,
        reason: '나눠 보내기',
      });
      expect((await reader.byTrackingNo(second.trackingNo)).split).toEqual({
        boxQty: 3,
        orderQty: 5,
        boxNo: 2,
        boxCount: 2,
        reasonCode: null,
        reason: '나눠 보내기',
      });
    });
  });

  it('받는 분 주소·연락처는 가린 값만, 금액은 상자에 담긴 주문 금액을 싣는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      const [order] = await tx
        .select({ salesOrderId: wmsTables.fulfillmentOrders.salesOrderId })
        .from(wmsTables.shipmentLines)
        .innerJoin(
          wmsTables.fulfillmentOrderItems,
          eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
        )
        .innerJoin(
          wmsTables.fulfillmentOrders,
          eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
        )
        .where(eq(wmsTables.shipmentLines.id, fixture.shipmentLineId));
      await tx
        .update(wmsTables.salesOrders)
        .set({ totalAmount: 28960 })
        .where(eq(wmsTables.salesOrders.id, order.salesOrderId ?? ''));
      await tx
        .update(wmsTables.shipments)
        .set({
          recipientSnapshot: {
            recipientName: '홍길동',
            phone: '+821012345678',
            postalCode: '03925',
            roadAddress: '서울 마포구 월드컵북로 396',
            detailAddress: '10층',
          },
        })
        .where(eq(wmsTables.shipments.id, fixture.shipmentId));
      const reader = new ShipmentWaybillReader(ambientDbService(tx), assembleLabels(ambientDbService(tx)).states);

      const found = await reader.byTrackingNo(fixture.trackingNo);

      expect(found).toMatchObject({
        recipientAddressMasked: '서울 마포구 월드컵북로 ***',
        recipientPhoneMasked: '010-****-5678',
        orderAmount: 28960,
      });

      await tx
        .update(wmsTables.shipments)
        .set({ recipientSnapshot: { recipientName: '홍길동' } })
        .where(eq(wmsTables.shipments.id, fixture.shipmentId));
      await expect(reader.byTrackingNo(fixture.trackingNo)).resolves.toMatchObject({
        recipientAddressMasked: null,
        recipientPhoneMasked: null,
      });
    });
  });

  it('줄마다 그 SKU 에 등록된 바코드를 모두 싣는다 — 등록 바코드가 없는 SKU 는 빈 목록', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      await tx
        .insert(wmsTables.skuBarcodes)
        .values({ skuId: fixture.skuId, barcode: `${fixture.barcode}-BOX`, packingUnit: 10 });
      const reader = new ShipmentWaybillReader(ambientDbService(tx), assembleLabels(ambientDbService(tx)).states);

      const found = await reader.byTrackingNo(fixture.trackingNo);
      expect(found.lines[0].barcodes).toEqual([fixture.barcode, `${fixture.barcode}-BOX`]);

      await tx.delete(wmsTables.skuBarcodes).where(eq(wmsTables.skuBarcodes.skuId, fixture.skuId));
      const bare = await reader.byTrackingNo(fixture.trackingNo);
      expect(bare.lines[0].barcodes).toEqual([]);
    });
  });

  it('줄마다 그 SKU 사진 파일 id 를 대표 사진부터 싣는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      const main = randomUUID();
      const extra = randomUUID();
      await tx.insert(wmsTables.skuImages).values([
        { skuId: fixture.skuId, uploadId: extra, isPrimary: false, sortOrder: 1 },
        { skuId: fixture.skuId, uploadId: main, isPrimary: true, sortOrder: 2 },
      ]);
      const reader = new ShipmentWaybillReader(ambientDbService(tx), assembleLabels(ambientDbService(tx)).states);

      const found = await reader.byTrackingNo(fixture.trackingNo);

      expect(found.lines[0].imageFileIds).toEqual([main, extra]);
    });
  });

  // 리뷰 지적 2: 스펙 §4.1 은 by-waybill 라인에 pickedQty 를 요구한다. 박스를 내려놨다가
  // 다시 스캔하는 재개 흐름에서, inspectedQty 는 전량 스캔 전까지 0 에 머물기 때문에
  // pickedQty 가 없으면 화면이 매번 0/N 부터 다시 시작해 재스캔이 과다스캔(409)으로
  // 튕긴다. 이 테스트는 실제 서비스로 절반만 스캔한 뒤 reader 가 그 진행을 그대로
  // 보고하는지 — active session 의 batch_inventory_session_balances 집계(SETTLED 제외)를
  // 검증한다.
  it('절반만 스캔된 라인은 pickedQty 에 그 진행을 그대로 보고한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);
      const actor = { id: fixture.actorId, roles: ['logistics_worker'] };

      const state = await service.scan(
        fixture.shipmentId,
        { barcode: fixture.barcode, quantity: 1, actor, idempotencyKey: `scan-${randomUUID()}` },
        tx,
      );
      if (isPreparationBlocked(state)) throw new Error('Expected prepared outbound state');
      expect(state.status).toBe('in_progress');

      const reader = new ShipmentWaybillReader(ambientDbService(tx), assembleLabels(ambientDbService(tx)).states);
      const result = await reader.byTrackingNo(fixture.trackingNo);

      const [line] = await tx
        .select()
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.id, fixture.shipmentLineId));
      const [location] = await tx
        .select()
        .from(wmsTables.locations)
        .where(eq(wmsTables.locations.id, fixture.locationId));

      expect(result.lines).toEqual([
        {
          shipmentLineId: fixture.shipmentLineId,
          skuId: fixture.skuId,
          skuCode: fixture.skuCode,
          skuName: 'Simple SKU',
          barcodes: [fixture.barcode],
          imageFileIds: [],
          qty: 2,
          pickedQty: 1,
          inspectedQty: 0,
          lineVersion: line.lineVersion,
          allocations: [{ sourceLocationId: fixture.locationId, locationCode: location.code, qty: 2, pickedQty: 1 }],
        },
      ]);
    });
  });

  it('숏픽 회복 중인 상자는 활성 작업으로 보고된다 — 종결(completed/excluded) 만 빠져야 한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      await tx
        .update(wmsTables.outboundBatchWorkItems)
        .set({ status: 'short_pick_recovery', recoveryReason: 'short pick found during packing' })
        .where(eq(wmsTables.outboundBatchWorkItems.id, fixture.workItemId));
      const reader = new ShipmentWaybillReader(ambientDbService(tx), assembleLabels(ambientDbService(tx)).states);

      const result = await reader.byTrackingNo(fixture.trackingNo);

      expect(result.batchId).toBe(fixture.batchId);
      expect(result.workItemId).toBe(fixture.workItemId);
      expect(result.workItemStatus).toBe('short_pick_recovery');
    });
  });

  it('accepts an optional warehouse filter and rejects a different warehouse', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      const reader = new ShipmentWaybillReader(ambientDbService(tx), assembleLabels(ambientDbService(tx)).states);
      expect(await reader.byTrackingNo(fixture.trackingNo, fixture.warehouseId)).toHaveProperty(
        'shipmentId',
        fixture.shipmentId,
      );
      await expect(reader.byTrackingNo(fixture.trackingNo, randomUUID())).rejects.toMatchObject({
        response: { code: 'LOCATION_OUTBOUND_WAREHOUSE_MISMATCH' },
      });
    });
  });

  it('완료 송장은 활성 작업 없이 shipped로 조회된다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 1);
      await startBatchFor(tx, fixture);
      const service = assembleSimpleOutbound(tx);
      const state = await service.scan(
        fixture.shipmentId,
        {
          barcode: fixture.barcode,
          quantity: 1,
          actor: { id: fixture.actorId, roles: ['logistics_worker'] },
          idempotencyKey: randomUUID(),
        },
        tx,
      );
      if (isPreparationBlocked(state)) throw new Error('Expected prepared outbound state');
      expect(state.status).toBe('shipped');
      const reader = new ShipmentWaybillReader(ambientDbService(tx), assembleLabels(ambientDbService(tx)).states);
      expect(await reader.byTrackingNo(fixture.trackingNo)).toMatchObject({
        shipmentId: fixture.shipmentId,
        shipmentStatus: 'shipped',
        workItemId: null,
        batchId: null,
        workItemStatus: null,
      });
    });
  });

  it('없는 운송장번호는 404 다', async () => {
    await inRollbackTx(db, async (tx) => {
      const reader = new ShipmentWaybillReader(ambientDbService(tx), assembleLabels(ambientDbService(tx)).states);
      await expect(reader.byTrackingNo('NO-SUCH-TRACK')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  it('무효화된 운송장은 404 다 — 종결 상태는 작업 대상이 아니다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 1);
      await tx.update(wmsTables.waybills).set({ status: 'voided' }).where(eq(wmsTables.waybills.id, fixture.waybillId));
      const reader = new ShipmentWaybillReader(ambientDbService(tx), assembleLabels(ambientDbService(tx)).states);

      await expect(reader.byTrackingNo(fixture.trackingNo)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  it('시작된 배치의 한진 송장 상자를 조회하면 labelState never_printed', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seedPickableShipment(tx, 2);
      const { trackingNo } = await promoteToCarrierWaybill(tx, fixture);
      await startBatchFor(tx, fixture);
      const reader = new ShipmentWaybillReader(ambientDbService(tx), assembleLabels(ambientDbService(tx)).states);

      expect(await reader.byTrackingNo(trackingNo)).toMatchObject({
        labelState: 'never_printed',
        labelChanges: [],
        labelIssue: null,
      });
    });
  });
});
