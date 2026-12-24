import { randomUUID } from 'crypto';
import { and, count, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { DbService } from '@app/db';
import { createCheckpointsForTesting } from '@app/authorization';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import {
  productMasters,
  productMasterVariants,
  productMasterVersions,
  productVariants,
} from '../../catalog/schema/catalog.schema';
import { VariantDisplayNameReader } from '../../catalog/core/products/variant-display-name.reader';
import {
  inRollbackTx,
  makeDb,
  seedHolder,
  seedMatching,
  seedSku,
  wireLogistics,
} from '../../fulfillment/services/__support__';
import { ambientDbService } from '../../fulfillment/services/__support__/simple-outbound-wiring';
import { ExchangeShipmentOpener } from '../../fulfillment/exchange-shipment/exchange-shipment-opener';
import { selectFrozenCompositions } from '../../product-matching/line-composition/frozen-compositions';
import { ExtraSendLineCreator } from '../../sales-order/extra-send/extra-send-line.creator';
import { SendExtraResendLimitError } from '../../sales-order/extra-send/send-extra-remaining';
import {
  ADDRESS,
  seedChannelOrder,
  shipLineOut,
} from '../../sales-order/channel-cancel-request/__support__/cancel-request.fixtures';
import { wireOrderEdit } from '../__support__/order-edit-wiring';
import { OrderActionReadinessReader } from '../order-action-readiness.reader';
import { OrderEditTargetReader } from '../order-edit-target.reader';
import type { OrderEditInputOf } from '../order-edit.types';
import { SendExtraEditHandler } from './send-extra.handler';
import { resendOutcome } from '../__support__/resend-outcome';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

/** 편집 + 반품·교환 처리 */
const MASTER = { id: randomUUID(), roles: ['master'] };
/** 편집만 — 반품·교환 처리 권한이 없다 */
const CS = { id: randomUUID(), roles: ['cs'] };
const REASON = { reason: '고객이 상품이 빠졌다고 함' } as const;
const PRODUCT = '앰플 50ml';
const NEW_ADDRESS = { ...ADDRESS, roadAddress: '부산', detailAddress: '202' };

type SendExtraEdit = OrderEditInputOf<'send_extra'>;

/** 운영처럼 트랜잭션을 여는 dbService — 바깥 롤백 트랜잭션 안의 savepoint */
function savepointDbService(tx: DbTx): DbService<typeof wmsSchema> {
  return {
    db: tx,
    run: <T>(fn: (trx: DbTx) => Promise<T>, provided?: DbTx): Promise<T> =>
      provided ? fn(provided) : tx.transaction((savepoint) => fn(savepoint as unknown as DbTx)),
  } as unknown as DbService<typeof wmsSchema>;
}

describeIfDb('SendExtraEditHandler', () => {
  jest.setTimeout(120_000);
  const { sql: client, db } = makeDb(DATABASE_URL as string);
  afterAll(async () => {
    await client.end();
  });

  const checkpoints = createCheckpointsForTesting({
    master: ['order.order.edit', 'order.claim.write'],
    cs: ['order.order.edit'],
  });

  function wire(tx: DbTx) {
    const ambient = ambientDbService(tx);
    const logistics = wireLogistics(ambient);
    const handler = new SendExtraEditHandler(
      new OrderEditTargetReader(),
      new ExtraSendLineCreator(logistics.lineCompositionManager),
      new ExchangeShipmentOpener(logistics.shipmentReservations, logistics.allocationSettler),
      // catalog 리더는 catalog 스키마의 DbService 를 받는다 — 런타임은 같은 연결이고 스키마는 타입에만 있다(wireLogistics 와 같은 좁히기)
      new VariantDisplayNameReader(ambient as never),
      logistics.productSkuMapping,
    );
    const { manager } = wireOrderEdit(savepointDbService(tx), [handler], checkpoints);
    return { logistics, manager };
  }

  type Wiring = ReturnType<typeof wire>;

  function readiness(tx: DbTx) {
    return new OrderActionReadinessReader(
      savepointDbService(tx),
      new OrderEditTargetReader(),
      {} as never,
      checkpoints,
      {
        boxesOfLines: async () => new Map(),
        linesInSupplierShipment: async () => new Set(),
      } as never,
    );
  }

  /** 채널 주문(줄 두 개, 수량 2·1) — 첫 줄 이름은 PRODUCT */
  async function seedOrder(tx: DbTx, w: Wiring, withFo = true) {
    const seed = await seedChannelOrder(tx, w, { withFo });
    await tx
      .update(wmsTables.salesOrderLines)
      .set({ productName: PRODUCT })
      .where(eq(wmsTables.salesOrderLines.id, seed.lineIds[0]));
    return seed;
  }

  async function cancelLines(
    tx: DbTx,
    salesOrderId: string,
    lines: Array<{ id: string; quantity: number }>,
    shipmentPhase: 'before_shipment' | 'after_shipment' = 'before_shipment',
  ): Promise<void> {
    const [cancellation] = await tx
      .insert(wmsTables.salesOrderCancellations)
      .values({ salesOrderId, cancellationScope: 'partial' })
      .returning({ id: wmsTables.salesOrderCancellations.id });

    await tx.insert(wmsTables.salesOrderCancellationLines).values(
      lines.map((line) => ({
        cancellationId: cancellation.id,
        salesOrderId,
        salesOrderLineId: line.id,
        quantity: line.quantity,
        shipmentPhase,
      })),
    );
  }

  /** FO 없이도 원래 줄의 구성을 굳혀 둔다 — 상품매칭 링크의 SKU 하나 × 1 */
  async function freezeLine(tx: DbTx, lineId: string): Promise<string> {
    const [line] = await tx
      .select({ variantId: wmsTables.salesOrderLines.variantId })
      .from(wmsTables.salesOrderLines)
      .where(eq(wmsTables.salesOrderLines.id, lineId));
    const [link] = await tx
      .select({ skuId: wmsTables.productVariantSkuLinks.skuId })
      .from(wmsTables.productVariantSkuLinks)
      .innerJoin(
        wmsTables.productMatchings,
        eq(wmsTables.productMatchings.id, wmsTables.productVariantSkuLinks.productMatchingId),
      )
      .where(eq(wmsTables.productMatchings.variantId, line.variantId));
    await tx
      .insert(wmsTables.salesOrderLineCompositions)
      .values({ salesOrderLineId: lineId, skuId: link.skuId, qtyPerUnit: 1 });
    await tx
      .update(wmsTables.salesOrderLines)
      .set({ compositionSource: 'matching', compositionSetAt: new Date() })
      .where(eq(wmsTables.salesOrderLines.id, lineId));
    return link.skuId;
  }

  /** catalog 품목 하나(상품명 + 품목 이름) — 판매 중 */
  async function seedCatalogVariant(tx: DbTx, name: string, variantName: string): Promise<string> {
    const masterId = randomUUID();
    const variantId = randomUUID();
    await tx.insert(productMasters).values({ id: masterId, createdBy: null });
    await tx.insert(productVariants).values({ id: variantId, isDefault: true, status: 'active', variantName });
    const [version] = await tx
      .insert(productMasterVersions)
      .values({ masterId, name, version: 1, status: 'active' })
      .returning({ id: productMasterVersions.id });
    await tx.insert(productMasterVariants).values({ masterId, variantId, versionId: version.id });
    return variantId;
  }

  /** 그 주문의 상자를 모두 취소한 모양 — 예약을 풀고 상자를 canceled 로, FO 항목은 취소 수량으로 닫는다(출고 불변식) */
  async function cancelBoxesOf(tx: DbTx, salesOrderId: string): Promise<void> {
    const rows = await tx
      .select({ shipmentId: wmsTables.shipmentLines.shipmentId, lineId: wmsTables.shipmentLines.id })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .where(eq(wmsTables.fulfillmentOrderItems.salesOrderId, salesOrderId));
    const lineIds = rows.map((row) => row.lineId);
    await tx
      .update(wmsTables.stockReservations)
      .set({ status: 'released' })
      .where(inArray(wmsTables.stockReservations.shipmentLineId, lineIds));
    await tx
      .update(wmsTables.shipmentLines)
      .set({ reservedQty: 0 })
      .where(inArray(wmsTables.shipmentLines.id, lineIds));
    await tx
      .update(wmsTables.shipments)
      .set({ status: 'canceled' })
      .where(inArray(wmsTables.shipments.id, [...new Set(rows.map((row) => row.shipmentId))]));
    await tx
      .update(wmsTables.fulfillmentOrderItems)
      .set({ canceledQty: sql`${wmsTables.fulfillmentOrderItems.qty}` })
      .where(eq(wmsTables.fulfillmentOrderItems.salesOrderId, salesOrderId));
  }

  /** 그 주문의 보낼 것 더하기 줄 */
  async function extraLinesOf(tx: DbTx, salesOrderId: string) {
    return tx
      .select()
      .from(wmsTables.salesOrderLines)
      .where(
        and(
          eq(wmsTables.salesOrderLines.salesOrderId, salesOrderId),
          isNotNull(wmsTables.salesOrderLines.extraSendReason),
        ),
      );
  }

  /** 판매 줄 하나에 달린 FO 항목과 그 상자 */
  async function boxesOfLine(tx: DbTx, salesOrderLineId: string) {
    return tx
      .select({
        itemId: wmsTables.fulfillmentOrderItems.id,
        shipmentId: wmsTables.shipments.id,
        status: wmsTables.shipments.status,
        recipientSnapshot: wmsTables.shipments.recipientSnapshot,
        entrancePassword: wmsTables.shipments.entrancePassword,
      })
      .from(wmsTables.fulfillmentOrderItems)
      .innerJoin(
        wmsTables.shipmentLines,
        eq(wmsTables.shipmentLines.fulfillmentOrderItemId, wmsTables.fulfillmentOrderItems.id),
      )
      .innerJoin(wmsTables.shipments, eq(wmsTables.shipments.id, wmsTables.shipmentLines.shipmentId))
      .where(eq(wmsTables.fulfillmentOrderItems.salesOrderLineId, salesOrderLineId));
  }

  async function amendmentsOf(tx: DbTx, salesOrderId: string) {
    return tx
      .select()
      .from(wmsTables.salesOrderAmendments)
      .where(eq(wmsTables.salesOrderAmendments.salesOrderId, salesOrderId));
  }

  /** 쓰기 0 판정용 — 판매 줄·편집 기록·FO 항목·상자 수 */
  async function writeCounts(tx: DbTx, salesOrderId: string) {
    const [lines] = await tx
      .select({ n: count() })
      .from(wmsTables.salesOrderLines)
      .where(eq(wmsTables.salesOrderLines.salesOrderId, salesOrderId));
    const [amendments] = await tx
      .select({ n: count() })
      .from(wmsTables.salesOrderAmendments)
      .where(eq(wmsTables.salesOrderAmendments.salesOrderId, salesOrderId));
    const [items] = await tx
      .select({ n: count() })
      .from(wmsTables.fulfillmentOrderItems)
      .where(eq(wmsTables.fulfillmentOrderItems.salesOrderId, salesOrderId));
    const [shipments] = await tx.select({ n: count() }).from(wmsTables.shipments);
    return { lines: lines.n, amendments: amendments.n, items: items.n, shipments: shipments.n };
  }

  /** 미리보기가 그 문구로 거절하고 아무것도 쓰지 않는다 */
  async function expectRefusal(
    tx: DbTx,
    w: Wiring,
    salesOrderId: string,
    edit: SendExtraEdit,
    refusal: { code: string; message: string },
  ): Promise<void> {
    const before = await writeCounts(tx, salesOrderId);
    const seen = await w.manager.preview(salesOrderId, edit, MASTER, tx);
    expect(seen.allowed).toBe(false);
    expect(seen.refusal).toEqual(refusal);
    expect(await writeCounts(tx, salesOrderId)).toEqual(before);
  }

  async function expectApplyResendLimit(
    tx: DbTx,
    w: Wiring,
    salesOrderId: string,
    sourceLineId: string,
    quantity: number,
    code: string,
  ): Promise<void> {
    const creator = new ExtraSendLineCreator(w.logistics.lineCompositionManager);
    let refusal: unknown;
    try {
      await creator.create(tx, salesOrderId, [{ kind: 'resend', reason: 'missing', sourceLineId, quantity }]);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(SendExtraResendLimitError);
    if (refusal instanceof SendExtraResendLimitError) expect(refusal.getErrorCode()).toBe(code);
  }

  async function previewAndApply(tx: DbTx, w: Wiring, salesOrderId: string, edit: SendExtraEdit, key: string) {
    const seen = await w.manager.preview(salesOrderId, edit, MASTER, tx);
    expect(seen.refusal).toBeNull();
    const applied = await w.manager.apply(
      { salesOrderId, edit, previewToken: seen.token as string, ...REASON },
      key,
      MASTER,
      tx,
    );
    return { seen, applied };
  }

  it('resends a missing line in a new draft box', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const seed = await seedOrder(tx, w);
      await shipLineOut(tx, seed.lineIds[0]);
      const edit: SendExtraEdit = {
        kind: 'send_extra',
        reason: 'missing',
        lines: [{ resendOfLineId: seed.lineIds[0], quantity: 1 }],
      };
      const { seen, applied } = await previewAndApply(tx, w, seed.salesOrderId, edit, 'k-extra-resend');

      expect(seen.effects[0]).toEqual({ text: `${PRODUCT} 1개를 0원으로 더 보냅니다(누락 재발송)`, tone: 'gain' });
      expect(applied.status).toBe('applied');
      expect(applied.effects[0].text).toBe(`${PRODUCT} 1개를 0원으로 더 보냅니다(누락 재발송)`);

      const extra = await extraLinesOf(tx, seed.salesOrderId);
      expect(extra).toHaveLength(1);
      expect(extra[0]).toMatchObject({
        extraSendReason: 'missing',
        resendOfLineId: seed.lineIds[0],
        quantity: 1,
        unitPrice: 0,
        totalPrice: 0,
        channelOrderItemId: null,
        productName: PRODUCT,
      });
      const boxes = await boxesOfLine(tx, extra[0].id);
      expect(boxes).toHaveLength(1);
      expect(boxes[0].status).toBe('draft');

      const rows = await amendmentsOf(tx, seed.salesOrderId);
      expect(rows).toHaveLength(1);
      expect(rows[0].id).toBe(applied.amendmentId);
      const deltas = rows[0].deltas as Array<Record<string, unknown>>;
      expect(deltas).toHaveLength(1);
      expect(deltas[0]).toMatchObject({
        type: 'extra_send',
        reason: 'missing',
        lines: [
          {
            salesOrderLineId: extra[0].id,
            resendOfLineId: seed.lineIds[0],
            variantId: extra[0].variantId,
            quantity: 1,
          },
        ],
        shipmentId: boxes[0].shipmentId,
      });
      // 주소 값은 기록에 남기지 않는다
      expect(JSON.stringify(rows[0].deltas)).not.toContain(ADDRESS.roadAddress);
      const links = await tx
        .select()
        .from(wmsTables.businessLinks)
        .where(eq(wmsTables.businessLinks.sourceId, applied.amendmentId));
      expect(links.map((link) => [link.targetType, link.targetId, link.relationName])).toEqual([
        ['shipment', boxes[0].shipmentId, 'applied_by'],
      ]);

      // 응답을 잃고 새 키로 같은 본문·같은 토큰을 다시 보내도 두 번 적용되지 않는다
      expect(
        await resendOutcome(() =>
          w.manager.apply(
            { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
            `k-resend-${randomUUID()}`,
            MASTER,
            tx,
          ),
        ),
      ).toBe('ORDER_EDIT_PREVIEW_STALE');
    });
  });

  it('sends a sample of a product not in the order', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const seed = await seedOrder(tx, w);
      const variantId = await seedCatalogVariant(tx, '샘플 앰플', '5ml');
      const { holderId } = await seedHolder(tx);
      const { skuId } = await seedSku(tx, holderId);
      await seedMatching(tx, { variantId, skuId, quantity: 2 });
      const edit: SendExtraEdit = { kind: 'send_extra', reason: 'sample', lines: [{ variantId, quantity: 1 }] };
      const { seen } = await previewAndApply(tx, w, seed.salesOrderId, edit, 'k-extra-sample');

      expect(seen.effects[0]).toEqual({ text: '샘플 앰플 5ml 1개를 0원으로 더 보냅니다(샘플)', tone: 'gain' });
      const extra = await extraLinesOf(tx, seed.salesOrderId);
      expect(extra).toHaveLength(1);
      expect(extra[0]).toMatchObject({
        extraSendReason: 'sample',
        resendOfLineId: null,
        variantId,
        productName: '샘플 앰플 5ml',
        compositionSource: 'matching',
        unitPrice: 0,
      });
      expect((await selectFrozenCompositions(tx, [extra[0].id])).get(extra[0].id)).toEqual([{ skuId, qtyPerUnit: 2 }]);
      const items = await tx
        .select({ skuId: wmsTables.fulfillmentOrderItems.skuId, qty: wmsTables.fulfillmentOrderItems.qty })
        .from(wmsTables.fulfillmentOrderItems)
        .where(eq(wmsTables.fulfillmentOrderItems.salesOrderLineId, extra[0].id));
      expect(items).toEqual([{ skuId, qty: 2 }]);

      // 응답을 잃고 새 키로 같은 본문·같은 토큰을 다시 보내도 두 번 적용되지 않는다
      expect(
        await resendOutcome(() =>
          w.manager.apply(
            { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
            `k-resend-${randomUUID()}`,
            MASTER,
            tx,
          ),
        ),
      ).toBe('ORDER_EDIT_PREVIEW_STALE');
    });
  });

  it('uses the latest box address', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const seed = await seedOrder(tx, w);
      const [box] = await boxesOfLine(tx, seed.lineIds[0]);
      // 배송지 편집은 상자만 바꾼다 — 주문서 주소는 그대로
      await tx
        .update(wmsTables.shipments)
        .set({ recipientSnapshot: NEW_ADDRESS, entrancePassword: '#77' })
        .where(eq(wmsTables.shipments.id, box.shipmentId));
      const edit: SendExtraEdit = {
        kind: 'send_extra',
        reason: 'damaged',
        lines: [{ resendOfLineId: seed.lineIds[0], quantity: 2 }],
      };
      const { seen } = await previewAndApply(tx, w, seed.salesOrderId, edit, 'k-extra-latest');

      expect(seen.effects).toEqual([
        { text: `${PRODUCT} 2개를 0원으로 더 보냅니다(파손 재발송)`, tone: 'gain' },
        { text: '새 상자를 엽니다 — 받는 분은 이 주문의 가장 최근 상자 주소입니다', tone: 'neutral' },
      ]);
      const [extra] = await extraLinesOf(tx, seed.salesOrderId);
      const [opened] = await boxesOfLine(tx, extra.id);
      expect(opened.shipmentId).not.toBe(box.shipmentId);
      expect(opened.recipientSnapshot).toEqual(NEW_ADDRESS);
      expect(opened.entrancePassword).toBe('#77');
    });
  });

  it('falls back to the order address without a box', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const seed = await seedOrder(tx, w);
      await cancelBoxesOf(tx, seed.salesOrderId);
      await tx
        .update(wmsTables.salesOrders)
        .set({ entrancePassword: '#12' })
        .where(eq(wmsTables.salesOrders.id, seed.salesOrderId));
      const edit: SendExtraEdit = {
        kind: 'send_extra',
        reason: 'missing',
        lines: [{ resendOfLineId: seed.lineIds[1], quantity: 1 }],
      };
      const { seen } = await previewAndApply(tx, w, seed.salesOrderId, edit, 'k-extra-fallback');

      expect(seen.effects[1]).toEqual({
        text: '새 상자를 엽니다 — 받는 분은 주문서 주소입니다',
        tone: 'neutral',
      });
      const [extra] = await extraLinesOf(tx, seed.salesOrderId);
      const [opened] = await boxesOfLine(tx, extra.id);
      expect(opened.status).toBe('draft');
      expect(opened.recipientSnapshot).toEqual(ADDRESS);
      expect(opened.entrancePassword).toBe('#12');

      // 응답을 잃고 새 키로 같은 본문·같은 토큰을 다시 보내도 두 번 적용되지 않는다
      expect(
        await resendOutcome(() =>
          w.manager.apply(
            { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
            `k-resend-${randomUUID()}`,
            MASTER,
            tx,
          ),
        ),
      ).toBe('ORDER_EDIT_PREVIEW_STALE');
    });
  });

  it('refuses an order without a fulfillment order', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const seed = await seedOrder(tx, w, false);
      await freezeLine(tx, seed.lineIds[0]);
      await expectRefusal(
        tx,
        w,
        seed.salesOrderId,
        { kind: 'send_extra', reason: 'missing', lines: [{ resendOfLineId: seed.lineIds[0], quantity: 1 }] },
        {
          code: 'ORDER_EDIT_BLOCKED',
          message: '출고주문이 아직 없는 주문엔 보낼 것을 더할 수 없습니다 — 출고주문이 생긴 뒤 다시 하세요',
        },
      );
    });
  });

  it('refuses a drop-shipped SKU', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const seed = await seedOrder(tx, w);
      const frozen = (await selectFrozenCompositions(tx, [seed.lineIds[0]])).get(seed.lineIds[0]) ?? [];
      expect(frozen).toHaveLength(1);
      await tx.update(wmsTables.skus).set({ stockType: 'drop_shipped' }).where(eq(wmsTables.skus.id, frozen[0].skuId));
      await expectRefusal(
        tx,
        w,
        seed.salesOrderId,
        { kind: 'send_extra', reason: 'damaged', lines: [{ resendOfLineId: seed.lineIds[0], quantity: 1 }] },
        { code: 'ORDER_EDIT_BLOCKED', message: '입점사 직배 상품은 아직 더해 보낼 수 없습니다' },
      );
    });
  });

  it('refuses resending more than ordered', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const seed = await seedOrder(tx, w);
      await expectRefusal(
        tx,
        w,
        seed.salesOrderId,
        { kind: 'send_extra', reason: 'missing', lines: [{ resendOfLineId: seed.lineIds[0], quantity: 3 }] },
        { code: 'SEND_EXTRA_RESEND_LIMIT', message: '남은 수량(2개)보다 많이 다시 보낼 수 없습니다' },
      );
      await expectApplyResendLimit(tx, w, seed.salesOrderId, seed.lineIds[0], 3, 'SEND_EXTRA_RESEND_LIMIT');
    });
  });

  it.each(['missing', 'sample', 'service'] as const)(
    'refuses %s when every purchased line has been cancelled',
    async (reason) => {
      await inRollbackTx(db, async (tx) => {
        const w = wire(tx);
        const seed = await seedOrder(tx, w);
        await cancelLines(tx, seed.salesOrderId, [
          { id: seed.lineIds[0], quantity: 2 },
          { id: seed.lineIds[1], quantity: 1 },
        ]);

        const variantId = await seedCatalogVariant(tx, '추가 상품', '기본');
        const { holderId } = await seedHolder(tx);
        const { skuId } = await seedSku(tx, holderId);
        await seedMatching(tx, { variantId, skuId, quantity: 1 });

        const edit: SendExtraEdit =
          reason === 'missing'
            ? { kind: 'send_extra', reason, lines: [{ resendOfLineId: seed.lineIds[0], quantity: 1 }] }
            : { kind: 'send_extra', reason, lines: [{ variantId, quantity: 1 }] };

        if (reason === 'missing') {
          const actions = await readiness(tx).read(seed.salesOrderId, MASTER);
          expect(actions.actions.send_extra).toMatchObject({
            state: 'blocked',
            reasonCode: 'SEND_EXTRA_NO_REMAINING',
          });
        }

        await expectRefusal(tx, w, seed.salesOrderId, edit, {
          code: 'SEND_EXTRA_NO_REMAINING',
          message: '취소되지 않고 남은 주문 상품이 없어 보낼 것을 더할 수 없습니다. 취소 내역을 확인하세요.',
        });
      });
    },
  );

  it('refuses an order cancelled after shipment', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const seed = await seedOrder(tx, w);
      await shipLineOut(tx, seed.lineIds[0]);
      await shipLineOut(tx, seed.lineIds[1]);
      await cancelLines(
        tx,
        seed.salesOrderId,
        [
          { id: seed.lineIds[0], quantity: 2 },
          { id: seed.lineIds[1], quantity: 1 },
        ],
        'after_shipment',
      );

      await expectRefusal(
        tx,
        w,
        seed.salesOrderId,
        { kind: 'send_extra', reason: 'missing', lines: [{ resendOfLineId: seed.lineIds[0], quantity: 1 }] },
        {
          code: 'SEND_EXTRA_NO_REMAINING',
          message: '취소되지 않고 남은 주문 상품이 없어 보낼 것을 더할 수 없습니다. 취소 내역을 확인하세요.',
        },
      );
    });
  });

  it('allows resending when every purchased line shipped without cancellation', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const seed = await seedOrder(tx, w);
      await shipLineOut(tx, seed.lineIds[0]);
      await shipLineOut(tx, seed.lineIds[1]);

      const preview = await w.manager.preview(
        seed.salesOrderId,
        { kind: 'send_extra', reason: 'missing', lines: [{ resendOfLineId: seed.lineIds[0], quantity: 1 }] },
        MASTER,
        tx,
      );

      expect(preview.allowed).toBe(true);
    });
  });

  it('limits resending to the quantity left after a partial cancellation', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const seed = await seedOrder(tx, w);
      await cancelLines(tx, seed.salesOrderId, [{ id: seed.lineIds[0], quantity: 1 }]);

      await expectRefusal(
        tx,
        w,
        seed.salesOrderId,
        { kind: 'send_extra', reason: 'missing', lines: [{ resendOfLineId: seed.lineIds[0], quantity: 2 }] },
        { code: 'SEND_EXTRA_RESEND_LIMIT', message: '남은 수량(1개)보다 많이 다시 보낼 수 없습니다' },
      );

      await previewAndApply(
        tx,
        w,
        seed.salesOrderId,
        { kind: 'send_extra', reason: 'missing', lines: [{ resendOfLineId: seed.lineIds[0], quantity: 1 }] },
        'k-extra-partial',
      );
    });
  });

  it('refuses a cancelled source while another purchased line remains', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const seed = await seedOrder(tx, w);
      await cancelLines(tx, seed.salesOrderId, [{ id: seed.lineIds[0], quantity: 2 }]);

      await expectRefusal(
        tx,
        w,
        seed.salesOrderId,
        { kind: 'send_extra', reason: 'missing', lines: [{ resendOfLineId: seed.lineIds[0], quantity: 1 }] },
        { code: 'SEND_EXTRA_SOURCE_CANCELLED', message: '남은 수량(0개)보다 많이 다시 보낼 수 없습니다' },
      );
      await expectApplyResendLimit(tx, w, seed.salesOrderId, seed.lineIds[0], 1, 'SEND_EXTRA_SOURCE_CANCELLED');

      const preview = await w.manager.preview(
        seed.salesOrderId,
        { kind: 'send_extra', reason: 'missing', lines: [{ resendOfLineId: seed.lineIds[1], quantity: 1 }] },
        MASTER,
        tx,
      );
      expect(preview.allowed).toBe(true);
    });
  });

  it('counts a purchased zero-price line but ignores an added line', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const seed = await seedOrder(tx, w);
      await tx
        .update(wmsTables.salesOrderLines)
        .set({ unitPrice: 0, totalPrice: 0 })
        .where(eq(wmsTables.salesOrderLines.id, seed.lineIds[0]));
      await cancelLines(tx, seed.salesOrderId, [{ id: seed.lineIds[1], quantity: 1 }]);

      const edit: SendExtraEdit = {
        kind: 'send_extra',
        reason: 'missing',
        lines: [{ resendOfLineId: seed.lineIds[0], quantity: 1 }],
      };
      expect((await readiness(tx).read(seed.salesOrderId, MASTER)).actions.send_extra.state).toBe('can_start');
      await previewAndApply(tx, w, seed.salesOrderId, edit, 'k-extra-zero-price');

      await cancelLines(tx, seed.salesOrderId, [{ id: seed.lineIds[0], quantity: 2 }]);
      expect((await readiness(tx).read(seed.salesOrderId, MASTER)).actions.send_extra.reasonCode).toBe(
        'SEND_EXTRA_NO_REMAINING',
      );
      await expectRefusal(tx, w, seed.salesOrderId, edit, {
        code: 'SEND_EXTRA_NO_REMAINING',
        message: '취소되지 않고 남은 주문 상품이 없어 보낼 것을 더할 수 없습니다. 취소 내역을 확인하세요.',
      });
    });
  });

  it('refuses application when the last purchased line is cancelled after preview', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const seed = await seedOrder(tx, w);
      const edit: SendExtraEdit = {
        kind: 'send_extra',
        reason: 'missing',
        lines: [{ resendOfLineId: seed.lineIds[0], quantity: 1 }],
      };
      const seen = await w.manager.preview(seed.salesOrderId, edit, MASTER, tx);
      expect(seen.allowed).toBe(true);

      await cancelLines(tx, seed.salesOrderId, [
        { id: seed.lineIds[0], quantity: 2 },
        { id: seed.lineIds[1], quantity: 1 },
      ]);
      const before = await writeCounts(tx, seed.salesOrderId);
      let error: (Error & { getErrorCode?: () => string }) | undefined;
      try {
        await w.manager.apply(
          { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
          'k-extra-race',
          MASTER,
          tx,
        );
      } catch (caught) {
        error = caught as Error & { getErrorCode?: () => string };
      }

      expect(error?.message).toBe(
        '취소되지 않고 남은 주문 상품이 없어 보낼 것을 더할 수 없습니다. 취소 내역을 확인하세요.',
      );
      expect(error?.getErrorCode?.()).toBe('SEND_EXTRA_NO_REMAINING');
      expect(await writeCounts(tx, seed.salesOrderId)).toEqual(before);
      expect(await extraLinesOf(tx, seed.salesOrderId)).toHaveLength(0);
    });
  });

  it('refuses resending a core-added line', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const seed = await seedOrder(tx, w);
      await previewAndApply(
        tx,
        w,
        seed.salesOrderId,
        { kind: 'send_extra', reason: 'missing', lines: [{ resendOfLineId: seed.lineIds[0], quantity: 1 }] },
        'k-extra-first',
      );
      const [extra] = await extraLinesOf(tx, seed.salesOrderId);
      await expectRefusal(
        tx,
        w,
        seed.salesOrderId,
        { kind: 'send_extra', reason: 'missing', lines: [{ resendOfLineId: extra.id, quantity: 1 }] },
        { code: 'ORDER_EDIT_BLOCKED', message: '더한 줄은 다시 보낼 수 없습니다 — 처음 산 줄을 고르세요' },
      );
    });
  });

  it('refuses a line of another order', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const seed = await seedOrder(tx, w);
      const other = await seedOrder(tx, w);
      await expectRefusal(
        tx,
        w,
        seed.salesOrderId,
        { kind: 'send_extra', reason: 'missing', lines: [{ resendOfLineId: other.lineIds[0], quantity: 1 }] },
        { code: 'ORDER_EDIT_TARGET_NOT_IN_ORDER', message: '이 주문의 상품 줄이 아닙니다' },
      );
    });
  });

  it('refuses a sample without a product match', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const seed = await seedOrder(tx, w);
      const variantId = await seedCatalogVariant(tx, '매칭 없는 샘플', '1ml');
      await expectRefusal(
        tx,
        w,
        seed.salesOrderId,
        { kind: 'send_extra', reason: 'service', lines: [{ variantId, quantity: 1 }] },
        { code: 'ORDER_EDIT_BLOCKED', message: '상품매칭이 없는 상품은 보낼 수 없습니다' },
      );
    });
  });

  it('refuses malformed lines before reading them', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const seed = await seedOrder(tx, w);
      const variantId = randomUUID();
      await expectRefusal(
        tx,
        w,
        seed.salesOrderId,
        { kind: 'send_extra', reason: 'missing', lines: [{ variantId, quantity: 1 }] },
        { code: 'ORDER_EDIT_BLOCKED', message: '누락·파손 재발송은 이 주문의 상품 줄을 골라 다시 보냅니다' },
      );
      await expectRefusal(
        tx,
        w,
        seed.salesOrderId,
        { kind: 'send_extra', reason: 'sample', lines: [{ resendOfLineId: seed.lineIds[0], quantity: 1 }] },
        { code: 'ORDER_EDIT_BLOCKED', message: '샘플·서비스는 보낼 상품을 검색해 고릅니다' },
      );
      await expectRefusal(
        tx,
        w,
        seed.salesOrderId,
        {
          kind: 'send_extra',
          reason: 'missing',
          lines: [
            { resendOfLineId: seed.lineIds[0], quantity: 1 },
            { resendOfLineId: seed.lineIds[0], quantity: 1 },
          ],
        },
        { code: 'ORDER_EDIT_BLOCKED', message: '같은 상품을 두 번 골랐습니다' },
      );
    });
  });

  it('needs claim write permission', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const seed = await seedOrder(tx, w);
      const seen = await w.manager.preview(
        seed.salesOrderId,
        { kind: 'send_extra', reason: 'missing', lines: [{ resendOfLineId: seed.lineIds[0], quantity: 1 }] },
        CS,
        tx,
      );
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_NOT_PERMITTED');
    });
  });

  it('replays the same idempotency key', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wire(tx);
      const seed = await seedOrder(tx, w);
      const edit: SendExtraEdit = {
        kind: 'send_extra',
        reason: 'missing',
        lines: [{ resendOfLineId: seed.lineIds[0], quantity: 1 }],
      };
      const { seen, applied } = await previewAndApply(tx, w, seed.salesOrderId, edit, 'k-extra-replay');
      const again = await w.manager.apply(
        { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'k-extra-replay',
        MASTER,
        tx,
      );
      expect(again.amendmentId).toBe(applied.amendmentId);
      expect(await extraLinesOf(tx, seed.salesOrderId)).toHaveLength(1);
    });
  });
});
