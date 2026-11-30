import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as postgres from 'postgres';
import { DbTx, wmsSchema, wmsTables } from '../../schema/inventory.schema';
import { ProductSellableQuantityService } from '../../product-sellable-quantity/services/product-sellable-quantity.service';
import { UnifiedReservationService } from '../../shared/services/unified-reservation.service';
import { inRollbackTx, makeDb, makeDbService, wireLogistics, Wired } from '../../../fulfillment/services/__support__';
import { addOrder, seedWorld } from '../../../fulfillment/stock-allocation/__support__/allocation-world';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

/**
 * 재고 예약 목록(`GET /inventory/reservations/by-sku/:skuId`·`by-target`)이 예약마다 그 주문의 출고주문을 싣는다 —
 * 화면이 그 예약의 주문으로 순위 창을 연다. 컨트롤러는 서비스 결과를 그대로 돌려주므로 서비스의 읽기를 본다.
 */
describeIfDb('재고 예약 목록의 출고주문 (DB integration)', () => {
  jest.setTimeout(60_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let wired: Wired;
  let reservations: UnifiedReservationService;

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
    const dbService = makeDbService(db);
    wired = wireLogistics(dbService, 'v2');
    // 읽기만 본다 — 판매 가능 수량은 부르지 않는다
    reservations = new UnifiedReservationService(dbService, {} as ProductSellableQuantityService);
  });

  afterAll(async () => {
    await client.end();
  });

  it('상자 줄 예약은 그 줄의 항목의 출고주문 id 를, 다른 대상의 예약은 null 을 싣는다', async () => {
    await inRollbackTx(db, async (tx: DbTx) => {
      const world = await seedWorld(tx, 2);
      const box = await addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-01T00:00:00Z' });
      // 옛 출고주문 대상 예약 — 상자 줄 예약이 아니다
      const [legacy] = await tx
        .insert(wmsTables.stockReservations)
        .values({
          targetType: 'FULFILLMENT_ORDER',
          targetId: box.fulfillmentOrderId,
          shipmentLineId: box.lineId,
          skuId: world.skuId,
          warehouseId: world.warehouseId,
          quantity: 1,
          status: 'confirmed',
          reason: 'legacy',
        })
        .returning({ id: wmsTables.stockReservations.id });

      const bySku = await reservations.getReservationsBySku(world.skuId, world.warehouseId, tx);

      expect(new Map(bySku.map((row) => [row.targetType, row.fulfillmentOrderId]))).toEqual(
        new Map([
          ['SHIPMENT_LINE', box.fulfillmentOrderId],
          ['FULFILLMENT_ORDER', null],
        ]),
      );
      // 더하기만 한다 — 예약 행의 다른 칸은 그대로 실린다
      expect(bySku[0]).toHaveProperty('stateReason');
      expect(bySku[0]).toHaveProperty('shipmentLineId', box.lineId);

      const [line] = await reservations.getReservationsByTarget('SHIPMENT_LINE', box.lineId, tx);
      expect(line).toMatchObject({ shipmentLineId: box.lineId, fulfillmentOrderId: box.fulfillmentOrderId });
      const [old] = await reservations.getReservationsByTarget('FULFILLMENT_ORDER', box.fulfillmentOrderId, tx);
      expect(old).toMatchObject({ id: legacy.id, fulfillmentOrderId: null });
    });
  });
});
