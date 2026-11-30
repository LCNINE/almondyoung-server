import { outboxPublisherFor } from '../../../fulfillment/outbox/__support__/outbox-publisher.factory';
import { INVENTORY_STREAM } from '@packages/event-contracts/streams';
import * as postgres from 'postgres';
import { drizzle, PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'crypto';
import { DbService } from '@app/db';
import { wmsTables, wmsSchema, DbTx } from '../../schema/inventory.schema';
import { ProductSellableQuantityService } from '../../product-sellable-quantity/services/product-sellable-quantity.service';
import { StockEventStore } from '../../core/repositories/stock-event.store';
import { allocationSettlerFor } from '../../../fulfillment/stock-allocation/__support__/settler-wiring';
import { LocationService } from '../../core/services/location.service';
import { InventoryCommandService } from '../../core/services/inventory-command.service';
import { UnifiedReservationService } from './unified-reservation.service';
import { seedShipmentLineFor } from '../../../fulfillment/services/__support__/logistics-fixtures';

/**
 * 예약 해제(옛 출고주문 대상 행만) 통합 검증. rollback 전용 트랜잭션.
 * 실행: npm run test:core:integration:local -- unified-reservation.service.lifecycle.integration
 */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;
class Rollback extends Error {}

describeIfDb('UnifiedReservationService 예약 해제 (DB integration, rollback-only)', () => {
  jest.setTimeout(120_000);
  let sql: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let command: InventoryCommandService;
  let reservation: UnifiedReservationService;

  beforeAll(() => {
    sql = postgres(DATABASE_URL as string, { max: 1 });
    db = drizzle(sql, { schema: wmsSchema });
    const dbService = {
      db,
      run: <T>(fn: (t: DbTx) => Promise<T>, tx?: DbTx): Promise<T> =>
        tx ? fn(tx) : db.transaction((t) => fn(t as unknown as DbTx)),
    } as unknown as DbService<typeof wmsSchema>;

    const invOutbox = outboxPublisherFor(INVENTORY_STREAM, dbService);
    const sellable = new ProductSellableQuantityService(dbService as never, invOutbox);
    const eventStore = new StockEventStore(dbService, sellable, allocationSettlerFor(dbService, sellable));
    const location = new LocationService(dbService);
    command = new InventoryCommandService(dbService, eventStore, invOutbox, location);
    reservation = new UnifiedReservationService(dbService, sellable);
  });

  afterAll(async () => {
    await sql.end();
  });

  async function inRollbackTx(fn: (tx: DbTx) => Promise<void>) {
    await expect(
      db.transaction(async (tx) => {
        await fn(tx as unknown as DbTx);
        throw new Rollback('intentional rollback');
      }),
    ).rejects.toThrow(Rollback);
  }

  // ON_HAND onHand 를 세팅한 (sku, warehouse) 를 만든다.
  async function seedStock(tx: DbTx, onHand: number) {
    const [wh] = await tx
      .insert(wmsTables.warehouses)
      .values({ name: `it-wh-${randomUUID().slice(0, 8)}` })
      .returning();
    const [holder] = await tx
      .insert(wmsTables.holders)
      .values({ name: `it-h-${randomUUID().slice(0, 8)}` })
      .returning();
    const [sku] = await tx
      .insert(wmsTables.skus)
      .values({ name: 'it-sku', code: `IT-${randomUUID()}`, holderId: holder.id })
      .returning();
    const [loc] = await tx
      .insert(wmsTables.locations)
      .values({ warehouseId: wh.id, code: `IT-${randomUUID().slice(0, 8)}`, locationType: 'zone' })
      .returning();
    await command.receive({ skuId: sku.id, toWarehouseId: wh.id, toLocationId: loc.id, quantity: onHand }, tx);
    return { wh, sku, loc };
  }

  it('refuses to release a shipment-line reservation and leaves it confirmed', async () => {
    await inRollbackTx(async (tx) => {
      const { wh, sku, loc } = await seedStock(tx, 100);

      // V2 예약은 shipment line 단위다 — 예약 대상 라인을 먼저 심는다.
      const shipmentLineId = await seedShipmentLineFor(tx, { skuId: sku.id, warehouseId: wh.id, qty: 40 });
      // 상자 줄 예약은 맞추기가 쓰는 행 — 여기서는 그 모양만 직접 심는다
      const [res] = await tx
        .insert(wmsTables.stockReservations)
        .values({
          targetType: 'SHIPMENT_LINE',
          targetId: shipmentLineId,
          shipmentLineId,
          skuId: sku.id,
          warehouseId: wh.id,
          quantity: 40,
          status: 'confirmed',
          requestedAt: new Date(),
        })
        .returning();
      expect(await reservation.getTotalReservedQuantity(sku.id, wh.id, tx)).toBe(40);

      // 상자 줄 예약은 재고 배정 맞추기만 고친다.
      await expect(reservation.releaseReservation(res.id, tx)).rejects.toThrow(/owned by stock allocation settle/);
      expect(await reservation.getTotalReservedQuantity(sku.id, wh.id, tx)).toBe(40);

      const [row] = await tx
        .select({ status: wmsTables.stockReservations.status })
        .from(wmsTables.stockReservations)
        .where(eq(wmsTables.stockReservations.id, res.id));
      expect(row.status).toBe('confirmed');

      // ON_HAND 는 예약/해제와 무관하게 100 유지
      const [ledger] = await tx
        .select({ qty: wmsTables.stockLedgers.qty })
        .from(wmsTables.stockLedgers)
        .where(eq(wmsTables.stockLedgers.locationId, loc.id));
      expect(ledger.qty).toBe(100);
    });
  });

  it('still releases a legacy FULFILLMENT_ORDER-target row', async () => {
    await inRollbackTx(async (tx) => {
      const { wh, sku } = await seedStock(tx, 100);
      // shipment_line_id 는 NOT NULL 이라 옛 행도 줄을 달고 있다 — 가르는 건 targetType 이다.
      const shipmentLineId = await seedShipmentLineFor(tx, { skuId: sku.id, warehouseId: wh.id, qty: 5 });
      const [row] = await tx
        .insert(wmsTables.stockReservations)
        .values({
          targetType: 'FULFILLMENT_ORDER',
          targetId: randomUUID(),
          shipmentLineId,
          skuId: sku.id,
          warehouseId: wh.id,
          quantity: 5,
          status: 'confirmed',
          requestedAt: new Date(),
        })
        .returning();

      await expect(reservation.releaseReservation(row.id, tx)).resolves.toBeUndefined();

      const [after] = await tx
        .select({ status: wmsTables.stockReservations.status })
        .from(wmsTables.stockReservations)
        .where(eq(wmsTables.stockReservations.id, row.id));
      expect(after.status).toBe('released');
    });
  });
});
