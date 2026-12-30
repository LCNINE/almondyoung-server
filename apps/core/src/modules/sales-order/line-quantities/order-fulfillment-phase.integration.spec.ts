// jest moduleNameMapper 가 bare `@packages/event-contracts` 를 못 잡아 module-not-found 로 죽는다.
// 매핑되는 서브패스로 requireActual 하는 것이 이 레포의 상시 우회다(일별 통계 시나리오가 SalesOrdersService 를 만든다).
jest.mock(
  '@packages/event-contracts',
  () => jest.requireActual<typeof import('@packages/event-contracts')>('@packages/event-contracts/index'),
  { virtual: true },
);

import { randomUUID } from 'crypto';
import { BadRequestException } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import type { PrintOrderStatus } from '../../print-order/schema/print-order.schema';
import * as f from '../../fulfillment/order-progress/__support__/order-progress.fixtures';
import { inRollbackTx, makeDb } from '../../fulfillment/services/__support__';
import type { StoreFulfillmentStatus } from '../dto/store-order-actions.dto';
import { SalesOrdersService } from '../services/sales-orders.service';
import { StoreSalesOrdersService } from '../services/store-sales-orders.service';
import { CancellationRefundManager } from '../cancellation-refund/cancellation-refund.manager';
import { OrderCancellation } from '../order-cancellation/order-cancellation';
import { OrderCancellationReader } from '../order-cancellation/order-cancellation.reader';
import { PrintOrderReader } from '../../print-order/services/print-order.reader';
import { insertCustomerReturn, seedComponentSku, seedDeliveredLine } from './__support__/claim-facts.fixtures';
import { recallParcel, seedDispatchedParcel, seedSupplierShare } from './__support__/shipment-facts.fixtures';
import { type OrderShipmentPhase, orderFulfillmentPhaseSql } from './order-fulfillment-phase.sql';
import { type DigitalLinePhase, digitalLinePhasesSql } from './digital-line-phase.sql';
import {
  digitalAssetOwnerships,
  digitalAssets,
  productVariantDigitalAssetLinks,
} from '../../library/schema/library.schema';
import { readOrderFulfillmentPhases } from './order-fulfillment-phase.reader';

/**
 * 진행 단계 사다리 한 벌(`orderFulfillmentPhaseSql`)을 실 Postgres 로 고정한다 (K6 PR2b).
 * 옛 관리자 단계 spec(`order-shipment-phase.integration.spec.ts`)과 옛 고객 유닛(`store-sales-orders.service.spec.ts`
 * 의 `buildActionsView fulfillmentStatus (V2)`)의 시나리오를 옮겨 왔다 — 두 화면이 같은 사다리를 읽으므로 기대값은
 * (관리자, 고객, any_shipped) 세 칸을 함께 단언한다.
 *
 * 출고·배송은 실제 쓰기 경로 모양의 픽스처(`seedDispatchedParcel`·`recallParcel`)로만 만든다 — 상자 status 만 바꾼
 * 데이터는 수량이 없어 사다리가 움직임으로 보지 않는다(P5). 상자는 `planned`·`draft` 로 만들고 발송이 status 를 바꾼다.
 *
 * 실행: `DATABASE_URL=postgresql://… npx jest --runInBand --runTestsByPath <이 파일>`
 */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

type Phase = [admin: OrderShipmentPhase, store: StoreFulfillmentStatus, anyShipped: boolean];
type PhaseRow = {
  sales_order_id: string;
  admin_phase: OrderShipmentPhase;
  store_phase: StoreFulfillmentStatus;
  any_shipped: boolean;
};
type Order = { salesOrderId: string; lineId: string };

// 고객 actions 의 협력자 — 커널도 같은 가짜로 만든다(K7). 정산 사실·인쇄 행 읽기만 잇는다
function storeServiceFor(tx: DbTx): StoreSalesOrdersService {
  const db = { db: tx };
  const salesOrders = {};
  const cancelRequests = { settlementFactsFor: () => Promise.resolve([]) };
  const printOrders = new PrintOrderReader({ run: <T>(fn: (trx: DbTx) => Promise<T>) => fn(tx) } as never);
  const printCancellation = {};
  return new StoreSalesOrdersService(
    db as never,
    {} as never,
    cancelRequests as never,
    printOrders,
    new OrderCancellation(
      db as never,
      salesOrders as never,
      cancelRequests as never,
      printOrders,
      printCancellation as never,
      {} as never,
      new OrderCancellationReader(),
      new CancellationRefundManager(db as never, salesOrders as never, {} as never),
    ),
    new CancellationRefundManager(db as never, salesOrders as never, {} as never),
  );
}

