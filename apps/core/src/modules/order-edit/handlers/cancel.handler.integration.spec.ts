import { randomUUID } from 'crypto';
import { and, eq, ne } from 'drizzle-orm';
import { DbService } from '@app/db';
import { createCheckpointsForTesting } from '@app/authorization';
import { ConflictError } from '@app/shared';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { inRollbackTx, makeDb } from '../../fulfillment/services/__support__';
import { canonicalFulfillmentRequestHash } from '../../fulfillment/services/fulfillment-command.service';
import { ExchangeShipmentOpener } from '../../fulfillment/exchange-shipment/exchange-shipment-opener';
import {
  PrintInProductionError,
  PrintOrderCancellationManager,
} from '../../print-order/services/print-order-cancellation.manager';
import { CHANNEL_CANCEL_REQUEST_REASON } from '../../sales-order/channel-cancel-request/channel-cancel-request.types';
import { ExtraSendLineCreator } from '../../sales-order/extra-send/extra-send-line.creator';
import { insertExchange } from '../../sales-order/line-quantities/__support__/claim-facts.fixtures';
import {
  markLineShipped,
  seedChannelOrder,
  wireCancelRequest,
} from '../../sales-order/channel-cancel-request/__support__/cancel-request.fixtures';
import { wireOrderEdit } from '../__support__/order-edit-wiring';
import { OrderEditTargetReader } from '../order-edit-target.reader';
import type { ApplyContext, OrderEditInputOf } from '../order-edit.types';
import { CancelEditHandler } from './cancel.handler';
import { resendOutcome } from '../__support__/resend-outcome';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

/** 취소·편집에 출고 재개방까지 — 기본 권한 사본에서 master 는 카탈로그 전부라 커널의 판정도 지난다 */
const MASTER = { id: randomUUID(), roles: ['master'] };
/** 취소·편집만 — 출고 재개방이 없다 */
const CS = { id: randomUUID(), roles: ['cs'] };
const REASON = { reason: '고객이 전화로 취소를 원함' } as const;
const INTENT_ID = 'intent-order-edit-cancel-it';
const TOTAL = 3000;

type CancelEdit = OrderEditInputOf<'cancel'>;
/** 같은 키로 다시 보내는 바뀐 본문 — 줄은 시드한 줄의 순번, null 이면 주문 전체 */
interface RetryBody {
  lines: { index: number; quantity: number }[] | null;
  alreadyRefundedAmount?: number;
}

/** 운영처럼 트랜잭션을 여는 dbService — 바깥 롤백 트랜잭션 안의 savepoint */
function savepointDbService(tx: DbTx): DbService<typeof wmsSchema> {
  return {
    db: tx,
    run: <T>(fn: (trx: DbTx) => Promise<T>, provided?: DbTx): Promise<T> =>
      provided ? fn(provided) : tx.transaction((savepoint) => fn(savepoint as unknown as DbTx)),
  } as unknown as DbService<typeof wmsSchema>;
}

