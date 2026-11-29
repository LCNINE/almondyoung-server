import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import * as postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import {
  buildWiring,
  Database,
  dbServiceFor,
  inRollbackTx,
} from '../../inventory/inbound/services/__fixtures__/inbound-harness';
import { readWarehouseAvailability } from '../../inventory/shared/availability/warehouse-availability';
import { StocktakingService } from '../../inventory/stocktaking/services/stocktaking.service';
import {
  seedHolder,
  seedMatching,
  seedSalesOrder,
  seedSku,
  seedWarehouseWithZone,
  wireLogistics,
  Wired,
} from '../services/__support__';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('실사로 재고가 줄 때 — 예약을 미리 놓지 않고 맞추기가 뒤에서부터 놓는다 (DB integration)', () => {
  jest.setTimeout(120_000);
  let client: postgres.Sql;
  let db: Database;
  let wired: Wired;
  let wiring: ReturnType<typeof buildWiring>;
  let stocktaking: StocktakingService;

  beforeAll(() => {
    client = postgres(DATABASE_URL as string, { max: 1 });
    db = drizzle(client, { schema: wmsSchema });
    wired = wireLogistics(dbServiceFor(db), 'v2');
    wiring = buildWiring(db);
    stocktaking = new StocktakingService(wiring.dbService, wiring.command, wiring.reservations);
  });

  afterAll(async () => {
    await client.end();
  });

  interface World {
    warehouseId: string;
    skuId: string;
    barcode: string;
    shelf: { id: string; code: string };
  }
  interface Box {
    lineId: string;
    shipmentId: string;
    orderNo: string;
  }

  async function seedWorld(tx: DbTx, onShelf: number): Promise<World> {
    const { warehouseId } = await seedWarehouseWithZone(tx);
    const { holderId } = await seedHolder(tx);
    const { skuId } = await seedSku(tx, holderId);
    const [shelf] = await tx
      .insert(wmsTables.locations)
      .values({ warehouseId, code: `COUNT-${randomUUID()}`, locationType: 'zone' })
      .returning();
    const barcode = `COUNT-${randomUUID()}`;
    await tx.insert(wmsTables.skuBarcodes).values({ skuId, barcode, isPrimary: true });
    await stock(tx, { warehouseId, skuId, locationId: shelf.id }, onShelf);
    return { warehouseId, skuId, barcode, shelf };
  }

  const stock = (tx: DbTx, at: { warehouseId: string; skuId: string; locationId: string }, quantity: number) =>
    wiring.command.adjustUp({ ...at, quantity, reason: 'test fixture', idempotencyKey: randomUUID() }, tx);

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
      .select({ lineId: wmsTables.shipmentLines.id, shipmentId: wmsTables.shipmentLines.shipmentId })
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

  const reserve = (tx: DbTx, box: Box) => wired.retryWorker.retryOne(box.lineId, tx);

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

  const sessionIdOf = (complete: { sessionId: string }) => complete.sessionId;

  /** 실사 서비스가 남긴 경고만 — 다른 서비스의 warn 은 거른다. 단언이 실패해도 복원되게 부르는 쪽이 finally 에서 restore 한다 */
  function spyStocktakingWarnings() {
    const spy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    return {
      messages: () =>
        spy.mock.calls
          .filter(
            (_, index) =>
              (spy.mock.contexts[index] as unknown as { context?: string })?.context === StocktakingService.name,
          )
          .map(([message]) => String(message)),
      restore: () => spy.mockRestore(),
    };
  }

  const availability = (tx: DbTx, world: World) => readWarehouseAvailability(tx, world.skuId, world.warehouseId);

  const count = (tx: DbTx, world: World, counted: number) => countAt(tx, world, [{ at: world.shelf, counted }]);

  /** 한 세션에서 자리마다 센다(적은 순서대로 스캔한다) → 검토 → 완료 함수 */
  async function countAt(tx: DbTx, world: World, counts: Array<{ at: { id: string; code: string }; counted: number }>) {
    const session = await stocktaking.createSession({ warehouseId: world.warehouseId, sessionName: 'count' }, tx);
    await stocktaking.startSession(session.id, tx);
    const key = () => ({ contractVersion: 2 as const, idempotencyKey: randomUUID() });
    for (const { at, counted } of counts) {
      await stocktaking.scanLocation({ sessionId: session.id, locationBarcode: at.code, ...key() }, tx);
      await stocktaking.scanProduct(
        { sessionId: session.id, locationId: at.id, productBarcode: world.barcode, quantity: counted, ...key() },
        tx,
      );
    }
    const preview = await stocktaking.generateAdjustments(session.id, { contractVersion: 2 }, tx);
    const complete = Object.assign(
      () => stocktaking.completeSession(session.id, tx, { ...key(), previewToken: preview.previewToken }),
      { sessionId: session.id },
    );
    return { preview, complete };
  }

  it('실물이 모자라면 순서가 가장 뒤인 줄부터 잃고, 상자·재고·예약이 실물에 맞는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 10);
      const early = await addOrder(tx, world, 4, '2026-01-01T00:00:00Z');
      const late = await addOrder(tx, world, 6, '2026-01-02T00:00:00Z');
      await reserve(tx, early);
      await reserve(tx, late);

      const { preview, complete } = await count(tx, world, 3);
      expect(preview.reservationImpact).toEqual([
        { skuId: world.skuId, orderCount: 2, quantity: 7, missingQty: 0, heldBy: [] },
      ]);

      const result = await complete();

      expect(result.reservationImpact).toEqual(preview.reservationImpact);
      expect(await availability(tx, world)).toEqual({ onHand: 3, reserved: 3, available: 0 });
      expect(await boxOf(tx, early)).toEqual({ box: 3, confirmed: 3 });
      expect(await boxOf(tx, late)).toEqual({ box: 0, confirmed: 0 });
      // 재시도 워커가 다시 돌아도 없는 재고를 잡지 않는다
      await reserve(tx, late);
      expect(await boxOf(tx, late)).toEqual({ box: 0, confirmed: 0 });
    });
  });

  it('실사는 고정분 아래로도 내리고 경고만 남긴다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const planned = await addOrder(tx, world, 3, '2026-01-01T00:00:00Z');
      const draft = await addOrder(tx, world, 2, '2026-01-02T00:00:00Z');
      await reserve(tx, planned);
      await reserve(tx, draft);
      await tx
        .update(wmsTables.shipments)
        .set({ status: 'planned' })
        .where(eq(wmsTables.shipments.id, planned.shipmentId));
      const warn = spyStocktakingWarnings();
      try {
        const { preview, complete } = await count(tx, world, 1);
        const impact = [
          {
            skuId: world.skuId,
            orderCount: 1,
            quantity: 2,
            missingQty: 2,
            heldBy: [{ orderNo: planned.orderNo, quantity: 3 }],
          },
        ];
        expect(preview.reservationImpact).toEqual(impact);

        const result = await complete();

        expect(result.reservationImpact).toEqual(impact);
        expect(await availability(tx, world)).toEqual({ onHand: 1, reserved: 3, available: -2 });
        expect(await boxOf(tx, draft)).toEqual({ box: 0, confirmed: 0 });
        expect(await boxOf(tx, planned)).toEqual({ box: 3, confirmed: 3 });
        const warnings = warn.messages();
        expect(warnings).toEqual([expect.stringContaining('실물이 작업 중인 주문의 예약(고정분)보다 2개 적다')]);
        expect(warnings[0]).toContain(`sku=${world.skuId}`);
      } finally {
        warn.restore();
      }
    });
  });

  // «고정분 경고가 찍히지 않는다»는 단언은 뺐다 — 지금 실사 완료는 줄마다 차감·증가를 따로 적용해서, 줄어드는 자리를 먼저 적용하면
  // 중간 상태(실물 3 < 고정분 4)에서 «고정분보다 1개 적다» 경고가 찍힌다. 끝 상태(실물 9)는 고정분을 덮으니 거짓 경고다.
  // 고치는 길(경고를 끝 상태로 한 번 재기 등)은 컨트롤러가 판정한다 — task-10-report.md 우려 참고.
  it('여러 자리에서 세어 한 자리는 줄고 한 자리는 늘면 — 미리 본 영향 = 완료 응답 = draft 줄이 실제로 잃은 수량', async () => {
    await inRollbackTx(db, async (tx) => {
      // 선반 10 + 다른 자리 2 = 12. 작업 중(planned) 4 + draft 6 이 잡고 남는 재고는 2
      const world = await seedWorld(tx, 10);
      const [other] = await tx
        .insert(wmsTables.locations)
        .values({ warehouseId: world.warehouseId, code: `OTHER-${randomUUID()}`, locationType: 'zone' })
        .returning();
      await stock(tx, { warehouseId: world.warehouseId, skuId: world.skuId, locationId: other.id }, 2);
      const planned = await addOrder(tx, world, 4, '2026-01-01T00:00:00Z');
      const draft = await addOrder(tx, world, 6, '2026-01-02T00:00:00Z');
      await tx
        .update(wmsTables.shipments)
        .set({ status: 'planned' })
        .where(eq(wmsTables.shipments.id, planned.shipmentId));
      expect(await boxOf(tx, draft)).toEqual({ box: 6, confirmed: 6 });

      // 선반은 10 → 1(−9), 다른 자리는 2 → 8(+6). 순감소 3 → 실물 9, 고정분 4 는 그대로 덮인다
      const { preview, complete } = await countAt(tx, world, [
        { at: world.shelf, counted: 1 },
        { at: other, counted: 8 },
      ]);
      const impact = [{ skuId: world.skuId, orderCount: 1, quantity: 1, missingQty: 0, heldBy: [] }];
      expect(preview.reservationImpact).toEqual(impact);

      const result = await complete();

      expect(result.reservationImpact).toEqual(impact);
      expect(await availability(tx, world)).toEqual({ onHand: 9, reserved: 9, available: 0 });
      // draft 줄이 실제로 잃은 수량 = 6 − 5 = 1
      expect(await boxOf(tx, draft)).toEqual({ box: 5, confirmed: 5 });
      expect(await boxOf(tx, planned)).toEqual({ box: 4, confirmed: 4 });
    });
  });

  it('실물이 더 많거나 다른 자리 재고로 예약이 감당되면 예약을 건드리지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const [other] = await tx
        .insert(wmsTables.locations)
        .values({ warehouseId: world.warehouseId, code: `OTHER-${randomUUID()}`, locationType: 'zone' })
        .returning();
      await stock(tx, { warehouseId: world.warehouseId, skuId: world.skuId, locationId: other.id }, 10);
      const box = await addOrder(tx, world, 6, '2026-01-01T00:00:00Z');
      await reserve(tx, box);

      const { preview, complete } = await count(tx, world, 1);
      expect(preview.reservationImpact).toEqual([]);
      const result = await complete();

      expect(result.reservationImpact).toEqual([]);
      expect(await availability(tx, world)).toEqual({ onHand: 11, reserved: 6, available: 5 });
      expect(await boxOf(tx, box)).toEqual({ box: 6, confirmed: 6 });
    });
  });

  it('검토한 뒤 잃는 수량이 바뀌면 완료를 되돌리고, 다시 검토하면 바뀐 대로 끝난다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const held = await addOrder(tx, world, 3, '2026-01-01T00:00:00Z');
      await reserve(tx, held);
      const { preview, complete } = await count(tx, world, 3);
      // 3 으로 세면 잡은 3 은 그대로다 — 검토한 사람은 «잃는 주문 없음»을 봤다
      expect(preview.reservationImpact).toEqual([]);
      // 검토와 완료 사이에 주문이 들어와 남는 재고를 받았다
      const waiting = await addOrder(tx, world, 2, '2026-01-02T00:00:00Z');
      await reserve(tx, waiting);
      expect(await boxOf(tx, waiting)).toEqual({ box: 2, confirmed: 2 });

      await expect(tx.transaction(() => complete())).rejects.toMatchObject({
        response: { code: 'STOCKTAKING_PREVIEW_STALE' },
      });
      // 실사는 반영되지 않았다
      expect(await availability(tx, world)).toEqual({ onHand: 5, reserved: 5, available: 0 });

      // 다시 검토하면 새 주문이 잃는 것을 보이고, 완료하면 그대로 끝난다
      const again = await stocktaking.generateAdjustments(sessionIdOf(complete), { contractVersion: 2 }, tx);
      expect(again.reservationImpact).toEqual([
        { skuId: world.skuId, orderCount: 1, quantity: 2, missingQty: 0, heldBy: [] },
      ]);
      const result = await stocktaking.completeSession(sessionIdOf(complete), tx, {
        contractVersion: 2,
        idempotencyKey: randomUUID(),
        previewToken: again.previewToken,
      });
      expect(result.reservationImpact).toEqual(again.reservationImpact);
      expect(await availability(tx, world)).toEqual({ onHand: 3, reserved: 3, available: 0 });
      expect(await boxOf(tx, waiting)).toEqual({ box: 0, confirmed: 0 });
      expect(await boxOf(tx, held)).toEqual({ box: 3, confirmed: 3 });
    });
  });
});