describeIfDb('orderFulfillmentPhaseSql — 진행 단계 사다리 한 벌 (K6 PR2b)', () => {
  jest.setTimeout(120_000);
  const { sql: client, db } = makeDb(DATABASE_URL as string);
  afterAll(async () => {
    await client.end();
  });

  async function phaseOf(tx: DbTx, o: Order): Promise<Phase> {
    const phases = await readOrderFulfillmentPhases(tx, [o.salesOrderId]);
    expect(phases.size).toBe(1);
    const phase = phases.get(o.salesOrderId);
    if (!phase) throw new Error(`phase missing for ${o.salesOrderId}`);
    return [phase.adminPhase, phase.storePhase, phase.anyShipped];
  }

  /** 셀메이트 스크립트(`mark-core-shipped.js`)가 쓰는 모양 — SO shipped, FO shipped·shipped_at, FOI shipped_qty=qty */
  async function markCellmateShipped(tx: DbTx, o: Order, foId?: string): Promise<void> {
    await tx
      .update(wmsTables.salesOrders)
      .set({ status: 'shipped' })
      .where(eq(wmsTables.salesOrders.id, o.salesOrderId));
    if (!foId) return;
    await tx
      .update(wmsTables.fulfillmentOrders)
      .set({ status: 'shipped', shippedAt: new Date() })
      .where(eq(wmsTables.fulfillmentOrders.id, foId));
    await tx
      .update(wmsTables.fulfillmentOrderItems)
      .set({ shippedQty: sql`${wmsTables.fulfillmentOrderItems.qty}`, status: 'shipped' })
      .where(eq(wmsTables.fulfillmentOrderItems.fulfillmentOrderId, foId));
  }

  /** 직배만 있는 주문의 입점사 발송 — 발송된 입점사 상자와 FOI shipped_qty=qty 가 같이 간다(K3 PR4) */
  async function seedShippedSupplierBox(tx: DbTx, w: f.World, o: Order) {
    return seedSupplierShare(tx, w, o, { stage: 'shipped' });
  }

  /** 한진 확인과 사람 확인이 공통으로 남기는 배송완료 추적 사실. */
  async function markSupplierDelivered(tx: DbTx, shipmentId: string): Promise<void> {
    const now = new Date();
    const [attempt] = await tx
      .insert(wmsTables.dispatchAttempts)
      .values({
        shipmentId,
        attemptNo: 1,
        kind: 'supplier',
        status: 'dispatched',
        idempotencyKey: `supplier-phase-${randomUUID()}`,
        dispatchedAt: now,
      })
      .returning({ id: wmsTables.dispatchAttempts.id });

    await tx.insert(wmsTables.shipmentTracking).values({
      shipmentId,
      dispatchAttemptId: attempt.id,
      status: 'delivered',
      timestamp: now,
    });
    await tx
      .update(wmsTables.shipments)
      .set({ status: 'delivered', deliveredAt: now })
      .where(eq(wmsTables.shipments.id, shipmentId));
  }

  /** 인쇄 외주 라인 하나 + 그 인쇄 행. 인쇄 라인은 FOI 가 없다 */
  async function seedPrint(tx: DbTx, o: Order, status: PrintOrderStatus): Promise<void> {
    const [line] = await tx
      .insert(wmsTables.salesOrderLines)
      .values({
        salesOrderId: o.salesOrderId,
        variantId: randomUUID(),
        productName: 'PRINT',
        quantity: 1,
        unitPrice: 1000,
      })
      .returning();
    await tx.insert(wmsTables.printOrders).values({
      salesOrderId: o.salesOrderId,
      salesOrderLineId: line.id,
      almondDesignId: randomUUID(),
      status,
    });
  }

  async function dispatch(
    tx: DbTx,
    w: f.World,
    box: { shipmentId: string; lineIds: string[] },
    foItemId: string,
    qty: number,
    delivered: boolean,
  ): Promise<{ dispatchAttemptId: string }> {
    return seedDispatchedParcel(tx, w, {
      shipmentId: box.shipmentId,
      lines: [{ shipmentLineId: box.lineIds[0], foItemId, qty }],
      delivered,
    });
  }

  /** 주문 수량 2, 소포 둘(각 1) — 나눠 보낸 주문 모양 */
  async function seedTwoBoxOrder(tx: DbTx, w: f.World, status: 'draft' | 'planned' | 'recovery_required' = 'draft') {
    const o = await f.seedOrder(tx, { quantity: 2 });
    const fo = await f.seedFo(tx, w, o, { status: 'processing', qty: 2 });
    const first = await f.seedBox(tx, w, [fo.foItemId], { status: 'planned', qty: [1] });
    // 복구 상자는 사유 코드가 있어야 한다(상자 체크 제약)
    const second = await f.seedBox(tx, w, [fo.foItemId], {
      status,
      qty: [1],
      recoveryCode: status === 'recovery_required' ? 'CONSOLIDATION_PENDING' : undefined,
    });
    return { o, fo, first, second };
  }

  // ── 옛 관리자 spec 이식 ──

  it('cellmate shipped order without boxes', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await f.seedOrder(tx, { status: 'pending' });
      const fo = await f.seedFo(tx, w, o);
      await markCellmateShipped(tx, o, fo.foId);
      expect(await phaseOf(tx, o)).toEqual(['external_shipped', 'shipping', true]);
    });
  });

  it('cellmate shipped order with a core box', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await f.seedOrder(tx, { status: 'pending' });
      const fo = await f.seedFo(tx, w, o);
      await f.seedBox(tx, w, [fo.foItemId], { status: 'draft' });
      await markCellmateShipped(tx, o, fo.foId);
      // SO 외부 출고가 core 상자보다 먼저 이긴다 — 같은 주문을 두 번 세지 않으려는 순서다
      expect(await phaseOf(tx, o)).toEqual(['external_shipped', 'shipping', true]);
    });
  });

  it('cancelled order with a remaining box', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await f.seedOrder(tx, { status: 'cancelled' });
      const fo = await f.seedFo(tx, w, o, { status: 'processing' });
      await f.seedBox(tx, w, [fo.foItemId], { status: 'draft' });
      expect(await phaseOf(tx, o)).toEqual(['cancelled', 'canceled', false]);
    });
  });

  it('pending order', async () => {
    await inRollbackTx(db, async (tx) => {
      const o = await f.seedOrder(tx, { status: 'pending' });
      // core 주문은 결제가 끝난 뒤에 들어온다 — SO pending 은 결제 대기가 아니라 진행 중이다
      expect(await phaseOf(tx, o)).toEqual(['preparing', 'not_created', false]);
    });
  });

  it('one of two parcels dispatched', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const { o, fo, first } = await seedTwoBoxOrder(tx, w);
      await dispatch(tx, w, first, fo.foItemId, 1, false);
      expect(await phaseOf(tx, o)).toEqual(['shipping', 'shipping', true]);
    });
  });

  it('both parcels delivered', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const { o, fo, first, second } = await seedTwoBoxOrder(tx, w, 'planned');
      await dispatch(tx, w, first, fo.foItemId, 1, true);
      await dispatch(tx, w, second, fo.foItemId, 1, true);
      expect(await phaseOf(tx, o)).toEqual(['delivered', 'delivered', true]);
    });
  });

  it('confirmed order with fo and no parcel', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await f.seedOrder(tx);
      await f.seedFo(tx, w, o, { status: 'processing' });
      expect(await phaseOf(tx, o)).toEqual(['preparing', 'preparing', false]);
    });
  });

  it('canceled box is ignored', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await f.seedOrder(tx);
      const fo = await f.seedFo(tx, w, o, { status: 'processing' });
      await f.seedBox(tx, w, [fo.foItemId], { status: 'canceled' });
      await f.seedBox(tx, w, [fo.foItemId], { status: 'draft' });
      expect(await phaseOf(tx, o)).toEqual(['preparing', 'preparing', false]);
    });
  });

  it('forwarded drop-ship moves but is not shipped', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await f.seedOrder(tx);
      const { foItemId } = await seedSupplierShare(tx, w, o, { stage: 'forwarded' });
      // 아직 출고되지 않아 «준비 중»이다. 고객 셀프취소는 넘김 사실로 따로 막는다.
      expect(await phaseOf(tx, o)).toEqual(['preparing', 'preparing', false]);
      expect((await readOrderFulfillmentPhases(tx, [o.salesOrderId])).get(o.salesOrderId)?.hasForwarded).toBe(true);
      const [item] = await tx
        .select({ shippedQty: wmsTables.fulfillmentOrderItems.shippedQty })
        .from(wmsTables.fulfillmentOrderItems)
        .where(eq(wmsTables.fulfillmentOrderItems.id, foItemId));
      expect(item.shippedQty).toBe(0);
    });
  });

  it('drop-ship not yet handed off is preparing', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await f.seedOrder(tx);
      await seedSupplierShare(tx, w, o, { stage: 'pending' });
      expect(await phaseOf(tx, o)).toEqual(['preparing', 'preparing', false]);
    });
  });

  it('공급처 상자 하나는 발송하고 하나는 넘기기만 하면 배송 중이다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await f.seedOrder(tx);
      const first = await seedSupplierShare(tx, w, o, { stage: 'shipped' });
      const [secondLine] = await tx
        .insert(wmsTables.salesOrderLines)
        .values({
          salesOrderId: o.salesOrderId,
          variantId: randomUUID(),
          productName: 'DIRECT-2',
          quantity: 1,
          unitPrice: 1000,
        })
        .returning();
      await seedSupplierShare(
        tx,
        w,
        { salesOrderId: o.salesOrderId, lineId: secondLine.id },
        {
          stage: 'forwarded',
          foId: first.foId,
        },
      );

      expect(await phaseOf(tx, o)).toEqual(['shipping', 'shipping', true]);
      expect((await readOrderFulfillmentPhases(tx, [o.salesOrderId])).get(o.salesOrderId)?.hasForwarded).toBe(true);
    });
  });

  it('발송만 된 공급처 주문은 배송 중이다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await f.seedOrder(tx);
      await seedShippedSupplierBox(tx, w, o);
      expect(await phaseOf(tx, o)).toEqual(['shipping', 'shipping', true]);
    });
  });

  it('공급처의 실제 배송완료 추적이 남으면 배송 완료다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await f.seedOrder(tx);
      const box = await seedShippedSupplierBox(tx, w, o);

      await markSupplierDelivered(tx, box.shipmentId);

      expect(await phaseOf(tx, o)).toEqual(['delivered', 'delivered', true]);
    });
  });

  it('공급처 상자가 이동 중이어도 배송 완료 추적 전에는 배송 중이다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await f.seedOrder(tx);
      const box = await seedShippedSupplierBox(tx, w, o);

      await tx
        .update(wmsTables.shipments)
        .set({ status: 'in_transit' })
        .where(eq(wmsTables.shipments.id, box.shipmentId));

      expect(await phaseOf(tx, o)).toEqual(['shipping', 'shipping', true]);
    });
  });

  /** 섞인 주문 — 창고 라인(실제 발송한 소포 하나) + 직배 라인(입점사 상자 하나, 같은 FO) */
  async function seedMixedDispatchedOrder(
    tx: DbTx,
    w: f.World,
    stage: 'forwarded' | 'shipped',
    delivered = true,
  ): Promise<Order & { supplierShipmentId: string }> {
    const o = await f.seedOrder(tx);
    const fo = await f.seedFo(tx, w, o, { status: 'processing' });
    const box = await f.seedBox(tx, w, [fo.foItemId], { status: 'planned' });
    await dispatch(tx, w, box, fo.foItemId, 1, delivered);
    const [directLine] = await tx
      .insert(wmsTables.salesOrderLines)
      .values({
        salesOrderId: o.salesOrderId,
        variantId: randomUUID(),
        productName: 'DIRECT',
        quantity: 1,
        unitPrice: 1000,
      })
      .returning();
    const supplierBox = await seedSupplierShare(
      tx,
      w,
      { salesOrderId: o.salesOrderId, lineId: directLine.id },
      { stage, foId: fo.foId },
    );
    return { ...o, supplierShipmentId: supplierBox.shipmentId };
  }

  it('창고 몫만 배송 완료되고 공급처 몫은 발송이면 배송 중이다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await seedMixedDispatchedOrder(tx, w, 'shipped');
      expect(await phaseOf(tx, o)).toEqual(['shipping', 'shipping', true]);
    });
  });

  it('창고와 공급처 몫 모두 실제 배송 완료되면 주문도 완료다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await seedMixedDispatchedOrder(tx, w, 'shipped');

      await markSupplierDelivered(tx, o.supplierShipmentId);

      expect(await phaseOf(tx, o)).toEqual(['delivered', 'delivered', true]);
    });
  });

  it('공급처 상자 둘 중 하나만 실제 배송 완료면 주문은 계속 배송 중이다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await f.seedOrder(tx);
      const first = await seedShippedSupplierBox(tx, w, o);
      const [line] = await tx
        .insert(wmsTables.salesOrderLines)
        .values({
          salesOrderId: o.salesOrderId,
          variantId: randomUUID(),
          productName: 'DIRECT-2',
          quantity: 1,
          unitPrice: 1000,
        })
        .returning();
      const second = await seedSupplierShare(
        tx,
        w,
        { salesOrderId: o.salesOrderId, lineId: line.id },
        { stage: 'shipped', foId: first.foId },
      );
      await tx
        .update(wmsTables.fulfillmentOrders)
        .set({ totalQty: 2 })
        .where(eq(wmsTables.fulfillmentOrders.id, first.foId));

      await markSupplierDelivered(tx, first.shipmentId);
      expect(await phaseOf(tx, o)).toEqual(['shipping', 'shipping', true]);

      await markSupplierDelivered(tx, second.shipmentId);
      expect(await phaseOf(tx, o)).toEqual(['delivered', 'delivered', true]);
    });
  });

  it('warehouse delivered and drop-ship forwarded is shipping', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await seedMixedDispatchedOrder(tx, w, 'forwarded');
      expect(await phaseOf(tx, o)).toEqual(['shipping', 'shipping', true]);
    });
  });

  it('창고 상자는 나갔고 공급처 상자는 넘기기만 한 주문은 배송 중이다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await seedMixedDispatchedOrder(tx, w, 'forwarded', false);
      expect(await phaseOf(tx, o)).toEqual(['shipping', 'shipping', true]);
      expect((await readOrderFulfillmentPhases(tx, [o.salesOrderId])).get(o.salesOrderId)?.hasForwarded).toBe(true);
    });
  });

  it('one row per order in scope', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      // 상자 둘·인쇄 행 둘을 가진 주문도, FO·인쇄가 없는 주문도 주문당 한 행이어야 한다
      const moving = await seedTwoBoxOrder(tx, w);
      await dispatch(tx, w, moving.first, moving.fo.foItemId, 1, false);
      await seedPrint(tx, moving.o, 'submitted');
      await seedPrint(tx, moving.o, 'shipped');
      const withoutFo = await f.seedOrder(tx);
      const printOnly = await f.seedOrder(tx);
      await seedPrint(tx, printOnly, 'delivered');
      const ids = [moving.o.salesOrderId, withoutFo.salesOrderId, printOnly.salesOrderId];

      const rows = await tx.execute<PhaseRow>(
        orderFulfillmentPhaseSql(
          sql`select x.id from unnest(ARRAY[${sql.join(
            ids.map((id) => sql`${id}::uuid`),
            sql`, `,
          )}]::uuid[]) as x(id)`,
        ),
      );
      expect(rows).toHaveLength(3);
      expect(
        Object.fromEntries(rows.map((r) => [r.sales_order_id, [r.admin_phase, r.store_phase, r.any_shipped]])),
      ).toEqual({
        [moving.o.salesOrderId]: ['shipping', 'shipping', true],
        [withoutFo.salesOrderId]: ['preparing', 'not_created', false],
        [printOnly.salesOrderId]: ['delivered', 'delivered', true],
      });

      // 없는 주문 id 는 행을 내지 않는다 — 행은 판매주문에서 시작한다
      expect((await readOrderFulfillmentPhases(tx, [randomUUID()])).size).toBe(0);
      expect((await readOrderFulfillmentPhases(tx, [])).size).toBe(0);
    });
  });

  it('daily stats count cellmate shipped orders as externalShipped and not as preparing', async () => {
    // 오래된 날짜를 골라 기존 행이 거의 없게 하되, 남은 행이 있어도 되도록 넣기 전/후 차이를 본다
    const day = new Date(Date.UTC(2020, 5, 15, 3, 0, 0)); // KST 2020-06-15 정오
    const bucket = '2020-06-15';
    await inRollbackTx(db, async (tx) => {
      const service = new SalesOrdersService(
        { db: tx } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );
      const pointOf = async () => (await service.getDailyStatusStats(bucket, bucket)).series[0];
      const before = await pointOf();

      const w = await f.seedWorld(tx);
      await f.seedOrder(tx, { status: 'pending', createdAt: day }); // preparing (FO 전)
      await f.seedOrder(tx, { status: 'confirmed', createdAt: day }); // preparing (FO 전)
      {
        // shipping — 소포 둘 중 하나 발송
        const o = await f.seedOrder(tx, { quantity: 2, createdAt: day });
        const fo = await f.seedFo(tx, w, o, { status: 'processing', qty: 2 });
        const first = await f.seedBox(tx, w, [fo.foItemId], { status: 'planned', qty: [1] });
        await f.seedBox(tx, w, [fo.foItemId], { status: 'draft', qty: [1] });
        await dispatch(tx, w, first, fo.foItemId, 1, false);
      }
      {
        // delivered — 소포 하나 배송완료
        const o = await f.seedOrder(tx, { createdAt: day });
        const fo = await f.seedFo(tx, w, o, { status: 'processing' });
        const box = await f.seedBox(tx, w, [fo.foItemId], { status: 'planned' });
        await dispatch(tx, w, box, fo.foItemId, 1, true);
      }
      {
        // externalShipped — FO 없는 셀메이트 출고
        const o = await f.seedOrder(tx, { status: 'pending', createdAt: day });
        await markCellmateShipped(tx, o);
      }
      {
        // externalShipped — core 상자가 있어도
        const o = await f.seedOrder(tx, { status: 'delivered', createdAt: day });
        const fo = await f.seedFo(tx, w, o);
        await f.seedBox(tx, w, [fo.foItemId], { status: 'draft' });
      }
      {
        // cancelled — 남은 상자가 있어도
        const o = await f.seedOrder(tx, { status: 'cancelled', createdAt: day });
        const fo = await f.seedFo(tx, w, o, { status: 'processing' });
        await f.seedBox(tx, w, [fo.foItemId], { status: 'draft' });
      }
      {
        // digital — 줄이 전부 디지털이면 준비중이 아니다
        const o = await f.seedOrder(tx, { status: 'pending', createdAt: day });
        await tx
          .update(wmsTables.salesOrderLines)
          .set({ fulfillmentKind: 'digital' })
          .where(eq(wmsTables.salesOrderLines.id, o.lineId));
      }

      const after = await pointOf();
      const delta = (
        k: 'pending' | 'preparing' | 'shipping' | 'delivered' | 'externalShipped' | 'cancelled' | 'digital' | 'total',
      ) => after[k] - before[k];
      expect(delta('pending')).toBe(0);
      expect(delta('preparing')).toBe(2);
      expect(delta('shipping')).toBe(1);
      expect(delta('delivered')).toBe(1);
      expect(delta('externalShipped')).toBe(2);
      expect(delta('cancelled')).toBe(1);
      expect(delta('digital')).toBe(1);
      expect(delta('total')).toBe(8);
    });
  });

  // ── 옛 고객 유닛 이식 (store-sales-orders.service.spec.ts 의 buildActionsView fulfillmentStatus) ──

  it('print only all delivered', async () => {
    await inRollbackTx(db, async (tx) => {
      const o = await f.seedOrder(tx);
      await seedPrint(tx, o, 'delivered');
      // P1 — 옛 관리자 뱃지는 인쇄를 안 봐서 preparing 이었다
      expect(await phaseOf(tx, o)).toEqual(['delivered', 'delivered', true]);
    });
  });

  it('print only one shipped one submitted', async () => {
    await inRollbackTx(db, async (tx) => {
      const o = await f.seedOrder(tx);
      await seedPrint(tx, o, 'shipped');
      await seedPrint(tx, o, 'submitted');
      expect(await phaseOf(tx, o)).toEqual(['shipping', 'shipping', true]); // P1
    });
  });

  it('fo ready and print shipped', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await f.seedOrder(tx);
      await f.seedFo(tx, w, o, { status: 'ready' });
      await seedPrint(tx, o, 'shipped');
      // 인쇄 shipped 는 출고 사실이자 이행 단위다 — 창고가 준비중이어도 shipping (P1)
      expect(await phaseOf(tx, o)).toEqual(['shipping', 'shipping', true]);
    });
  });

  it('warehouse delivered and print submitted', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await f.seedOrder(tx);
      const fo = await f.seedFo(tx, w, o, { status: 'processing' });
      const box = await f.seedBox(tx, w, [fo.foItemId], { status: 'planned' });
      await dispatch(tx, w, box, fo.foItemId, 1, true);
      await seedPrint(tx, o, 'submitted');
      // 있는 몫이 전부 끝나야 delivered — 인쇄가 안 끝났으면 shipping (P1, 옛 관리자 delivered)
      expect(await phaseOf(tx, o)).toEqual(['shipping', 'shipping', true]);
    });
  });

  it('confirmed order without fo', async () => {
    await inRollbackTx(db, async (tx) => {
      const o = await f.seedOrder(tx);
      expect(await phaseOf(tx, o)).toEqual(['preparing', 'not_created', false]);
    });
  });

  it('partially shipped with a draft box', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const { o, fo, first } = await seedTwoBoxOrder(tx, w, 'draft');
      await dispatch(tx, w, first, fo.foItemId, 1, false);
      expect(await phaseOf(tx, o)).toEqual(['shipping', 'shipping', true]);
    });
  });

  it('delivered parcel and a recovery box', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const { o, fo, first } = await seedTwoBoxOrder(tx, w, 'recovery_required');
      await dispatch(tx, w, first, fo.foItemId, 1, true);
      // 남은 몫이 복구 중이어도 배송완료로 가리지 않는다
      expect(await phaseOf(tx, o)).toEqual(['shipping', 'shipping', true]);
    });
  });

  it('recovery box without dispatch', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await f.seedOrder(tx, { quantity: 2 });
      const fo = await f.seedFo(tx, w, o, { status: 'processing', qty: 2 });
      await f.seedBox(tx, w, [fo.foItemId], {
        status: 'recovery_required',
        qty: [1],
        recoveryCode: 'CONSOLIDATION_PENDING',
      });
      await f.seedBox(tx, w, [fo.foItemId], { status: 'draft', qty: [1] });
      expect(await phaseOf(tx, o)).toEqual(['preparing', 'preparing', false]);
    });
  });

  // ── 새 시나리오 ──

  it('fo canceled on a confirmed order', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await f.seedOrder(tx);
      const fo = await f.seedFo(tx, w, o);
      await tx
        .update(wmsTables.fulfillmentOrders)
        .set({ status: 'canceled' })
        .where(eq(wmsTables.fulfillmentOrders.id, fo.foId));
      // P2 — 옛 관리자 뱃지는 preparing 이었다
      expect(await phaseOf(tx, o)).toEqual(['cancelled', 'canceled', false]);
    });
  });

  it('cancelled order before fo', async () => {
    await inRollbackTx(db, async (tx) => {
      const o = await f.seedOrder(tx, { status: 'cancelled' });
      // P3 — 옛 고객 단계는 FO 로 판정해 not_created 였다
      expect(await phaseOf(tx, o)).toEqual(['cancelled', 'canceled', false]);
    });
  });

  it('recalled parcel is not moved', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await f.seedOrder(tx);
      const fo = await f.seedFo(tx, w, o, { status: 'processing' });
      const box = await f.seedBox(tx, w, [fo.foItemId], { status: 'planned' });
      const { dispatchAttemptId } = await dispatch(tx, w, box, fo.foItemId, 1, true);
      await recallParcel(tx, { dispatchAttemptId, lines: [{ foItemId: fo.foItemId, qty: 1 }] });
      // 회수는 상자 status 를 되돌리지 않고 추적 행도 남긴다 — 사다리는 수량만 본다
      expect(await phaseOf(tx, o)).toEqual(['preparing', 'preparing', false]);
    });
  });

  it('split order with one delivered parcel is shipping', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const { o, fo, first } = await seedTwoBoxOrder(tx, w, 'draft');
      await dispatch(tx, w, first, fo.foItemId, 1, true);
      // 나눠 보낸 주문(#1093) — 소포 A 배송완료, 남은 B 는 draft. delivered 가 아니다
      expect(await phaseOf(tx, o)).toEqual(['shipping', 'shipping', true]);
    });
  });

  it('cellmate shipped order without FO is shipped', async () => {
    await inRollbackTx(db, async (tx) => {
      const o = await f.seedOrder(tx, { status: 'pending' });
      await markCellmateShipped(tx, o);
      // P4 — 출고 수량은 없지만 SO 상태가 출고 사실이다(missingFO). 셀프취소가 막혀야 한다
      expect(await phaseOf(tx, o)).toEqual(['external_shipped', 'shipping', true]);
    });
  });

  it('cancelled order with a dispatched parcel', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await f.seedOrder(tx, { status: 'cancelled' });
      const fo = await f.seedFo(tx, w, o, { status: 'processing' });
      const box = await f.seedBox(tx, w, [fo.foItemId], { status: 'planned' });
      await dispatch(tx, w, box, fo.foItemId, 1, false);
      // 단계는 SO 취소가 이기지만 나간 것은 나간 것이다 — any_shipped 는 SO 상태로 덮지 않는다
      expect(await phaseOf(tx, o)).toEqual(['cancelled', 'canceled', true]);
    });
  });

  it('pending order with a dispatched parcel', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await f.seedOrder(tx, { status: 'pending' });
      const fo = await f.seedFo(tx, w, o, { status: 'processing' });
      const box = await f.seedBox(tx, w, [fo.foItemId], { status: 'planned' });
      await dispatch(tx, w, box, fo.foItemId, 1, false);
      // 관리자도 고객도 SO pending 을 보지 않는다 — 사실 단계 그대로 «배송 중»
      expect(await phaseOf(tx, o)).toEqual(['shipping', 'shipping', true]);
    });
  });

  // ── SO pending 은 단계 칸이 없고, 고객 단계는 SO shipped 칸도 타지 않는다 (R13) ──
  // 진행 중 주문은 `pending` 이다(생성이 pending 으로 넣고 confirm 을 부르는 화면이 없다).

  it('pending 주문의 공급처 상자도 발송만으로 배송 완료가 되지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await f.seedOrder(tx, { status: 'pending' });
      await seedShippedSupplierBox(tx, w, o);
      expect(await phaseOf(tx, o)).toEqual(['shipping', 'shipping', true]);
    });
  });

  it('pending order with all print delivered shows delivered to the customer', async () => {
    await inRollbackTx(db, async (tx) => {
      const o = await f.seedOrder(tx, { status: 'pending' });
      await seedPrint(tx, o, 'delivered');
      await seedPrint(tx, o, 'delivered');
      expect(await phaseOf(tx, o)).toEqual(['delivered', 'delivered', true]);
    });
  });

  it('pending order with fo canceled shows canceled to the customer', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await f.seedOrder(tx, { status: 'pending' });
      const fo = await f.seedFo(tx, w, o);
      await tx
        .update(wmsTables.fulfillmentOrders)
        .set({ status: 'canceled' })
        .where(eq(wmsTables.fulfillmentOrders.id, fo.foId));
      expect(await phaseOf(tx, o)).toEqual(['cancelled', 'canceled', false]);
    });
  });

  it('외부 출고 주문도 공급처 상자 발송만으로 고객에게 배송 완료로 보이지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const o = await f.seedOrder(tx, { status: 'pending' });
      await seedShippedSupplierBox(tx, w, o);
      await markCellmateShipped(tx, o);
      expect(await phaseOf(tx, o)).toEqual(['external_shipped', 'shipping', true]);
    });
  });

  it('cellmate order without FO cannot self-cancel', async () => {
    await inRollbackTx(db, async (tx) => {
      const customerId = randomUUID();
      const o = await f.seedOrder(tx, { status: 'pending' });
      await tx.update(wmsTables.salesOrders).set({ customerId }).where(eq(wmsTables.salesOrders.id, o.salesOrderId));
      // 와우프레스가 인쇄 취소를 거절한 인쇄 줄 + 일반 줄 — 인쇄 제외 취소가 라인 범위 부분취소로 새던 모양(P4)
      await seedPrint(tx, o, 'cancel_refused');
      await markCellmateShipped(tx, o);

      // 셀프취소 판정은 DB 만 읽는다 — 정산 사실·인쇄 행 읽기만 잇고 나머지 협력자는 닿지 않는다
      const service = storeServiceFor(tx);

      const actions = await service.getActions(o.salesOrderId, customerId);
      // 송장이 아직 없어 화면은 «상품 준비 중» 사유로 말한다. 취소는 버튼도 서버도 막는다
      expect(actions.cancelUnavailableReason).toBe('already_processing');
      expect(actions.availableActions).not.toContain('cancel');

      const refusal = await service
        .cancelRequest(o.salesOrderId, customerId, { excludePrint: true })
        .catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(BadRequestException);
      expect((refusal as Error).message).toBe('이미 출고된 주문은 취소할 수 없습니다. 고객센터로 문의해 주세요.');
    });
  });
  it('customer progress counts supplier boxes once by their stage (K3 PR4)', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await f.seedWorld(tx);
      const customerId = randomUUID();
      const o = await f.seedOrder(tx);
      await tx.update(wmsTables.salesOrders).set({ customerId }).where(eq(wmsTables.salesOrders.id, o.salesOrderId));
      // 창고 상자는 배송완료 — FO 가 나간 상태라 고객 화면이 창고 상자 status 를 읽어 온다
      const fo = await f.seedFo(tx, w, o, { status: 'processing' });
      const box = await f.seedBox(tx, w, [fo.foItemId], { status: 'planned' });
      await dispatch(tx, w, box, fo.foItemId, 1, true);
      await tx
        .update(wmsTables.fulfillmentOrders)
        .set({ status: 'partially_shipped' })
        .where(eq(wmsTables.fulfillmentOrders.id, fo.foId));
      for (const stage of ['pending', 'forwarded', 'shipped'] as const) {
        const [line] = await tx
          .insert(wmsTables.salesOrderLines)
          .values({
            salesOrderId: o.salesOrderId,
            variantId: randomUUID(),
            productName: stage,
            quantity: 1,
            unitPrice: 1000,
          })
          .returning();
        await seedSupplierShare(tx, w, { salesOrderId: o.salesOrderId, lineId: line.id }, { stage, foId: fo.foId });
      }

      // 입점사 상자는 창고 상자 목록에 끼지 않는다 — 끼면 7개, 그것도 넘김 전 상자가 «준비 중»·발송이 «배송 중»으로 두 번 센다
      const actions = await storeServiceFor(tx).getActions(o.salesOrderId, customerId);
      expect(actions.shipmentProgress).toEqual({ total: 4, shipped: 2, delivered: 1 });
    });
  });

  describe('디지털 줄 다운로드 단계', () => {
    type Grant = 'none' | 'ready' | 'downloaded' | 'revoked';

    async function makeDigital(tx: DbTx, o: Order, lineId: string, grant: Grant): Promise<void> {
      const [line] = await tx
        .update(wmsTables.salesOrderLines)
        .set({ fulfillmentKind: 'digital' })
        .where(eq(wmsTables.salesOrderLines.id, lineId))
        .returning();
      const [asset] = await tx.insert(digitalAssets).values({ name: 'CANVA' }).returning();
      await tx.insert(productVariantDigitalAssetLinks).values({ variantId: line.variantId!, assetId: asset.id });
      if (grant === 'none') return;
      await tx.insert(digitalAssetOwnerships).values({
        customerId: randomUUID(),
        assetId: asset.id,
        salesOrderId: o.salesOrderId,
        exercisedAt: grant === 'downloaded' ? new Date() : null,
        revokedAt: grant === 'revoked' ? new Date() : null,
      });
    }

    async function addLine(tx: DbTx, o: Order): Promise<string> {
      const [line] = await tx
        .insert(wmsTables.salesOrderLines)
        .values({
          salesOrderId: o.salesOrderId,
          variantId: randomUUID(),
          productName: 'OP',
          quantity: 1,
          unitPrice: 1000,
        })
        .returning();
      return line.id;
    }

    async function lineAndOrderPhase(tx: DbTx, o: Order) {
      const lines = (await tx.execute(digitalLinePhasesSql(sql`select ${o.salesOrderId}::uuid`))) as unknown as Array<{
        sales_order_line_id: string;
        digital_phase: DigitalLinePhase;
      }>;
      return {
        lines: Object.fromEntries(lines.map((r) => [r.sales_order_line_id, r.digital_phase])),
        order: await phaseOf(tx, o),
      };
    }

    it.each<[Grant, OrderShipmentPhase]>([
      ['none', 'download_waiting'],
      ['ready', 'download_ready'],
      ['downloaded', 'downloaded'],
      ['revoked', 'cancelled'],
    ])('digital only order with grant %s is %s, customer sees not_created', async (grant, admin) => {
      await inRollbackTx(db, async (tx) => {
        const o = await f.seedOrder(tx, { status: 'pending' });
        await makeDigital(tx, o, o.lineId, grant);
        expect(await lineAndOrderPhase(tx, o)).toEqual({
          lines: { [o.lineId]: admin },
          order: [admin, 'not_created', false],
        });
      });
    });

    it('digital only order takes the least advanced line', async () => {
      await inRollbackTx(db, async (tx) => {
        const o = await f.seedOrder(tx, { status: 'pending' });
        const second = await addLine(tx, o);
        await makeDigital(tx, o, o.lineId, 'downloaded');
        await makeDigital(tx, o, second, 'ready');
        expect(await lineAndOrderPhase(tx, o)).toEqual({
          lines: { [o.lineId]: 'downloaded', [second]: 'download_ready' },
          order: ['download_ready', 'not_created', false],
        });
      });
    });

    it('mixed order without fo stays preparing', async () => {
      await inRollbackTx(db, async (tx) => {
        const o = await f.seedOrder(tx, { status: 'pending' });
        const digital = await addLine(tx, o);
        await makeDigital(tx, o, digital, 'downloaded');
        expect(await lineAndOrderPhase(tx, o)).toEqual({
          lines: { [digital]: 'downloaded' },
          order: ['preparing', 'not_created', false],
        });
      });
    });

    it('cancelled digital only order is cancelled', async () => {
      await inRollbackTx(db, async (tx) => {
        const o = await f.seedOrder(tx, { status: 'cancelled' });
        await makeDigital(tx, o, o.lineId, 'ready');
        expect((await lineAndOrderPhase(tx, o)).order[0]).toBe('cancelled');
      });
    });
  });

  describe('고객 actions 의 반품·교환 버튼 (K6 PR3a, C8 · K8 PR11b N4 — 교환은 인쇄 줄이 아닌 소포만)', () => {
    function storeService(tx: DbTx): StoreSalesOrdersService {
      return storeServiceFor(tx);
    }

    it('delivered parcel opens return and exchange', async () => {
      await inRollbackTx(db, async (tx) => {
        const w = await f.seedWorld(tx);
        const customerId = randomUUID();
        const sku = await seedComponentSku(tx, w);
        const line = await seedDeliveredLine(tx, w, {
          quantity: 1,
          composition: [{ skuId: sku, qtyPerUnit: 1 }],
          parcels: [{ qtyBySku: { [sku]: 1 } }],
          customerId,
        });
        const actions = await storeService(tx).getActions(line.salesOrderId, customerId);
        expect(actions.availableActions).toContain('return');
        expect(actions.availableActions).toContain('exchange');
      });
    });

    it('delivered parcel on a print line opens return only', async () => {
      await inRollbackTx(db, async (tx) => {
        const w = await f.seedWorld(tx);
        const customerId = randomUUID();
        const sku = await seedComponentSku(tx, w);
        const line = await seedDeliveredLine(tx, w, {
          quantity: 1,
          composition: [{ skuId: sku, qtyPerUnit: 1 }],
          parcels: [{ qtyBySku: { [sku]: 1 } }],
          customerId,
        });
        await tx
          .update(wmsTables.salesOrderLines)
          .set({ almondDesignId: randomUUID() })
          .where(eq(wmsTables.salesOrderLines.id, line.lineId));
        const actions = await storeService(tx).getActions(line.salesOrderId, customerId);
        expect(actions.availableActions).toContain('return');
        expect(actions.availableActions).not.toContain('exchange');
      });
    });

    it('completed drop-ship does not open claims', async () => {
      await inRollbackTx(db, async (tx) => {
        const w = await f.seedWorld(tx);
        const customerId = randomUUID();
        const o = await f.seedOrder(tx, { status: 'pending' });
        await tx.update(wmsTables.salesOrders).set({ customerId }).where(eq(wmsTables.salesOrders.id, o.salesOrderId));
        await seedShippedSupplierBox(tx, w, o);
        await markCellmateShipped(tx, o);
        const actions = await storeService(tx).getActions(o.salesOrderId, customerId);
        expect(actions.availableActions).not.toContain('return');
        expect(actions.availableActions).not.toContain('exchange');
      });
    });

    it('fully claimed parcel does not open claims', async () => {
      await inRollbackTx(db, async (tx) => {
        const w = await f.seedWorld(tx);
        const customerId = randomUUID();
        const sku = await seedComponentSku(tx, w);
        const line = await seedDeliveredLine(tx, w, {
          quantity: 1,
          composition: [{ skuId: sku, qtyPerUnit: 1 }],
          parcels: [{ qtyBySku: { [sku]: 1 } }],
          customerId,
        });
        await insertCustomerReturn(tx, {
          salesOrderId: line.salesOrderId,
          status: 'settled',
          lines: [{ salesOrderLineId: line.lineId, quantity: 1 }],
        });
        const actions = await storeService(tx).getActions(line.salesOrderId, customerId);
        expect(actions.availableActions).not.toContain('return');
        expect(actions.availableActions).not.toContain('exchange');
      });
    });

    it('delivered parcel with an active return shows return_requested', async () => {
      await inRollbackTx(db, async (tx) => {
        const w = await f.seedWorld(tx);
        const customerId = randomUUID();
        const sku = await seedComponentSku(tx, w);
        const line = await seedDeliveredLine(tx, w, {
          quantity: 1,
          composition: [{ skuId: sku, qtyPerUnit: 1 }],
          parcels: [{ qtyBySku: { [sku]: 1 } }],
          customerId,
        });
        await insertCustomerReturn(tx, {
          salesOrderId: line.salesOrderId,
          status: 'expected',
          lines: [{ salesOrderLineId: line.lineId, quantity: 1 }],
        });
        const actions = await storeService(tx).getActions(line.salesOrderId, customerId);
        expect(actions.claimStatus).toBe('return_requested');
        expect(actions.availableActions).not.toContain('return');
        expect(actions.availableActions).not.toContain('exchange');
      });
    });

    it('delivered parcel with print still preparing opens claims', async () => {
      await inRollbackTx(db, async (tx) => {
        const w = await f.seedWorld(tx);
        const customerId = randomUUID();
        const sku = await seedComponentSku(tx, w);
        const line = await seedDeliveredLine(tx, w, {
          quantity: 1,
          composition: [{ skuId: sku, qtyPerUnit: 1 }],
          parcels: [{ qtyBySku: { [sku]: 1 } }],
          customerId,
        });
        await seedPrint(tx, { salesOrderId: line.salesOrderId, lineId: line.lineId }, 'submitted');
        const actions = await storeService(tx).getActions(line.salesOrderId, customerId);
        expect(actions.availableActions).toContain('return');
      });
    });
  });
});