describeIfDb('CancelEditHandler', () => {
  jest.setTimeout(120_000);
  const { sql: client, db } = makeDb(DATABASE_URL as string);
  afterAll(async () => {
    await client.end();
  });

  const checkpoints = createCheckpointsForTesting({
    master: ['order.order.edit', 'order.order.cancel', 'fulfillment.shipment.reopen'],
    cs: ['order.order.edit', 'order.order.cancel'],
  });

  let printGate: jest.SpyInstance;
  beforeEach(() => {
    // 인쇄 업체(와우프레스) 호출 — 인쇄 행이 없으면 할 일이 없다는 결과
    printGate = jest
      .spyOn(PrintOrderCancellationManager.prototype, 'cancelForOrder')
      .mockResolvedValue({ vendorCancelled: [], locallyCancelled: [] });
  });
  afterEach(() => {
    printGate.mockRestore();
  });

  function wire(tx: DbTx) {
    const w = wireCancelRequest(tx);
    const targets = new OrderEditTargetReader();
    const handler = new CancelEditHandler(w.cancellation, w.reader, targets);
    const { manager } = wireOrderEdit(savepointDbService(tx), [handler], checkpoints);
    return { w, handler, manager, targets };
  }

  /** core 가 돈을 쥔 수기 주문(3pl) — 결제 intent·총액이 있다 */
  async function seedManualOrder(tx: DbTx, w: ReturnType<typeof wireCancelRequest>, withFo = false) {
    const seed = await seedChannelOrder(tx, w, { withFo, salesChannel: '3pl' });
    await tx
      .update(wmsTables.salesOrders)
      .set({ walletIntentId: INTENT_ID, totalAmount: TOTAL })
      .where(eq(wmsTables.salesOrders.id, seed.salesOrderId));
    return seed;
  }

  /**
   * 보낼 것 더하기 «누락» 재발송 0원 줄 — 생성기(Task 6)로 첫 줄을 다시 보내는 줄을 넣고 opener 로 FO 항목·작성 중 상자를 연다
   * (관문의 보낼 것 더하기 처리기와 같은 두 걸음). 원래 줄의 구성이 굳어 있어야 하므로 주문은 FO 와 함께 시드한다
   */
  async function addExtraLine(
    tx: DbTx,
    w: ReturnType<typeof wireCancelRequest>,
    salesOrderId: string,
    sourceLineId: string,
    quantity: number,
  ): Promise<string> {
    const creator = new ExtraSendLineCreator(w.logistics.lineCompositionManager);
    const [lineId] = await creator.create(tx, salesOrderId, [
      { kind: 'resend', reason: 'missing', sourceLineId, quantity },
    ]);
    const [line] = await tx
      .select({ variantId: wmsTables.salesOrderLines.variantId })
      .from(wmsTables.salesOrderLines)
      .where(eq(wmsTables.salesOrderLines.id, lineId));
    const composition = await tx
      .select({
        skuId: wmsTables.salesOrderLineCompositions.skuId,
        qtyPerUnit: wmsTables.salesOrderLineCompositions.qtyPerUnit,
      })
      .from(wmsTables.salesOrderLineCompositions)
      .where(eq(wmsTables.salesOrderLineCompositions.salesOrderLineId, lineId));
    const opener = new ExchangeShipmentOpener(w.logistics.shipmentReservations, w.logistics.allocationSettler);
    await opener.open(tx, {
      salesOrderId,
      lines: [{ salesOrderLineId: lineId, variantId: line.variantId, quantity, composition }],
      recipientSnapshot: { name: 'IT', address1: 'x' },
      entrancePassword: null,
    });
    return lineId;
  }

  /** `shipment-planning.integration.spec.ts` 의 `seedWaybill` 과 같은 insert */
  async function seedWaybill(tx: DbTx, shipmentId: string) {
    const [shipment] = await tx.select().from(wmsTables.shipments).where(eq(wmsTables.shipments.id, shipmentId));
    await tx.insert(wmsTables.waybills).values({
      shipmentId,
      source: 'manual',
      carrier: 'HANJIN',
      status: 'registered',
      trackingNo: `cancel-tracking-${shipmentId}`,
      manifestVersion: shipment.manifestVersion,
      recipientHash: canonicalFulfillmentRequestHash(shipment.recipientSnapshot),
    });
  }

  async function amendmentsOf(tx: DbTx, salesOrderId: string) {
    return tx
      .select()
      .from(wmsTables.salesOrderAmendments)
      .where(eq(wmsTables.salesOrderAmendments.salesOrderId, salesOrderId));
  }

  async function cancelRequestsOf(tx: DbTx, salesOrderId: string) {
    return tx
      .select()
      .from(wmsTables.salesOrderAmendments)
      .where(
        and(
          eq(wmsTables.salesOrderAmendments.salesOrderId, salesOrderId),
          eq(wmsTables.salesOrderAmendments.reasonCode, CHANNEL_CANCEL_REQUEST_REASON),
        ),
      );
  }

  async function gatewayRowsOf(tx: DbTx, salesOrderId: string) {
    return tx
      .select()
      .from(wmsTables.salesOrderAmendments)
      .where(
        and(
          eq(wmsTables.salesOrderAmendments.salesOrderId, salesOrderId),
          eq(wmsTables.salesOrderAmendments.origin, 'operator'),
          ne(wmsTables.salesOrderAmendments.reasonCode, CHANNEL_CANCEL_REQUEST_REASON),
        ),
      );
  }

  async function cancellationsOf(tx: DbTx, salesOrderId: string) {
    return tx
      .select()
      .from(wmsTables.salesOrderCancellations)
      .where(eq(wmsTables.salesOrderCancellations.salesOrderId, salesOrderId));
  }

  async function linksFrom(tx: DbTx, amendmentId: string) {
    return tx.select().from(wmsTables.businessLinks).where(eq(wmsTables.businessLinks.sourceId, amendmentId));
  }

  async function refundLinksOf(tx: DbTx, salesOrderId: string) {
    return tx
      .select()
      .from(wmsTables.businessLinks)
      .where(
        and(
          eq(wmsTables.businessLinks.sourceId, salesOrderId),
          eq(wmsTables.businessLinks.relationName, 'cancellation_linked_wallet_refund'),
        ),
      );
  }

  async function commandRowsOf(tx: DbTx, idempotencyKey: string) {
    return tx
      .select()
      .from(wmsTables.fulfillmentCommandRequests)
      .where(
        and(
          eq(wmsTables.fulfillmentCommandRequests.commandType, 'order_edit.apply'),
          eq(wmsTables.fulfillmentCommandRequests.idempotencyKey, idempotencyKey),
        ),
      );
  }

  async function orderStatusOf(tx: DbTx, salesOrderId: string): Promise<string> {
    const [row] = await tx
      .select({ status: wmsTables.salesOrders.status })
      .from(wmsTables.salesOrders)
      .where(eq(wmsTables.salesOrders.id, salesOrderId));
    return row.status;
  }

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

  function texts(effects: { text: string }[]): string[] {
    return effects.map((effect) => effect.text);
  }

  function ctxOf(salesOrderId: string, kernelKey: string): ApplyContext {
    return {
      salesOrderId,
      actor: MASTER,
      reason: REASON.reason,
      reasonCode: null,
      note: null,
      requestChannel: null,
      csCaseId: null,
      kernelKey,
    };
  }

  it('cancels a medusa order and keeps the kernel request row as the record', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager } = wire(tx);
      const seed = await seedChannelOrder(tx, w, { withFo: false });
      const edit: CancelEdit = { kind: 'cancel', cancelReason: 'CUSTOMER_REQUEST' };

      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(seen.allowed).toBe(true);
      expect(texts(seen.effects)).toContain('결제한 수단으로 자동 환불됩니다. 따로 계좌이체하지 마세요');

      const result = await manager.apply(
        { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'cancel-medusa-full',
        MASTER,
      );

      const [request, ...others] = await cancelRequestsOf(tx, seed.salesOrderId);
      expect(others).toHaveLength(0);
      expect(result.status).toBe('settling');
      expect(result.amendmentId).toBe(request.id);
      expect(request.createdBy).toBe(MASTER.id);
      expect(await gatewayRowsOf(tx, seed.salesOrderId)).toHaveLength(0);
      expect(result.effects).toEqual(seen.effects);

      // 응답을 잃고 새 키로 같은 본문·같은 토큰을 다시 보내도 두 번 적용되지 않는다
      expect(
        await resendOutcome(() =>
          manager.apply(
            { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
            `k-resend-${randomUUID()}`,
            MASTER,
          ),
        ),
      ).toBe('ORDER_EDIT_ORDER_CLOSED');
    });
  });

  it('refuses what a sellmate waybill holds and rejects a token taken before it was uploaded', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager } = wire(tx);
      const seed = await seedChannelOrder(tx, w, { withFo: false });
      const edit: CancelEdit = {
        kind: 'cancel',
        cancelReason: 'CUSTOMER_REQUEST',
        lines: [{ salesOrderLineId: seed.lineIds[0], quantity: 2 }],
      };
      const before = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(texts(before.effects).some((text) => text.includes('셀메이트'))).toBe(false);

      const [waybill] = await tx
        .insert(wmsTables.sellmateWaybills)
        .values({ salesOrderId: seed.salesOrderId, carrier: 'HANJIN', trackingNo: `it-${randomUUID()}` })
        .returning();

      const unknown = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(texts(unknown.effects)).toContain(
        '셀메이트 송장 1건은 담긴 상품을 알 수 없습니다. 고른 상품이 이미 나갔는지 확인하세요',
      );
      expect(
        await resendOutcome(() =>
          manager.apply(
            { salesOrderId: seed.salesOrderId, edit, previewToken: before.token as string, ...REASON },
            'cancel-before-waybill',
            MASTER,
          ),
        ),
      ).toBe('ORDER_EDIT_PREVIEW_STALE');
      expect(await cancelRequestsOf(tx, seed.salesOrderId)).toHaveLength(0);

      await tx
        .insert(wmsTables.sellmateWaybillItems)
        .values({ waybillId: waybill.id, salesOrderLineId: seed.lineIds[0], quantity: 1 });
      const known = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(known.allowed).toBe(false);
      expect(known.refusal?.code).toBe('ORDER_EDIT_SELLMATE_SHIPPED');
      expect(known.refusal?.message).toContain('셀메이트로 이미 나간 상품은 취소할 수 없습니다 — IT 1개');

      await tx
        .update(wmsTables.sellmateWaybills)
        .set({ voidedAt: new Date(), voidedBy: randomUUID() })
        .where(eq(wmsTables.sellmateWaybills.id, waybill.id));
      const voided = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(voided.token).toBe(before.token);
    });
  });

  it('keeps the sellmate refusal when the waybill arrives after the apply preview passed', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager } = wire(tx);
      const seed = await seedChannelOrder(tx, w, { withFo: false });
      const edit: CancelEdit = {
        kind: 'cancel',
        cancelReason: 'CUSTOMER_REQUEST',
        lines: [{ salesOrderLineId: seed.lineIds[0], quantity: 2 }],
      };
      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
      // 인쇄 업체를 부르는 자리 = 커널의 첫 판정과 적용 트랜잭션 사이
      printGate.mockImplementationOnce(async () => {
        const [waybill] = await tx
          .insert(wmsTables.sellmateWaybills)
          .values({ salesOrderId: seed.salesOrderId, carrier: 'HANJIN', trackingNo: `it-${randomUUID()}` })
          .returning();
        await tx
          .insert(wmsTables.sellmateWaybillItems)
          .values({ waybillId: waybill.id, salesOrderLineId: seed.lineIds[0], quantity: 2 });
        return { vendorCancelled: [], locallyCancelled: [] };
      });

      expect(
        await resendOutcome(() =>
          manager.apply(
            { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
            'waybill-during-apply',
            MASTER,
          ),
        ),
      ).toBe('ORDER_EDIT_SELLMATE_SHIPPED');
      expect(await cancelRequestsOf(tx, seed.salesOrderId)).toHaveLength(0);
    });
  });

  it('reduces a medusa line quantity', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager } = wire(tx);
      const seed = await seedChannelOrder(tx, w, { withFo: false });
      const edit: CancelEdit = {
        kind: 'cancel',
        cancelReason: 'ADMIN_REQUEST',
        lines: [{ salesOrderLineId: seed.lineIds[0], quantity: 1 }],
      };

      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(seen.allowed).toBe(true);
      await manager.apply(
        { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'cancel-medusa-partial',
        MASTER,
      );

      const [request] = await cancelRequestsOf(tx, seed.salesOrderId);
      expect(request.deltas).toEqual([
        {
          type: 'cancel_line',
          salesOrderLineId: seed.lineIds[0],
          channelOrderItemId: seed.lines[0].item,
          quantity: 1,
        },
      ]);
      expect(await orderStatusOf(tx, seed.salesOrderId)).toBe('confirmed');

      // 응답을 잃고 새 키로 같은 본문·같은 토큰을 다시 보내도 두 번 적용되지 않는다
      expect(
        await resendOutcome(() =>
          manager.apply(
            { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
            `k-resend-${randomUUID()}`,
            MASTER,
          ),
        ),
      ).toBe('ORDER_EDIT_PREVIEW_STALE');
    });
  });

  it('passes an already refunded amount to the medusa partial cancel', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager } = wire(tx);
      const seed = await seedChannelOrder(tx, w, { withFo: false });
      const edit: CancelEdit = {
        kind: 'cancel',
        cancelReason: 'ADMIN_REQUEST',
        lines: [{ salesOrderLineId: seed.lineIds[0], quantity: 1 }],
        alreadyRefundedAmount: 1000,
      };

      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(texts(seen.effects)).toContain('이미 돌려준 1,000원은 자동 환불에서 뺍니다');
      await manager.apply(
        { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'cancel-medusa-refunded',
        MASTER,
      );

      const [request] = await cancelRequestsOf(tx, seed.salesOrderId);
      expect(request.metadata).toMatchObject({ request: { command: { alreadyRefundedAmount: 1000 } } });
    });
  });

  it('refuses an already refunded amount on a manual order', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager } = wire(tx);
      const seed = await seedManualOrder(tx, w);
      const edit: CancelEdit = {
        kind: 'cancel',
        cancelReason: 'ADMIN_REQUEST',
        lines: [{ salesOrderLineId: seed.lineIds[0], quantity: 1 }],
        alreadyRefundedAmount: 1000,
      };

      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(seen.allowed).toBe(false);
      expect(seen.refusal).toEqual({
        code: 'ORDER_EDIT_BLOCKED',
        message: '이미 돌려준 금액은 자사몰 주문의 수량 줄이기에만 적을 수 있습니다',
      });
    });
  });

  it('cancels part of a manual order and records it in the same line shape', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager } = wire(tx);
      const seed = await seedManualOrder(tx, w);
      const edit: CancelEdit = {
        kind: 'cancel',
        cancelReason: 'ADMIN_REQUEST',
        lines: [{ salesOrderLineId: seed.lineIds[0], quantity: 1 }],
      };

      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(seen.allowed).toBe(true);
      // 계산기는 수기 주문(3pl)에 추정액을 내지 않는다(0) — 관문은 없는 금액을 지어내지 않는다
      expect(texts(seen.effects)).toContain('환불 결정 대기로 남습니다. 이체한 뒤 [수동 환불 완료]를 누르세요');
      expect(texts(seen.effects).some((text) => text.includes('0원'))).toBe(false);

      const result = await manager.apply(
        { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'cancel-manual-partial',
        MASTER,
      );

      const rows = await gatewayRowsOf(tx, seed.salesOrderId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: result.amendmentId, status: 'applied', createdBy: MASTER.id });
      expect(rows[0].deltas).toEqual([
        {
          type: 'cancel_line',
          salesOrderLineId: seed.lineIds[0],
          channelOrderItemId: seed.lines[0].item,
          quantity: 1,
        },
      ]);
      expect(result.status).toBe('applied');
      const [cancellation, ...more] = await cancellationsOf(tx, seed.salesOrderId);
      expect(more).toHaveLength(0);
      const links = await linksFrom(tx, result.amendmentId);
      expect(links).toEqual([
        expect.objectContaining({
          targetType: 'order_cancellation',
          targetId: cancellation.id,
          relationName: 'applied_by',
        }),
      ]);
      const refunds = await refundLinksOf(tx, seed.salesOrderId);
      expect(refunds).toHaveLength(1);
      expect(refunds[0].metadata).toMatchObject({ refundStatus: 'manual_pending' });

      // 응답을 잃고 새 키로 같은 본문·같은 토큰을 다시 보내도 두 번 적용되지 않는다
      expect(
        await resendOutcome(() =>
          manager.apply(
            { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
            `k-resend-${randomUUID()}`,
            MASTER,
          ),
        ),
      ).toBe('ORDER_EDIT_PREVIEW_STALE');
    });
  });

  it('refuses a full manual cancel after something shipped', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager } = wire(tx);
      const seed = await seedManualOrder(tx, w, true);
      await markLineShipped(tx, seed.lineIds[0], 1);
      const edit: CancelEdit = { kind: 'cancel', cancelReason: 'ADMIN_REQUEST' };

      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_BLOCKED');
      expect(seen.refusal?.message).toMatch(/수량 줄이기|부분 취소/);
    });
  });

  it('refuses a marketplace order with the seller center message', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager } = wire(tx);
      const seed = await seedChannelOrder(tx, w, { withFo: false, salesChannel: 'naver' });
      const edit: CancelEdit = { kind: 'cancel', cancelReason: 'CUSTOMER_REQUEST' };

      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(seen.allowed).toBe(false);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_BLOCKED');
      expect(seen.refusal?.message).toContain('판매자센터');
      expect(await amendmentsOf(tx, seed.salesOrderId)).toHaveLength(0);
      expect(await cancellationsOf(tx, seed.salesOrderId)).toHaveLength(0);
    });
  });

  it('refuses a line of another order', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager } = wire(tx);
      const seed = await seedChannelOrder(tx, w, { withFo: false });
      const other = await seedChannelOrder(tx, w, { withFo: false });
      const edit: CancelEdit = {
        kind: 'cancel',
        cancelReason: 'ADMIN_REQUEST',
        lines: [{ salesOrderLineId: other.lineIds[0], quantity: 1 }],
      };

      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(seen.refusal).toEqual({ code: 'ORDER_EDIT_TARGET_NOT_IN_ORDER', message: '이 주문의 상품 줄이 아닙니다' });
    });
  });

  it('refuses the same line twice', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager } = wire(tx);
      const seed = await seedChannelOrder(tx, w, { withFo: false });
      const edit: CancelEdit = {
        kind: 'cancel',
        cancelReason: 'ADMIN_REQUEST',
        lines: [
          { salesOrderLineId: seed.lineIds[0], quantity: 1 },
          { salesOrderLineId: seed.lineIds[0], quantity: 1 },
        ],
      };

      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(seen.refusal).toEqual({ code: 'ORDER_EDIT_BLOCKED', message: '같은 줄을 두 번 골랐습니다' });
    });
  });

  it('refuses when the print vendor is in production', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager } = wire(tx);
      const seed = await seedChannelOrder(tx, w, { withFo: false });
      await tx.insert(wmsTables.printOrders).values({
        salesOrderId: seed.salesOrderId,
        salesOrderLineId: seed.lineIds[0],
        almondDesignId: randomUUID(),
        status: 'pending',
      });
      // 인쇄 줄은 줄 전체로만 취소한다(커널의 인쇄 gate) — 그 줄 2개 전부
      const edit: CancelEdit = {
        kind: 'cancel',
        cancelReason: 'ADMIN_REQUEST',
        lines: [{ salesOrderLineId: seed.lineIds[0], quantity: 2 }],
      };

      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(seen.allowed).toBe(true);
      expect(texts(seen.effects)).toContain(
        '인쇄물 1건을 업체에서 먼저 취소합니다 — 제작에 들어갔으면 취소가 거절됩니다',
      );

      printGate.mockRejectedValue(new PrintInProductionError());
      const outcome = manager.apply(
        { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'cancel-print-refused',
        MASTER,
      );
      expect(await codeOf(outcome)).toBe('ORDER_EDIT_BLOCKED');
      expect(await commandRowsOf(tx, 'cancel-print-refused')).toHaveLength(0);
      expect(await cancelRequestsOf(tx, seed.salesOrderId)).toHaveLength(0);
      expect(await cancellationsOf(tx, seed.salesOrderId)).toHaveLength(0);
      expect(await orderStatusOf(tx, seed.salesOrderId)).toBe('confirmed');
    });
  });

  it('refuses part of a printed line in preview, as the print gate would at apply', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager } = wire(tx);
      const seed = await seedChannelOrder(tx, w, { withFo: false });
      await tx.insert(wmsTables.printOrders).values({
        salesOrderId: seed.salesOrderId,
        salesOrderLineId: seed.lineIds[0],
        almondDesignId: randomUUID(),
        status: 'pending',
      });
      const edit: CancelEdit = {
        kind: 'cancel',
        cancelReason: 'ADMIN_REQUEST',
        lines: [{ salesOrderLineId: seed.lineIds[0], quantity: 1 }],
      };

      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(seen.refusal).toEqual({
        code: 'ORDER_EDIT_BLOCKED',
        message: '인쇄 상품은 일부 수량만 취소할 수 없습니다. 그 줄 전체를 취소하세요',
      });
    });
  });

  it('needs reopen to cancel a manual order with a box in work', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager, targets } = wire(tx);
      const seed = await seedManualOrder(tx, w, true);
      const [box, ...moreBoxes] = await targets.liveShipmentsOfOrder(tx, seed.salesOrderId);
      expect(moreBoxes).toHaveLength(0);
      await seedWaybill(tx, box.id);
      const edit: CancelEdit = { kind: 'cancel', cancelReason: 'ADMIN_REQUEST' };

      const refused = await manager.preview(seed.salesOrderId, edit, CS);
      expect(refused.allowed).toBe(false);
      expect(refused.refusal?.code).toBe('ORDER_EDIT_NOT_PERMITTED');
      expect(refused.refusal?.message).toContain('출고 재개방');

      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(seen.allowed).toBe(true);
      expect(texts(seen.effects)).toContain(
        '송장·작업이 걸린 상자 1개는 송장을 무효로 하고 취소합니다 — 배치 작업 중이면 작업에서 빠진 뒤 끝납니다',
      );

      const result = await manager.apply(
        { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'cancel-manual-box-in-work',
        MASTER,
      );
      expect(result.status).toBe('applied');
      expect(await cancellationsOf(tx, seed.salesOrderId)).toHaveLength(1);
      // 커널(수기 갈래)은 송장만 걸린 상자를 미루지 않고 그 자리에서 손질한다 — 송장을 무효로 하고 상자를 취소한다(재개방 권한으로).
      // 배치 작업 중인 상자는 대기(recovery_required)로 미룬다. 어느 쪽이든 사람에게 재개방 권한이 있어야 한다
      const [after] = await tx.select().from(wmsTables.shipments).where(eq(wmsTables.shipments.id, box.id));
      const [waybill] = await tx.select().from(wmsTables.waybills).where(eq(wmsTables.waybills.shipmentId, box.id));
      expect(after.status).toBe('canceled');
      expect(waybill.status).toBe('voided');
      expect(await orderStatusOf(tx, seed.salesOrderId)).toBe('cancelled');
    });
  });

  it('needs reopen to cancel a manual order with a planned box', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager, targets } = wire(tx);
      const seed = await seedManualOrder(tx, w, true);
      const [box] = await targets.liveShipmentsOfOrder(tx, seed.salesOrderId);
      // 작업은 없지만 계획된 상자 — 커널은 planned → draft 되돌리기를 손질로 보고 재개방 권한을 요구한다(cancel-readiness)
      await tx.update(wmsTables.shipments).set({ status: 'planned' }).where(eq(wmsTables.shipments.id, box.id));
      const edit: CancelEdit = { kind: 'cancel', cancelReason: 'ADMIN_REQUEST' };

      const refused = await manager.preview(seed.salesOrderId, edit, CS);
      expect(refused.refusal?.code).toBe('ORDER_EDIT_NOT_PERMITTED');

      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(seen.allowed).toBe(true);
      expect(texts(seen.effects).some((text) => text.startsWith('송장·작업이 걸린 상자'))).toBe(false);
      await manager.apply(
        { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'cancel-manual-planned',
        MASTER,
      );
      expect(await orderStatusOf(tx, seed.salesOrderId)).toBe('cancelled');
    });
  });

  it('cancels a manual order with a plain draft box without reopen', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager } = wire(tx);
      const seed = await seedManualOrder(tx, w, true);
      const edit: CancelEdit = { kind: 'cancel', cancelReason: 'ADMIN_REQUEST' };

      const seen = await manager.preview(seed.salesOrderId, edit, CS);
      expect(seen.allowed).toBe(true);
      await manager.apply(
        { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'cancel-manual-draft',
        CS,
      );
      expect(await orderStatusOf(tx, seed.salesOrderId)).toBe('cancelled');
    });
  });

  it('finishes the record when the kernel already ran (medusa full)', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, handler, manager } = wire(tx);
      const seed = await seedChannelOrder(tx, w, { withFo: false });
      const edit: CancelEdit = { kind: 'cancel', cancelReason: 'CUSTOMER_REQUEST' };
      const KEY = 'cancel-retry-medusa';
      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);

      // 커널만 끝났다 — 관문 기록 전에 죽었다
      await handler.delegate(ctxOf(seed.salesOrderId, `${KEY}:cancel`), edit);
      expect(await orderStatusOf(tx, seed.salesOrderId)).toBe('cancelled');

      const result = await manager.apply(
        { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        KEY,
        MASTER,
      );

      const [request, ...others] = await cancelRequestsOf(tx, seed.salesOrderId);
      expect(others).toHaveLength(0);
      expect(result.amendmentId).toBe(request.id);
      expect(request.createdBy).toBe(MASTER.id);
      expect(await gatewayRowsOf(tx, seed.salesOrderId)).toHaveLength(0);
    });
  });

  it('finishes the record when the kernel already ran (manual partial)', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, handler, manager } = wire(tx);
      const seed = await seedManualOrder(tx, w);
      const edit: CancelEdit = {
        kind: 'cancel',
        cancelReason: 'ADMIN_REQUEST',
        lines: [{ salesOrderLineId: seed.lineIds[0], quantity: 1 }],
      };
      const KEY = 'cancel-retry-manual';
      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);

      await handler.delegate(ctxOf(seed.salesOrderId, `${KEY}:cancel`), edit);
      expect(await cancellationsOf(tx, seed.salesOrderId)).toHaveLength(1);

      const result = await manager.apply(
        { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        KEY,
        MASTER,
      );

      const rows = await gatewayRowsOf(tx, seed.salesOrderId);
      expect(rows).toHaveLength(1);
      expect(rows[0].id).toBe(result.amendmentId);
      expect(await cancellationsOf(tx, seed.salesOrderId)).toHaveLength(1);
    });
  });

  // 상자 없는 주문의 일부 취소는 상자·인쇄·주문 상태를 바꾸지 않는다 — 지문이 앞선 취소를 보지 않으면 같은 토큰이 새 키로 또 지난다
  it.each([
    ['manual', '3pl'],
    ['medusa', 'medusa'],
  ] as const)(
    'is stale when the same preview is applied again with a new key (%s, unboxed)',
    async (_label, salesChannel) => {
      await inRollbackTx(db, async (tx) => {
        const { w, manager } = wire(tx);
        const seed =
          salesChannel === '3pl' ? await seedManualOrder(tx, w) : await seedChannelOrder(tx, w, { withFo: false });
        const edit: CancelEdit = {
          kind: 'cancel',
          cancelReason: 'ADMIN_REQUEST',
          lines: [{ salesOrderLineId: seed.lineIds[0], quantity: 1 }],
        };
        const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
        const input = { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON };

        await manager.apply(input, `cancel-twice-a-${salesChannel}`, MASTER);
        const again = manager.apply(input, `cancel-twice-b-${salesChannel}`, MASTER);

        expect(await codeOf(again)).toBe('ORDER_EDIT_PREVIEW_STALE');
        expect(await cancellationsOf(tx, seed.salesOrderId)).toHaveLength(1);
        expect(await cancelRequestsOf(tx, seed.salesOrderId)).toHaveLength(salesChannel === 'medusa' ? 1 : 0);
        expect(await commandRowsOf(tx, `cancel-twice-b-${salesChannel}`)).toHaveLength(0);
      });
    },
  );

  // 커널은 끝났고 관문 기록 전에 죽었다 — 같은 키로 본문을 바꿔 다시 오면 자사몰 커널은 앞 요청 행을 그대로 돌려준다. 관문이 그 행과 본문을 대조한다
  it.each<[string, RetryBody]>([
    ['a different quantity', { lines: [{ index: 0, quantity: 2 }] }],
    ['an already refunded amount', { lines: [{ index: 0, quantity: 1 }], alreadyRefundedAmount: 1000 }],
    ['the whole order', { lines: null }],
  ])('refuses a retry of the same key with %s (medusa)', async (_label, body) => {
    await inRollbackTx(db, async (tx) => {
      const { w, handler, manager } = wire(tx);
      const seed = await seedChannelOrder(tx, w, { withFo: false });
      const KEY = 'cancel-retry-changed-body';
      const first: CancelEdit = {
        kind: 'cancel',
        cancelReason: 'ADMIN_REQUEST',
        lines: [{ salesOrderLineId: seed.lineIds[0], quantity: 1 }],
      };
      await handler.delegate(ctxOf(seed.salesOrderId, `${KEY}:cancel`), first);

      const changed: CancelEdit = {
        kind: 'cancel',
        cancelReason: 'ADMIN_REQUEST',
        ...(body.lines
          ? {
              lines: body.lines.map((line) => ({
                salesOrderLineId: seed.lineIds[line.index],
                quantity: line.quantity,
              })),
            }
          : {}),
        ...(body.alreadyRefundedAmount !== undefined ? { alreadyRefundedAmount: body.alreadyRefundedAmount } : {}),
      };
      const outcome = manager.apply(
        { salesOrderId: seed.salesOrderId, edit: changed, previewToken: 'not-previewed', ...REASON },
        KEY,
        MASTER,
      );

      expect(await codeOf(outcome)).toBe('FULFILLMENT_IDEMPOTENCY_MISMATCH');
      const [request, ...others] = await cancelRequestsOf(tx, seed.salesOrderId);
      expect(others).toHaveLength(0);
      expect(request.createdBy).toBeNull();
      expect(await gatewayRowsOf(tx, seed.salesOrderId)).toHaveLength(0);
      expect(await commandRowsOf(tx, KEY)).toHaveLength(0);
    });
  });

  it('cancels a core-added line of a medusa order without money', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager } = wire(tx);
      const seed = await seedChannelOrder(tx, w, { withFo: true });
      await tx
        .update(wmsTables.salesOrders)
        .set({ walletIntentId: INTENT_ID, totalAmount: TOTAL })
        .where(eq(wmsTables.salesOrders.id, seed.salesOrderId));
      const extraLineId = await addExtraLine(tx, w, seed.salesOrderId, seed.lineIds[0], 1);
      const edit: CancelEdit = {
        kind: 'cancel',
        cancelReason: 'ADMIN_REQUEST',
        lines: [{ salesOrderLineId: extraLineId, quantity: 1 }],
      };

      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(seen.allowed).toBe(true);
      expect(texts(seen.effects)).toContain('더한 줄이라 돌려줄 돈이 없습니다');
      expect(texts(seen.effects).some((text) => text.includes('환불'))).toBe(false);

      const result = await manager.apply(
        { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'cancel-free-medusa',
        MASTER,
      );

      expect(result.status).toBe('applied');
      const rows = await gatewayRowsOf(tx, seed.salesOrderId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: result.amendmentId, status: 'applied', createdBy: MASTER.id });
      expect(rows[0].deltas).toEqual([
        { type: 'cancel_line', salesOrderLineId: extraLineId, channelOrderItemId: null, quantity: 1 },
      ]);
      const [cancellation, ...more] = await cancellationsOf(tx, seed.salesOrderId);
      expect(more).toHaveLength(0);
      expect(await linksFrom(tx, result.amendmentId)).toEqual([
        expect.objectContaining({
          targetType: 'order_cancellation',
          targetId: cancellation.id,
          relationName: 'applied_by',
        }),
      ]);
      expect(await cancelRequestsOf(tx, seed.salesOrderId)).toHaveLength(0);
      expect(await refundLinksOf(tx, seed.salesOrderId)).toHaveLength(0);
      expect(await orderStatusOf(tx, seed.salesOrderId)).toBe('confirmed');

      // 응답을 잃고 새 키로 같은 본문·같은 토큰을 다시 보내도 두 번 적용되지 않는다
      expect(
        await resendOutcome(() =>
          manager.apply(
            { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
            `k-resend-${randomUUID()}`,
            MASTER,
          ),
        ),
      ).toBe('ORDER_EDIT_BLOCKED');
    });
  });

  it('cancels a core-added line of a marketplace order', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager } = wire(tx);
      const seed = await seedChannelOrder(tx, w, { withFo: true, salesChannel: 'naver' });
      const extraLineId = await addExtraLine(tx, w, seed.salesOrderId, seed.lineIds[0], 1);
      const edit: CancelEdit = {
        kind: 'cancel',
        cancelReason: 'ADMIN_REQUEST',
        lines: [{ salesOrderLineId: extraLineId, quantity: 1 }],
      };

      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(seen.allowed).toBe(true);
      expect(texts(seen.effects)).toContain('더한 줄이라 돌려줄 돈이 없습니다');

      const result = await manager.apply(
        { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        'cancel-free-naver',
        MASTER,
      );

      expect(result.status).toBe('applied');
      expect(await gatewayRowsOf(tx, seed.salesOrderId)).toHaveLength(1);
      expect(await cancellationsOf(tx, seed.salesOrderId)).toHaveLength(1);
      expect(await cancelRequestsOf(tx, seed.salesOrderId)).toHaveLength(0);
      expect(await refundLinksOf(tx, seed.salesOrderId)).toHaveLength(0);
    });
  });

  it.each(['medusa', 'naver'] as const)(
    'refuses a mix of bought and core-added lines on a %s order',
    async (salesChannel) => {
      await inRollbackTx(db, async (tx) => {
        const { w, manager } = wire(tx);
        const seed = await seedChannelOrder(tx, w, { withFo: true, salesChannel });
        const extraLineId = await addExtraLine(tx, w, seed.salesOrderId, seed.lineIds[0], 1);
        const edit: CancelEdit = {
          kind: 'cancel',
          cancelReason: 'ADMIN_REQUEST',
          lines: [
            { salesOrderLineId: seed.lineIds[0], quantity: 1 },
            { salesOrderLineId: extraLineId, quantity: 1 },
          ],
        };

        const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
        expect(seen.refusal).toEqual({
          code: 'ORDER_EDIT_BLOCKED',
          message: '보낼 것 더하기로 더한 줄은 따로 취소하세요',
        });
      });
    },
  );

  it('leaves an exchange line mixed with a bought line to the kernel refusal', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager } = wire(tx);
      const seed = await seedChannelOrder(tx, w, { withFo: true });
      const { exchangeLineId } = await insertExchange(tx, {
        salesOrderId: seed.salesOrderId,
        sourceLineId: seed.lineIds[0],
        quantity: 1,
      });
      const edit: CancelEdit = {
        kind: 'cancel',
        cancelReason: 'ADMIN_REQUEST',
        lines: [
          { salesOrderLineId: seed.lineIds[1], quantity: 1 },
          { salesOrderLineId: exchangeLineId, quantity: 1 },
        ],
      };

      // 교환 줄은 따로 취소할 수도 없다 — «보낼 것 더하기로 더한 줄은 따로 취소하세요»가 아니라 커널의 교환 줄 거절
      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(seen.refusal?.code).toBe('ORDER_EDIT_BLOCKED');
      expect(seen.refusal?.message).toContain('교환 줄은 취소할 수 없습니다');
    });
  });

  it('refuses a medusa full cancel turned «remaining only» that would take an added line', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager } = wire(tx);
      const seed = await seedChannelOrder(tx, w, { withFo: true });
      await addExtraLine(tx, w, seed.salesOrderId, seed.lineIds[0], 1);
      // 수량만 찍는 지름길이라 미리보기 판정(planCancellation)까지만 맞다 — 맞추기를 부르는 opener 뒤에 찍는다
      await markLineShipped(tx, seed.lineIds[0], 1);
      const edit: CancelEdit = { kind: 'cancel', cancelReason: 'ADMIN_REQUEST' };

      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(seen.refusal).toEqual({
        code: 'ORDER_EDIT_BLOCKED',
        message: '보낼 것 더하기로 더한 줄이 남아 있습니다 — 그 줄을 먼저 따로 취소하세요',
      });
    });
  });

  it('keeps the channel path for an added line that carries a price, as the kernel does', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager } = wire(tx);
      const seed = await seedChannelOrder(tx, w, { withFo: true });
      const extraLineId = await addExtraLine(tx, w, seed.salesOrderId, seed.lineIds[0], 1);
      // 0원 불변식을 생성기 밖에서 깬 줄 — 커널(`isMoneyFree`)과 같이 돈 없는 갈래로 보내지 않는다
      await tx
        .update(wmsTables.salesOrderLines)
        .set({ totalPrice: 1000 })
        .where(eq(wmsTables.salesOrderLines.id, extraLineId));
      const edit: CancelEdit = {
        kind: 'cancel',
        cancelReason: 'ADMIN_REQUEST',
        lines: [{ salesOrderLineId: extraLineId, quantity: 1 }],
      };

      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(seen.refusal).toEqual({
        code: 'ORDER_EDIT_BLOCKED',
        message: '채널 줄 번호가 없는 상품은 자사몰에 취소를 요청할 수 없습니다',
      });
    });
  });

  it('refuses an already refunded amount on a core-added line', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager } = wire(tx);
      const seed = await seedChannelOrder(tx, w, { withFo: true });
      const extraLineId = await addExtraLine(tx, w, seed.salesOrderId, seed.lineIds[0], 1);
      const edit: CancelEdit = {
        kind: 'cancel',
        cancelReason: 'ADMIN_REQUEST',
        lines: [{ salesOrderLineId: extraLineId, quantity: 1 }],
        alreadyRefundedAmount: 1000,
      };

      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(seen.refusal).toEqual({
        code: 'ORDER_EDIT_BLOCKED',
        message: '더한 줄의 취소엔 이미 돌려준 금액을 적지 않습니다',
      });
    });
  });

  it('finishes the record when the money-free kernel already ran', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, handler, manager } = wire(tx);
      const seed = await seedChannelOrder(tx, w, { withFo: true });
      const extraLineId = await addExtraLine(tx, w, seed.salesOrderId, seed.lineIds[0], 1);
      const edit: CancelEdit = {
        kind: 'cancel',
        cancelReason: 'ADMIN_REQUEST',
        lines: [{ salesOrderLineId: extraLineId, quantity: 1 }],
      };
      const KEY = 'cancel-retry-free';
      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);

      // 커널만 끝났다 — 관문 기록 전에 죽었다
      await handler.delegate(ctxOf(seed.salesOrderId, `${KEY}:cancel`), edit);
      expect(await cancellationsOf(tx, seed.salesOrderId)).toHaveLength(1);

      const result = await manager.apply(
        { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON },
        KEY,
        MASTER,
      );

      const rows = await gatewayRowsOf(tx, seed.salesOrderId);
      expect(rows).toHaveLength(1);
      expect(rows[0].id).toBe(result.amendmentId);
      expect(result.status).toBe('applied');
      expect(await cancellationsOf(tx, seed.salesOrderId)).toHaveLength(1);
      expect(await cancelRequestsOf(tx, seed.salesOrderId)).toHaveLength(0);
    });
  });

  // 같은 키가 돈 없는 취소와 자사몰 채널 취소 사이를 오가면 커널은 대조하지 않는다(갈래마다 자기 재생 기록만 본다) — 관문이 커널을 부르기 전에 막는다
  it.each(['core-added first', 'bought first'] as const)(
    'refuses a retry of the same key that switches route (%s, medusa)',
    async (order) => {
      await inRollbackTx(db, async (tx) => {
        const { w, handler, manager } = wire(tx);
        const seed = await seedChannelOrder(tx, w, { withFo: true });
        const extraLineId = await addExtraLine(tx, w, seed.salesOrderId, seed.lineIds[0], 1);
        const free: CancelEdit = {
          kind: 'cancel',
          cancelReason: 'ADMIN_REQUEST',
          lines: [{ salesOrderLineId: extraLineId, quantity: 1 }],
        };
        const bought: CancelEdit = {
          kind: 'cancel',
          cancelReason: 'ADMIN_REQUEST',
          lines: [{ salesOrderLineId: seed.lineIds[0], quantity: 1 }],
        };
        const [first, second] = order === 'core-added first' ? [free, bought] : [bought, free];
        const KEY = 'cancel-retry-switch';
        await handler.delegate(ctxOf(seed.salesOrderId, `${KEY}:cancel`), first);
        const requestsBefore = (await cancelRequestsOf(tx, seed.salesOrderId)).length;
        const cancellationsBefore = (await cancellationsOf(tx, seed.salesOrderId)).length;
        // 바뀐 본문도 그 자체로는 받을 수 있는 편집이다 — 토큰이 살아 있어도 키가 갈래를 바꾸면 거절한다
        const seen = await manager.preview(seed.salesOrderId, second, MASTER);
        expect(seen.allowed).toBe(true);

        const outcome = manager.apply(
          { salesOrderId: seed.salesOrderId, edit: second, previewToken: seen.token as string, ...REASON },
          KEY,
          MASTER,
        );

        expect(await codeOf(outcome)).toBe('FULFILLMENT_IDEMPOTENCY_MISMATCH');
        expect(await cancelRequestsOf(tx, seed.salesOrderId)).toHaveLength(requestsBefore);
        expect(await cancellationsOf(tx, seed.salesOrderId)).toHaveLength(cancellationsBefore);
        expect(await gatewayRowsOf(tx, seed.salesOrderId)).toHaveLength(0);
        expect(await commandRowsOf(tx, KEY)).toHaveLength(0);
      });
    },
  );

  it('refuses a reason and note longer than a box operation holds before calling the kernel', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager } = wire(tx);
      const seed = await seedManualOrder(tx, w, true);
      const edit: CancelEdit = { kind: 'cancel', cancelReason: 'ADMIN_REQUEST' };
      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
      expect(seen.allowed).toBe(true);

      const outcome = manager.apply(
        {
          salesOrderId: seed.salesOrderId,
          edit,
          previewToken: seen.token as string,
          ...REASON,
          note: '가'.repeat(600),
        },
        'cancel-long-note',
        MASTER,
      );

      expect(await codeOf(outcome)).toBe('ORDER_EDIT_BLOCKED');
      await outcome.catch((error: Error) =>
        expect(error.message).toBe('사유와 메모를 합쳐 500자를 넘을 수 없습니다. 메모를 줄여 주세요'),
      );
      expect(await cancellationsOf(tx, seed.salesOrderId)).toHaveLength(0);
      expect(await commandRowsOf(tx, 'cancel-long-note')).toHaveLength(0);
      expect(await orderStatusOf(tx, seed.salesOrderId)).toBe('confirmed');
    });
  });

  it('replays the same response for the same idempotency key', async () => {
    await inRollbackTx(db, async (tx) => {
      const { w, manager } = wire(tx);
      const seed = await seedManualOrder(tx, w);
      const edit: CancelEdit = {
        kind: 'cancel',
        cancelReason: 'ADMIN_REQUEST',
        lines: [{ salesOrderLineId: seed.lineIds[0], quantity: 1 }],
      };
      const seen = await manager.preview(seed.salesOrderId, edit, MASTER);
      const input = { salesOrderId: seed.salesOrderId, edit, previewToken: seen.token as string, ...REASON };

      const first = await manager.apply(input, 'cancel-replay', MASTER);
      const second = await manager.apply(input, 'cancel-replay', MASTER);

      expect(second.amendmentId).toBe(first.amendmentId);
      expect(second).toEqual(first);
      expect(await cancellationsOf(tx, seed.salesOrderId)).toHaveLength(1);
      expect(await gatewayRowsOf(tx, seed.salesOrderId)).toHaveLength(1);
    });
  });
});
