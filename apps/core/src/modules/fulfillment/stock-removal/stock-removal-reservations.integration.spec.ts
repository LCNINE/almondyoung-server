import { randomUUID } from 'crypto';
import { and, eq } from 'drizzle-orm';
import * as postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { InboundService } from '../../inventory/inbound/services/inbound.service';
import {
  buildWiring,
  Database,
  dbServiceFor,
  inRollbackTx,
  makeInboundReceiptKernel,
  makeInboundReceiptStateReader,
  makeInboundService,
} from '../../inventory/inbound/services/__fixtures__/inbound-harness';
import { InboundReceiptStateReader } from '../../inventory/inbound/services/inbound-receipt-state.reader';
import { InboundReservationRelease } from '../../inventory/inbound/kernel/inbound-reservation-release.port';
import { readWarehouseAvailability } from '../../inventory/shared/availability/warehouse-availability';
import {
  seedHolder,
  seedMatching,
  seedSalesOrder,
  seedSku,
  receiveStock,
  seedWarehouseWithZone,
  wireLogistics,
  Wired,
} from '../services/__support__';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('재고가 줄 때 — 고정분만 지키고 draft 줄은 맞추기가 뒤에서부터 놓는다 (DB integration)', () => {
  jest.setTimeout(120_000);
  let client: postgres.Sql;
  let db: Database;
  let wired: Wired;
  let inbound: InboundService;
  let states: InboundReceiptStateReader;
  let reservations: InboundReservationRelease;

  beforeAll(() => {
    client = postgres(DATABASE_URL as string, { max: 1 });
    db = drizzle(client, { schema: wmsSchema });
    wired = wireLogistics(dbServiceFor(db), 'v2');
    inbound = makeInboundService(db);
    states = makeInboundReceiptStateReader(db);
    reservations = buildWiring(db).reservations;
  });

  afterAll(async () => {
    await client.end();
  });

  interface World {
    warehouseId: string;
    skuId: string;
    /** 입고 대기가 아닌 평소 선반 — 일반 차감(adjustDown)이 고를 수 있는 재고를 둔다 */
    locationId: string;
  }
  interface Box {
    lineId: string;
    shipmentId: string;
    fulfillmentOrderId: string;
    orderNo: string;
  }

  async function seedWorld(tx: DbTx): Promise<World> {
    const { warehouseId, locationId } = await seedWarehouseWithZone(tx);
    const { holderId } = await seedHolder(tx);
    const { skuId } = await seedSku(tx, holderId);
    return { warehouseId, skuId, locationId };
  }

  /** 주문 하나를 상자로 만들고 재고 대기 순번을 `at` 으로 맞춘다. */
  async function addOrder(tx: DbTx, world: World, qty: number, at: string): Promise<Box> {
    const variantId = randomUUID();
    const orderNo = `it-${randomUUID().slice(0, 8)}`;
    const { salesOrderId } = await seedSalesOrder(tx, { lines: [{ variantId, quantity: qty }] });
    // 재고 배정은 core 가 주문을 발견한 시각(`sales_orders.created_at`) 순이다 — 한 트랜잭션 안에서는 모두 같으므로 `at` 으로 맞춘다
    await tx
      .update(wmsTables.salesOrders)
      .set({ displayOrderNo: orderNo, createdAt: new Date(at) })
      .where(eq(wmsTables.salesOrders.id, salesOrderId));
    await seedMatching(tx, { variantId, skuId: world.skuId });
    await wired.fulfillments.create({ salesOrderId, warehouseId: world.warehouseId }, tx);
    const [row] = await tx
      .select({
        lineId: wmsTables.shipmentLines.id,
        shipmentId: wmsTables.shipmentLines.shipmentId,
        fulfillmentOrderId: wmsTables.fulfillmentOrders.id,
      })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .innerJoin(
        wmsTables.fulfillmentOrders,
        eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
      )
      .where(eq(wmsTables.fulfillmentOrders.salesOrderId, salesOrderId));
    await tx
      .update(wmsTables.shipmentLines)
      .set({ createdAt: new Date(at) })
      .where(eq(wmsTables.shipmentLines.id, row.lineId));
    return { ...row, orderNo };
  }

  async function receive(tx: DbTx, world: World, quantity: number) {
    const receipt = await inbound.simpleInbound(
      {
        warehouseId: world.warehouseId,
        items: [{ skuId: world.skuId, quantity }],
        idempotencyKey: randomUUID(),
      },
      tx,
    );
    return { lineId: receipt.lines[0].id };
  }

  const reserve = (tx: DbTx, box: Box) => wired.retryWorker.retryOne(box.lineId, tx);

  const cancel = (tx: DbTx, lineId: string, quantity: number) =>
    inbound.cancelInbound({ lineId, quantity, idempotencyKey: randomUUID() }, tx);

  async function boxOf(tx: DbTx, box: Box) {
    const [line] = await tx
      .select({ reservedQty: wmsTables.shipmentLines.reservedQty })
      .from(wmsTables.shipmentLines)
      .where(eq(wmsTables.shipmentLines.id, box.lineId));
    const rows = await tx
      .select({ quantity: wmsTables.stockReservations.quantity })
      .from(wmsTables.stockReservations)
      .where(
        and(
          eq(wmsTables.stockReservations.shipmentLineId, box.lineId),
          eq(wmsTables.stockReservations.status, 'confirmed'),
        ),
      );
    return { box: line.reservedQty, confirmed: rows.reduce((total, row) => total + row.quantity, 0) };
  }

  const availability = (tx: DbTx, world: World) => readWarehouseAvailability(tx, world.skuId, world.warehouseId);

  /** 선반에 재고를 둔다(입고 회차 없이 원장만) — 입고 대기 보호를 받지 않아 일반 차감이 줄일 수 있다 */
  const stockOnShelf = (tx: DbTx, world: World, quantity: number) =>
    receiveStock(wired.command, tx, {
      skuId: world.skuId,
      warehouseId: world.warehouseId,
      locationId: world.locationId,
      quantity,
    });

  const adjustDown = (tx: DbTx, world: World, quantity: number) =>
    wired.command.adjustDown(
      {
        skuId: world.skuId,
        warehouseId: world.warehouseId,
        quantity,
        reason: 'it-deduct',
        idempotencyKey: randomUUID(),
      },
      tx,
    );

  /** 상자가 작업에 들어갔다 — 그 줄의 예약이 고정분이 된다 */
  const markPlanned = (tx: DbTx, box: Box) =>
    tx.update(wmsTables.shipments).set({ status: 'planned' }).where(eq(wmsTables.shipments.id, box.shipmentId));

  const PINNED_REFUSAL = '작업 중인 주문이 잡아 둔 재고라 줄일 수 없습니다';

  it('예약된 입고도 취소되고, 예약·상자·원장이 입고 전으로 돌아간다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx);
      const box = await addOrder(tx, world, 3, '2026-01-01T00:00:00Z');
      const { lineId } = await receive(tx, world, 5);
      await reserve(tx, box);
      expect(await boxOf(tx, box)).toEqual({ box: 3, confirmed: 3 });
      const state = await states.getLineState({ lineId, warehouseId: world.warehouseId }, tx);
      expect(state).toMatchObject({
        canCancel: true,
        cancelReservations: { orderCount: 1, quantity: 3, missingQty: 0, heldBy: [] },
      });

      await cancel(tx, lineId, 5);

      expect(await boxOf(tx, box)).toEqual({ box: 0, confirmed: 0 });
      expect(await availability(tx, world)).toEqual({ onHand: 0, reserved: 0, available: 0 });
      // 재시도 워커가 다시 돌아도 없는 재고를 잡지 않는다
      await reserve(tx, box);
      expect(await boxOf(tx, box)).toEqual({ box: 0, confirmed: 0 });
    });
  });

  it('남는 재고로 감당되는 예약은 건드리지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx);
      const box = await addOrder(tx, world, 3, '2026-01-01T00:00:00Z');
      await receive(tx, world, 3);
      await reserve(tx, box);
      const { lineId } = await receive(tx, world, 5);
      const state = await states.getLineState({ lineId, warehouseId: world.warehouseId }, tx);
      expect(state.cancelReservations).toEqual({ orderCount: 0, quantity: 0, missingQty: 0, heldBy: [] });

      await cancel(tx, lineId, 5);

      expect(await boxOf(tx, box)).toEqual({ box: 3, confirmed: 3 });
      expect(await availability(tx, world)).toEqual({ onHand: 3, reserved: 3, available: 0 });
    });
  });

  it('입고 취소로 줄어든 만큼 순서가 가장 뒤인 draft 줄부터 잃는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx);
      const early = await addOrder(tx, world, 2, '2026-01-01T00:00:00Z');
      const late = await addOrder(tx, world, 2, '2026-01-02T00:00:00Z');
      // 가장 늦게 발견한 주문 — 순서가 맨 뒤라 덜 받는다(못 나가는 상자)
      const short = await addOrder(tx, world, 5, '2026-01-03T00:00:00Z');
      await receive(tx, world, 2);
      const { lineId } = await receive(tx, world, 3);
      expect(await boxOf(tx, early)).toEqual({ box: 2, confirmed: 2 });
      expect(await boxOf(tx, late)).toEqual({ box: 2, confirmed: 2 });
      expect(await boxOf(tx, short)).toEqual({ box: 1, confirmed: 1 });
      const state = await states.getLineState({ lineId, warehouseId: world.warehouseId }, tx);
      expect(state.cancelReservations).toEqual({ orderCount: 2, quantity: 3, missingQty: 0, heldBy: [] });

      await cancel(tx, lineId, 3);

      // 맨 뒤(short) 1개 → 그 앞(late) 2개 순으로 잃는다
      expect(await boxOf(tx, short)).toEqual({ box: 0, confirmed: 0 });
      expect(await boxOf(tx, late)).toEqual({ box: 0, confirmed: 0 });
      expect(await boxOf(tx, early)).toEqual({ box: 2, confirmed: 2 });
      expect(await availability(tx, world)).toEqual({ onHand: 2, reserved: 2, available: 0 });
    });
  });

  it('우선 순위 주문의 줄은 순서가 앞이라 뒤에 발견한 보통 주문보다 나중에 잃는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx);
      const priority = await addOrder(tx, world, 2, '2026-01-02T00:00:00Z');
      const normal = await addOrder(tx, world, 2, '2026-01-01T00:00:00Z');
      await tx
        .update(wmsTables.fulfillmentOrderItems)
        .set({ allocationTier: 'priority' })
        .where(eq(wmsTables.fulfillmentOrderItems.fulfillmentOrderId, priority.fulfillmentOrderId));
      await receive(tx, world, 2);
      const { lineId } = await receive(tx, world, 2);

      await cancel(tx, lineId, 2);

      expect(await boxOf(tx, priority)).toEqual({ box: 2, confirmed: 2 });
      expect(await boxOf(tx, normal)).toEqual({ box: 0, confirmed: 0 });
    });
  });

  it('작업 중인 주문이 잡은 재고까지 파고드는 취소는 409 이고 아무것도 바꾸지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx);
      const planned = await addOrder(tx, world, 3, '2026-01-01T00:00:00Z');
      const draft = await addOrder(tx, world, 1, '2026-01-02T00:00:00Z');
      const { lineId } = await receive(tx, world, 4);
      await markPlanned(tx, planned);
      const state = await states.getLineState({ lineId, warehouseId: world.warehouseId }, tx);
      expect(state.cancelReservations).toEqual({
        orderCount: 1,
        quantity: 1,
        missingQty: 3,
        heldBy: [{ orderNo: planned.orderNo, quantity: 3 }],
      });

      await expect(tx.transaction((sp) => cancel(sp as unknown as DbTx, lineId, 4))).rejects.toThrow(PINNED_REFUSAL);

      expect(await boxOf(tx, draft)).toEqual({ box: 1, confirmed: 1 });
      expect(await availability(tx, world)).toEqual({ onHand: 4, reserved: 4, available: 0 });

      // 배치에서 빠져 다시 준비 전이 되면 같은 입고를 취소할 수 있다
      await tx
        .update(wmsTables.shipments)
        .set({ status: 'draft' })
        .where(eq(wmsTables.shipments.id, planned.shipmentId));
      await cancel(tx, lineId, 4);
      expect(await availability(tx, world)).toEqual({ onHand: 0, reserved: 0, available: 0 });
    });
  });

  it('하루 지난 입고도 물건이 원위치에 그대로 있으면 취소된다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx);
      const { lineId } = await receive(tx, world, 5);
      const [line] = await tx
        .select({ receiptId: wmsTables.inboundReceiptLines.receiptId })
        .from(wmsTables.inboundReceiptLines)
        .where(eq(wmsTables.inboundReceiptLines.id, lineId));
      await tx
        .update(wmsTables.inboundReceipts)
        .set({ occurredAt: new Date(Date.now() - 2 * 86_400_000) })
        .where(eq(wmsTables.inboundReceipts.id, line.receiptId));
      expect(await states.getLineState({ lineId, warehouseId: world.warehouseId }, tx)).toMatchObject({
        canCancel: true,
        cancelBlockReason: null,
      });

      await cancel(tx, lineId, 5);

      expect(await availability(tx, world)).toEqual({ onHand: 0, reserved: 0, available: 0 });
      await expect(tx.transaction((sp) => cancel(sp as unknown as DbTx, lineId, 5))).rejects.toThrow(
        'already canceled',
      );
    });
  });

  it('회송도 재고보다 많은 예약을 남기지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx);
      const box = await addOrder(tx, world, 3, '2026-01-01T00:00:00Z');
      const { lineId } = await receive(tx, world, 5);
      await reserve(tx, box);

      await inbound.returnInbound({ lineId, quantity: 4, idempotencyKey: randomUUID() }, tx);

      expect(await boxOf(tx, box)).toEqual({ box: 1, confirmed: 1 });
      expect(await availability(tx, world)).toEqual({ onHand: 1, reserved: 1, available: 0 });
    });
  });

  it('여러 줄을 한꺼번에 취소하면 상자를 먼저 한 번에 잠그고(예약은 놓지 않는다), 줄마다 원장을 되돌린 뒤 맞춘다', async () => {
    await inRollbackTx(db, async (tx) => {
      const first = await seedWorld(tx);
      const { holderId } = await seedHolder(tx);
      const second: World = { ...first, skuId: (await seedSku(tx, holderId)).skuId };
      const boxes = [
        await addOrder(tx, first, 2, '2026-01-01T00:00:00Z'),
        await addOrder(tx, second, 3, '2026-01-02T00:00:00Z'),
      ];
      const kernel = makeInboundReceiptKernel(db);
      const arrival = await kernel.recordArrival(
        {
          source: 'inbound_shipment',
          warehouseId: first.warehouseId,
          reason: 'it-box',
          lines: [first, second].map(({ skuId }) => ({ skuId, quantity: 4, eventKey: randomUUID() })),
        },
        tx,
      );
      const ids = arrival.lines.map((line) => line.id);

      await kernel.lockBoxesForCancel(ids, tx);
      expect((await boxOf(tx, boxes[0])).confirmed).toBe(2);
      expect((await boxOf(tx, boxes[1])).confirmed).toBe(3);
      for (const receiptLineId of ids) {
        await kernel.cancelLine({ receiptLineId, expected: { source: 'inbound_shipment' } }, tx);
      }

      for (const box of boxes) expect(await boxOf(tx, box)).toEqual({ box: 0, confirmed: 0 });
      for (const world of [first, second]) {
        expect(await availability(tx, world)).toEqual({ onHand: 0, reserved: 0, available: 0 });
      }
    });
  });

  it('같은 키로 다시 보낸 취소는 한 번만 반영된다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx);
      const box = await addOrder(tx, world, 3, '2026-01-01T00:00:00Z');
      await receive(tx, world, 5);
      const { lineId } = await receive(tx, world, 5);
      await reserve(tx, box);
      const dto = { lineId, quantity: 5, idempotencyKey: randomUUID() };
      await inbound.cancelInbound(dto, tx);
      await inbound.cancelInbound(dto, tx);
      expect(await availability(tx, world)).toEqual({ onHand: 5, reserved: 3, available: 2 });
    });
  });

  it('draft 주문이 쥔 재고는 줄일 수 있고, 순서가 가장 뒤인 줄이 잃는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx);
      const a = await addOrder(tx, world, 3, '2026-01-01T00:00:00Z');
      const b = await addOrder(tx, world, 2, '2026-01-02T00:00:00Z');
      await stockOnShelf(tx, world, 5);
      expect(await boxOf(tx, a)).toEqual({ box: 3, confirmed: 3 });
      expect(await boxOf(tx, b)).toEqual({ box: 2, confirmed: 2 });

      await adjustDown(tx, world, 2);

      expect(await boxOf(tx, a)).toEqual({ box: 3, confirmed: 3 });
      expect(await boxOf(tx, b)).toEqual({ box: 0, confirmed: 0 });
      expect(await availability(tx, world)).toEqual({ onHand: 3, reserved: 3, available: 0 });
    });
  });

  it('고정분 아래로 내려가는 차감은 409 다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx);
      const planned = await addOrder(tx, world, 4, '2026-01-01T00:00:00Z');
      await stockOnShelf(tx, world, 5);
      await markPlanned(tx, planned);

      await expect(tx.transaction((sp) => adjustDown(sp as unknown as DbTx, world, 2))).rejects.toThrow(PINNED_REFUSAL);

      expect(await boxOf(tx, planned)).toEqual({ box: 4, confirmed: 4 });
      expect(await availability(tx, world)).toEqual({ onHand: 5, reserved: 4, available: 1 });
      // 고정분까지만은 줄일 수 있다
      await adjustDown(tx, world, 1);
      expect(await availability(tx, world)).toEqual({ onHand: 4, reserved: 4, available: 0 });
    });
  });

  it('입고 취소는 예약을 따로 풀지 않고 원장을 되돌린 뒤 맞춰진다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx);
      const box = await addOrder(tx, world, 3, '2026-01-01T00:00:00Z');
      const { lineId } = await receive(tx, world, 3);
      expect(await boxOf(tx, box)).toEqual({ box: 3, confirmed: 3 });

      await cancel(tx, lineId, 3);

      const [reversal] = await tx
        .select({ id: wmsTables.stockEvents.id })
        .from(wmsTables.stockEvents)
        .innerJoin(
          wmsTables.inboundReceiptLines,
          eq(wmsTables.inboundReceiptLines.eventId, wmsTables.stockEvents.reversalOfEventId),
        )
        .where(eq(wmsTables.inboundReceiptLines.id, lineId));
      const released = await tx
        .select({ stateReason: wmsTables.stockReservations.stateReason })
        .from(wmsTables.stockReservations)
        .where(
          and(
            eq(wmsTables.stockReservations.shipmentLineId, box.lineId),
            eq(wmsTables.stockReservations.status, 'released'),
          ),
        );
      // 놓은 것은 맞추기다 — 사유가 입고 취소 명령이 아니라 그 역분개 이벤트를 가리킨다
      expect(released.map((row) => row.stateReason)).toEqual([`alloc:ledger:${reversal.id}`]);
      expect(await boxOf(tx, box)).toEqual({ box: 0, confirmed: 0 });
    });
  });

  it('preview 는 실제 차감 뒤 잃는 주문과 같은 답을 낸다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx);
      const boxes = [
        await addOrder(tx, world, 2, '2026-01-01T00:00:00Z'),
        await addOrder(tx, world, 2, '2026-01-02T00:00:00Z'),
        await addOrder(tx, world, 3, '2026-01-03T00:00:00Z'),
        await addOrder(tx, world, 1, '2026-01-04T00:00:00Z'),
      ];
      await stockOnShelf(tx, world, 8);
      const removal = { skuId: world.skuId, warehouseId: world.warehouseId, quantity: 5 };
      const before = new Map<string, number>();
      for (const box of boxes) before.set(box.lineId, (await boxOf(tx, box)).confirmed);

      const preview = await reservations.preview(removal, tx);
      await adjustDown(tx, world, removal.quantity);

      const losing: Box[] = [];
      let lost = 0;
      for (const box of boxes) {
        const loss = (before.get(box.lineId) ?? 0) - (await boxOf(tx, box)).confirmed;
        if (loss > 0) losing.push(box);
        lost += Math.max(0, loss);
      }
      // 8 → 3: 맨 앞 줄 2·둘째 줄 1 만 남는다 — 둘째(일부)·셋째·넷째 주문이 잃는다
      expect(losing.map((box) => box.orderNo)).toEqual(boxes.slice(1).map((box) => box.orderNo));
      expect(preview).toEqual({ orderCount: losing.length, quantity: lost, missingQty: 0, heldBy: [] });
    });
  });
});
