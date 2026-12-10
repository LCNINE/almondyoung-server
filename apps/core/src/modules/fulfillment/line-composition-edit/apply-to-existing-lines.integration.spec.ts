import { randomUUID } from 'crypto';
import { ConflictException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { wireAllocationTier } from '../allocation-tier/__support__/allocation-tier-wiring';
import { inRollbackTx, makeDb, wireLogistics } from '../services/__support__';
import { ambientDbService } from '../services/__support__/simple-outbound-wiring';
import { FulfillmentCommandService } from '../services/fulfillment-command.service';
import { boxLinesOf, seedOrderWithDraftBox } from '../draft-box/__support__/draft-box-fixtures';
import { seedDirectSupplier } from '../order-progress/__support__/order-progress.fixtures';
import { AllocationExclusionManager } from '../stock-hold/allocation-exclusion.manager';
import { wireLineCompositionEdit } from './__support__/line-composition-edit-wiring';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;
const actor = { id: randomUUID() };

function wire(tx: DbTx) {
  const dbService = ambientDbService(tx);
  const logistics = wireLogistics(dbService);
  return { logistics, edit: wireLineCompositionEdit(dbService, logistics) };
}

function exclusionOf(tx: DbTx, w: ReturnType<typeof wire>) {
  const dbService = ambientDbService(tx);
  const tiers = wireAllocationTier(dbService, w.logistics.allocationSettler, w.logistics.workflowGate);
  return new AllocationExclusionManager(
    new FulfillmentCommandService(dbService),
    tiers.manager,
    tiers.reader,
    new AuditService(dbService),
    w.logistics.workflowGate,
  );
}

describeIfDb('기존 출고에도 적용 (#1063 스펙 §7.2)', () => {
  jest.setTimeout(180_000);
  const { sql: client, db } = makeDb(DATABASE_URL as string);
  afterAll(async () => {
    await client.end();
  });

  it('미리보기는 넷으로 세고, 적용은 «바꿀 수 있음»만 바꾸며, 다시 보내면 이미 같음이 된다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const fx = await seedOrderWithDraftBox(tx, w.logistics, {
        lines: [{ quantity: 1, qtyPerUnits: [1] }],
        spareSkus: 1,
      });
      const variantId = fx.variantIds[0];
      const [newSku] = fx.spareSkuIds;
      // 같은 variant 를 판 주문 둘을 더 만든다 — 픽스처가 만든 자기 variant 를 첫 주문의 variant 로 옮긴다(굳힌 구성은 각자의 SKU)
      const operatorOrder = await seedOrderWithDraftBox(tx, w.logistics, {
        lines: [{ quantity: 1, qtyPerUnits: [1] }],
      });
      const busyOrder = await seedOrderWithDraftBox(tx, w.logistics, { lines: [{ quantity: 1, qtyPerUnits: [1] }] });
      for (const other of [operatorOrder, busyOrder]) {
        await tx
          .update(wmsTables.salesOrderLines)
          .set({ variantId })
          .where(eq(wmsTables.salesOrderLines.id, other.lineIds[0]));
      }
      await w.edit.manager.assignToLine(
        operatorOrder.salesOrderId,
        operatorOrder.lineIds[0],
        [{ skuId: newSku, qtyPerUnit: 1 }],
        null,
        actor,
        tx,
      );
      await tx
        .update(wmsTables.shipments)
        .set({ status: 'planned' })
        .where(eq(wmsTables.shipments.id, busyOrder.shipmentId));
      // 상품매칭을 새 SKU 로 바꾼다
      const [matching] = await tx
        .select({ id: wmsTables.productMatchings.id })
        .from(wmsTables.productMatchings)
        .where(eq(wmsTables.productMatchings.variantId, variantId));
      await tx
        .update(wmsTables.productVariantSkuLinks)
        .set({ skuId: newSku })
        .where(eq(wmsTables.productVariantSkuLinks.productMatchingId, matching.id));

      expect(await w.edit.reader.previewExistingLines(variantId, tx)).toEqual({
        variantId,
        applicable: true,
        newComposition: [{ skuId: newSku, qtyPerUnit: 1 }],
        changeable: 1,
        skippedOperator: 1,
        skippedInProgress: 1,
        alreadySame: 0,
      });

      expect(await w.edit.manager.applyToExistingLines(variantId, actor, tx)).toEqual({
        changed: 1,
        skipped: [
          { reason: 'operator', count: 1 },
          { reason: 'in_progress', count: 1 },
        ],
      });
      expect(await boxLinesOf(tx, fx.shipmentId)).toMatchObject([{ skuId: newSku, qty: 1 }]);
      const [line] = await tx
        .select()
        .from(wmsTables.salesOrderLines)
        .where(eq(wmsTables.salesOrderLines.id, fx.lineIds[0]));
      expect(line.compositionSource).toBe('matching');

      expect(await w.edit.manager.applyToExistingLines(variantId, actor, tx)).toEqual({
        changed: 0,
        skipped: [
          { reason: 'operator', count: 1 },
          { reason: 'in_progress', count: 1 },
          { reason: 'same', count: 1 },
        ],
      });
    });
  });

  it('배정 제외 뒤 매칭 구성을 기존 출고에 적용해도 새 항목의 제외 표지와 예약 0을 지키고 해제한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const exclusion = exclusionOf(tx, w);
      const holdActor = { ...actor, roles: ['master'] };
      const fx = await seedOrderWithDraftBox(tx, w.logistics, {
        lines: [{ quantity: 1, qtyPerUnits: [1] }],
        spareSkus: 1,
      });
      const [oldSku] = fx.skuIdsByLine[0];
      const [newSku] = fx.spareSkuIds;

      await exclusion.exclude(fx.shipmentId, { reason: 'CS 확인' }, `exclude-${randomUUID()}`, holdActor, tx);

      const [oldBefore] = await tx
        .select({
          previousTier: wmsTables.fulfillmentOrderItems.allocationExcludePreviousTier,
          reason: wmsTables.fulfillmentOrderItems.allocationExcludeReason,
          excludedAt: wmsTables.fulfillmentOrderItems.allocationExcludedAt,
        })
        .from(wmsTables.fulfillmentOrderItems)
        .where(eq(wmsTables.fulfillmentOrderItems.fulfillmentOrderId, fx.fulfillmentOrderId));
      expect(oldBefore).toMatchObject({ previousTier: 'normal', reason: 'CS 확인' });
      expect(oldBefore.excludedAt).not.toBeNull();
      expect(await boxLinesOf(tx, fx.shipmentId)).toMatchObject([{ skuId: oldSku, reservedQty: 0 }]);

      const [matching] = await tx
        .select({ id: wmsTables.productMatchings.id })
        .from(wmsTables.productMatchings)
        .where(eq(wmsTables.productMatchings.variantId, fx.variantIds[0]));
      await tx
        .update(wmsTables.productVariantSkuLinks)
        .set({ skuId: newSku })
        .where(eq(wmsTables.productVariantSkuLinks.productMatchingId, matching.id));

      expect(await w.edit.manager.applyToExistingLines(fx.variantIds[0], actor, tx)).toEqual({
        changed: 1,
        skipped: [],
      });

      const item = wmsTables.fulfillmentOrderItems;
      const afterApply = await tx
        .select({
          skuId: item.skuId,
          qty: item.qty,
          tier: item.allocationTier,
          previousTier: item.allocationExcludePreviousTier,
          reason: item.allocationExcludeReason,
          excludedAt: item.allocationExcludedAt,
        })
        .from(item)
        .where(eq(item.fulfillmentOrderId, fx.fulfillmentOrderId));
      expect(afterApply).toHaveLength(2);
      expect(afterApply).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ skuId: oldSku, qty: 0, tier: 'hold', previousTier: 'normal' }),
          expect.objectContaining({ skuId: newSku, qty: 1, tier: 'hold', previousTier: 'normal' }),
        ]),
      );
      expect(afterApply.every((row) => row.reason === oldBefore.reason)).toBe(true);
      expect(afterApply.every((row) => row.excludedAt?.getTime() === oldBefore.excludedAt?.getTime())).toBe(true);
      expect(await boxLinesOf(tx, fx.shipmentId)).toMatchObject([{ skuId: newSku, reservedQty: 0 }]);

      await exclusion.cancel(fx.shipmentId, { reason: '확인 완료' }, `cancel-${randomUUID()}`, holdActor, tx);

      const afterCancel = await tx
        .select({
          skuId: item.skuId,
          tier: item.allocationTier,
          previousTier: item.allocationExcludePreviousTier,
          reason: item.allocationExcludeReason,
          excludedAt: item.allocationExcludedAt,
        })
        .from(item)
        .where(eq(item.fulfillmentOrderId, fx.fulfillmentOrderId));
      expect(afterCancel).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ skuId: oldSku, previousTier: null, reason: null, excludedAt: null }),
          expect.objectContaining({
            skuId: newSku,
            tier: 'normal',
            previousTier: null,
            reason: null,
            excludedAt: null,
          }),
        ]),
      );
      expect(await boxLinesOf(tx, fx.shipmentId)).toMatchObject([{ skuId: newSku, reservedQty: 1 }]);
    });
  });

  it('제외된 SKU 항목을 다른 SKU로 바꿨다가 되살려도 표지와 예약 0을 지킨다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const exclusion = exclusionOf(tx, w);
      const holdActor = { ...actor, roles: ['master'] };
      const fx = await seedOrderWithDraftBox(tx, w.logistics, {
        lines: [{ quantity: 1, qtyPerUnits: [1] }],
        spareSkus: 1,
      });
      const [oldSku] = fx.skuIdsByLine[0];
      const [newSku] = fx.spareSkuIds;
      const item = wmsTables.fulfillmentOrderItems;
      const [initial] = await tx
        .select({ id: item.id })
        .from(item)
        .where(eq(item.fulfillmentOrderId, fx.fulfillmentOrderId));
      const [matching] = await tx
        .select({ id: wmsTables.productMatchings.id })
        .from(wmsTables.productMatchings)
        .where(eq(wmsTables.productMatchings.variantId, fx.variantIds[0]));

      await exclusion.exclude(fx.shipmentId, { reason: 'CS 확인' }, `exclude-${randomUUID()}`, holdActor, tx);
      await tx
        .update(wmsTables.productVariantSkuLinks)
        .set({ skuId: newSku })
        .where(eq(wmsTables.productVariantSkuLinks.productMatchingId, matching.id));
      expect(await w.edit.manager.applyToExistingLines(fx.variantIds[0], actor, tx)).toEqual({
        changed: 1,
        skipped: [],
      });

      await tx
        .update(wmsTables.productVariantSkuLinks)
        .set({ skuId: oldSku })
        .where(eq(wmsTables.productVariantSkuLinks.productMatchingId, matching.id));
      expect(await w.edit.manager.applyToExistingLines(fx.variantIds[0], actor, tx)).toEqual({
        changed: 1,
        skipped: [],
      });

      const revived = await tx
        .select({
          id: item.id,
          skuId: item.skuId,
          qty: item.qty,
          tier: item.allocationTier,
          previousTier: item.allocationExcludePreviousTier,
          reason: item.allocationExcludeReason,
          excludedAt: item.allocationExcludedAt,
        })
        .from(item)
        .where(eq(item.fulfillmentOrderId, fx.fulfillmentOrderId));
      expect(revived).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: initial.id, skuId: oldSku, qty: 1, tier: 'hold', previousTier: 'normal' }),
          expect.objectContaining({ skuId: newSku, qty: 0, tier: 'hold', previousTier: 'normal' }),
        ]),
      );
      expect(revived.every((row) => row.reason === 'CS 확인' && row.excludedAt !== null)).toBe(true);
      expect(await boxLinesOf(tx, fx.shipmentId)).toMatchObject([{ skuId: oldSku, reservedQty: 0 }]);

      await exclusion.cancel(fx.shipmentId, { reason: '확인 완료' }, `cancel-${randomUUID()}`, holdActor, tx);

      const afterCancel = await tx
        .select({
          skuId: item.skuId,
          tier: item.allocationTier,
          previousTier: item.allocationExcludePreviousTier,
          reason: item.allocationExcludeReason,
          excludedAt: item.allocationExcludedAt,
        })
        .from(item)
        .where(eq(item.fulfillmentOrderId, fx.fulfillmentOrderId));
      expect(
        afterCancel.every((row) => row.previousTier === null && row.reason === null && row.excludedAt === null),
      ).toBe(true);
      expect(afterCancel.find((row) => row.skuId === oldSku)?.tier).toBe('normal');
      expect(await boxLinesOf(tx, fx.shipmentId)).toMatchObject([{ skuId: oldSku, reservedQty: 1 }]);
    });
  });

  it('제외 표지가 섞인 두 SKU의 대체는 409로 롤백하고 표지를 맞춘 뒤 재적용할 수 있다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const exclusion = exclusionOf(tx, w);
      const holdActor = { ...actor, roles: ['master'] };
      const fx = await seedOrderWithDraftBox(tx, w.logistics, {
        lines: [{ quantity: 1, qtyPerUnits: [1, 1] }],
        spareSkus: 1,
      });
      const [firstSku, secondSku] = fx.skuIdsByLine[0];
      const [newSku] = fx.spareSkuIds;
      const item = wmsTables.fulfillmentOrderItems;

      await exclusion.exclude(fx.shipmentId, { reason: 'CS 확인' }, `exclude-${randomUUID()}`, holdActor, tx);
      const [marked] = await tx
        .select({
          previousTier: item.allocationExcludePreviousTier,
          reason: item.allocationExcludeReason,
          excludedAt: item.allocationExcludedAt,
        })
        .from(item)
        .where(eq(item.skuId, firstSku));
      await tx
        .update(item)
        .set({ allocationExcludePreviousTier: null, allocationExcludeReason: null, allocationExcludedAt: null })
        .where(eq(item.skuId, secondSku));

      const [matching] = await tx
        .select({ id: wmsTables.productMatchings.id })
        .from(wmsTables.productMatchings)
        .where(eq(wmsTables.productMatchings.variantId, fx.variantIds[0]));
      await tx
        .delete(wmsTables.productVariantSkuLinks)
        .where(eq(wmsTables.productVariantSkuLinks.productMatchingId, matching.id));
      await tx.insert(wmsTables.productVariantSkuLinks).values({
        productMatchingId: matching.id,
        skuId: newSku,
        quantity: 1,
      });
      const before = await boxLinesOf(tx, fx.shipmentId);

      await expect(w.edit.manager.applyToExistingLines(fx.variantIds[0], actor, tx)).rejects.toMatchObject({
        response: { code: 'ALLOCATION_EXCLUSION_LINEAGE_AMBIGUOUS' },
        status: 409,
      });
      expect(await boxLinesOf(tx, fx.shipmentId)).toEqual(before);
      expect(
        await tx.select({ id: item.id }).from(item).where(eq(item.fulfillmentOrderId, fx.fulfillmentOrderId)),
      ).toHaveLength(2);

      await tx
        .update(item)
        .set({
          allocationExcludePreviousTier: 'priority',
          allocationExcludeReason: marked.reason,
          allocationExcludedAt: marked.excludedAt,
        })
        .where(eq(item.skuId, secondSku));
      await expect(w.edit.manager.applyToExistingLines(fx.variantIds[0], actor, tx)).rejects.toMatchObject({
        response: { code: 'ALLOCATION_EXCLUSION_LINEAGE_AMBIGUOUS' },
        status: 409,
      });
      expect(await boxLinesOf(tx, fx.shipmentId)).toEqual(before);

      await tx
        .update(item)
        .set({ allocationExcludePreviousTier: marked.previousTier })
        .where(eq(item.skuId, secondSku));
      expect(await w.edit.manager.applyToExistingLines(fx.variantIds[0], actor, tx)).toEqual({
        changed: 1,
        skipped: [],
      });
      expect(await boxLinesOf(tx, fx.shipmentId)).toMatchObject([{ skuId: newSku, reservedQty: 0 }]);

      await exclusion.cancel(fx.shipmentId, { reason: '확인 완료' }, `cancel-${randomUUID()}`, holdActor, tx);
      expect(await boxLinesOf(tx, fx.shipmentId)).toMatchObject([{ skuId: newSku, reservedQty: 1 }]);
    });
  });

  it('FO·판매주문이 코어 밖에서 출고 처리된 주문은 후보에서 빠진다 — 세지도 바꾸지도 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const fx = await seedOrderWithDraftBox(tx, w.logistics, {
        lines: [{ quantity: 1, qtyPerUnits: [1] }],
        spareSkus: 1,
      });
      const variantId = fx.variantIds[0];
      const [newSku] = fx.spareSkuIds;
      // 셀메이트 수기 출고 스크립트는 상태만 shipped 로 바꾸고 draft 박스를 남긴다
      const closedFo = await seedOrderWithDraftBox(tx, w.logistics, { lines: [{ quantity: 1, qtyPerUnits: [1] }] });
      const closedSo = await seedOrderWithDraftBox(tx, w.logistics, { lines: [{ quantity: 1, qtyPerUnits: [1] }] });
      for (const other of [closedFo, closedSo]) {
        await tx
          .update(wmsTables.salesOrderLines)
          .set({ variantId })
          .where(eq(wmsTables.salesOrderLines.id, other.lineIds[0]));
      }
      await tx
        .update(wmsTables.fulfillmentOrders)
        .set({ status: 'shipped' })
        .where(eq(wmsTables.fulfillmentOrders.id, closedFo.fulfillmentOrderId));
      await tx
        .update(wmsTables.salesOrders)
        .set({ status: 'shipped' })
        .where(eq(wmsTables.salesOrders.id, closedSo.salesOrderId));
      const closedBefore = [await boxLinesOf(tx, closedFo.shipmentId), await boxLinesOf(tx, closedSo.shipmentId)];
      const [matching] = await tx
        .select({ id: wmsTables.productMatchings.id })
        .from(wmsTables.productMatchings)
        .where(eq(wmsTables.productMatchings.variantId, variantId));
      await tx
        .update(wmsTables.productVariantSkuLinks)
        .set({ skuId: newSku })
        .where(eq(wmsTables.productVariantSkuLinks.productMatchingId, matching.id));

      expect(await w.edit.reader.previewExistingLines(variantId, tx)).toMatchObject({
        changeable: 1,
        skippedOperator: 0,
        skippedInProgress: 0,
        alreadySame: 0,
      });
      expect(await w.edit.manager.applyToExistingLines(variantId, actor, tx)).toEqual({ changed: 1, skipped: [] });
      expect([await boxLinesOf(tx, closedFo.shipmentId), await boxLinesOf(tx, closedSo.shipmentId)]).toEqual(
        closedBefore,
      );
    });
  });

  it('잠금 아래에서 FO 가 닫혔거나 라인에 살아 있는 상자가 없으면 적용 불가로 센다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const closedFo = await seedOrderWithDraftBox(tx, w.logistics, {
        lines: [{ quantity: 1, qtyPerUnits: [1] }],
        spareSkus: 1,
      });
      const variantId = closedFo.variantIds[0];
      const [newSku] = closedFo.spareSkuIds;
      const noBox = await seedOrderWithDraftBox(tx, w.logistics, { lines: [{ quantity: 1, qtyPerUnits: [1] }] });
      await tx
        .update(wmsTables.salesOrderLines)
        .set({ variantId })
        .where(eq(wmsTables.salesOrderLines.id, noBox.lineIds[0]));
      await tx
        .update(wmsTables.shipments)
        .set({ status: 'canceled' })
        .where(eq(wmsTables.shipments.id, noBox.shipmentId));
      const [matching] = await tx
        .select({ id: wmsTables.productMatchings.id })
        .from(wmsTables.productMatchings)
        .where(eq(wmsTables.productMatchings.variantId, variantId));
      await tx
        .update(wmsTables.productVariantSkuLinks)
        .set({ skuId: newSku })
        .where(eq(wmsTables.productVariantSkuLinks.productMatchingId, matching.id));
      // 후보를 고른 뒤 잠금 전에 FO 가 닫힌 경합
      const reader = w.edit.reader;
      jest.spyOn(reader, 'existingLineCandidates').mockImplementationOnce(async (trx, id) => {
        const candidates = await reader.existingLineCandidates(trx, id);
        await tx
          .update(wmsTables.fulfillmentOrders)
          .set({ status: 'shipped' })
          .where(eq(wmsTables.fulfillmentOrders.id, closedFo.fulfillmentOrderId));
        return candidates;
      });
      const before = await boxLinesOf(tx, closedFo.shipmentId);

      expect(await w.edit.manager.applyToExistingLines(variantId, actor, tx)).toEqual({
        changed: 0,
        skipped: [{ reason: 'not_applicable', count: 2 }],
      });
      expect(await boxLinesOf(tx, closedFo.shipmentId)).toEqual(before);
      const [line] = await tx
        .select({ compositionSource: wmsTables.salesOrderLines.compositionSource })
        .from(wmsTables.salesOrderLines)
        .where(eq(wmsTables.salesOrderLines.id, noBox.lineIds[0]));
      expect(line.compositionSource).toBe('matching');
    });
  });

  it('상자 맞추기가 불변식 경합으로 재시도를 요구하면 작업 중으로 센다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const fx = await seedOrderWithDraftBox(tx, w.logistics, {
        lines: [{ quantity: 1, qtyPerUnits: [1] }],
        spareSkus: 1,
      });
      const variantId = fx.variantIds[0];
      const [matching] = await tx
        .select({ id: wmsTables.productMatchings.id })
        .from(wmsTables.productMatchings)
        .where(eq(wmsTables.productMatchings.variantId, variantId));
      await tx
        .update(wmsTables.productVariantSkuLinks)
        .set({ skuId: fx.spareSkuIds[0] })
        .where(eq(wmsTables.productVariantSkuLinks.productMatchingId, matching.id));
      jest
        .spyOn(w.edit.amender, 'amend')
        .mockRejectedValueOnce(
          new ConflictException({ code: 'FULFILLMENT_INVARIANT_COMPONENT_CHANGED_RETRY', message: 'retry' }),
        );

      expect(await w.edit.manager.applyToExistingLines(variantId, actor, tx)).toEqual({
        changed: 0,
        skipped: [{ reason: 'in_progress', count: 1 }],
      });
    });
  });

  it('미리보기 뒤 운영자가 지정한 라인은 적용 때 다시 판정해 건너뛴다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const fx = await seedOrderWithDraftBox(tx, w.logistics, {
        lines: [{ quantity: 1, qtyPerUnits: [1] }],
        spareSkus: 2,
      });
      const variantId = fx.variantIds[0];
      const [matching] = await tx
        .select({ id: wmsTables.productMatchings.id })
        .from(wmsTables.productMatchings)
        .where(eq(wmsTables.productMatchings.variantId, variantId));
      await tx
        .update(wmsTables.productVariantSkuLinks)
        .set({ skuId: fx.spareSkuIds[0] })
        .where(eq(wmsTables.productVariantSkuLinks.productMatchingId, matching.id));
      expect((await w.edit.reader.previewExistingLines(variantId, tx)).changeable).toBe(1);

      await w.edit.manager.assignToLine(
        fx.salesOrderId,
        fx.lineIds[0],
        [{ skuId: fx.spareSkuIds[1], qtyPerUnit: 1 }],
        null,
        actor,
        tx,
      );

      expect(await w.edit.manager.applyToExistingLines(variantId, actor, tx)).toEqual({
        changed: 0,
        skipped: [{ reason: 'operator', count: 1 }],
      });
      expect(await boxLinesOf(tx, fx.shipmentId)).toMatchObject([{ skuId: fx.spareSkuIds[1] }]);
    });
  });

  it('상품매칭이 void 면 적용할 것이 없다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const fx = await seedOrderWithDraftBox(tx, w.logistics, { lines: [{ quantity: 1, qtyPerUnits: [1] }] });
      const variantId = fx.variantIds[0];
      await tx
        .update(wmsTables.productMatchings)
        .set({ strategy: 'void' })
        .where(eq(wmsTables.productMatchings.variantId, variantId));

      expect(await w.edit.reader.previewExistingLines(variantId, tx)).toMatchObject({
        applicable: false,
        changeable: 0,
      });
      expect(await w.edit.manager.applyToExistingLines(variantId, actor, tx)).toEqual({ changed: 0, skipped: [] });
    });
  });

  it('새 구성이 직배송 SKU 면 상자에 넣지 않고 적용 불가로 센다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const fx = await seedOrderWithDraftBox(tx, w.logistics, {
        lines: [{ quantity: 1, qtyPerUnits: [1] }],
        spareSkus: 1,
      });
      const variantId = fx.variantIds[0];
      const [dropSku] = fx.spareSkuIds;
      await tx.update(wmsTables.skus).set({ stockType: 'drop_shipped' }).where(eq(wmsTables.skus.id, dropSku));
      const [matching] = await tx
        .select({ id: wmsTables.productMatchings.id })
        .from(wmsTables.productMatchings)
        .where(eq(wmsTables.productMatchings.variantId, variantId));
      await tx
        .update(wmsTables.productVariantSkuLinks)
        .set({ skuId: dropSku })
        .where(eq(wmsTables.productVariantSkuLinks.productMatchingId, matching.id));
      const before = await boxLinesOf(tx, fx.shipmentId);

      expect(await w.edit.manager.applyToExistingLines(variantId, actor, tx)).toEqual({
        changed: 0,
        skipped: [{ reason: 'not_applicable', count: 1 }],
      });
      expect(await boxLinesOf(tx, fx.shipmentId)).toEqual(before);
    });
  });
  it('입점사 상자에 있는 라인은 일괄 적용 후보가 아니다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const fx = await seedOrderWithDraftBox(tx, w.logistics, { lines: [{ quantity: 1, qtyPerUnits: [1] }] });
      const variantId = fx.variantIds[0];
      expect(await w.edit.reader.existingLineCandidates(tx, variantId)).toEqual([
        { salesOrderLineId: fx.lineIds[0], salesOrderId: fx.salesOrderId },
      ]);
      const [supplier] = await tx
        .insert(wmsTables.suppliers)
        .values({ name: `ap-${randomUUID().slice(0, 8)}`, isDirectDelivery: true })
        .returning();
      await tx
        .update(wmsTables.shipments)
        .set({ supplierId: supplier.id, warehouseId: null })
        .where(eq(wmsTables.shipments.id, fx.shipmentId));
      expect(await w.edit.reader.existingLineCandidates(tx, variantId)).toEqual([]);
    });
  });
  it('[창고 SKU, 직배 SKU] 섞인 라인은 후보가 아니고, 일괄 적용은 던지지 않고 다른 주문을 처리한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      // 두 SKU 를 가진 라인 → 한 박스에 줄 둘. 둘째 줄(직배 SKU)을 입점사 상자로 옮긴다
      const mixed = await seedOrderWithDraftBox(tx, w.logistics, {
        lines: [{ quantity: 1, qtyPerUnits: [1, 1] }],
        spareSkus: 1,
      });
      const variantId = mixed.variantIds[0];
      const normal = await seedOrderWithDraftBox(tx, w.logistics, {
        lines: [{ quantity: 1, qtyPerUnits: [1] }],
      });
      await tx
        .update(wmsTables.salesOrderLines)
        .set({ variantId })
        .where(eq(wmsTables.salesOrderLines.id, normal.lineIds[0]));
      const supplier = await seedDirectSupplier(tx);
      const [supplierBox] = await tx
        .insert(wmsTables.shipments)
        .values({ warehouseId: null, supplierId: supplier, status: 'draft' })
        .returning();
      const lines = await boxLinesOf(tx, mixed.shipmentId);
      expect(lines).toHaveLength(2);
      await tx
        .update(wmsTables.shipmentLines)
        .set({ shipmentId: supplierBox.id })
        .where(eq(wmsTables.shipmentLines.id, lines[1].id));

      expect(await w.edit.reader.existingLineCandidates(tx, variantId)).toEqual([
        { salesOrderLineId: normal.lineIds[0], salesOrderId: normal.salesOrderId },
      ]);
      const impact = await w.edit.reader.previewExistingLines(variantId, tx);
      expect(impact.changeable + impact.skippedOperator + impact.skippedInProgress + impact.alreadySame).toBe(1);

      await expect(w.edit.manager.applyToExistingLines(variantId, actor, tx)).resolves.toBeDefined();
    });
  });
});
