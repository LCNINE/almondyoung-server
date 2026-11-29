import { outboxPublisherFor } from '../../../fulfillment/outbox/__support__/outbox-publisher.factory';
import { INVENTORY_STREAM } from '@packages/event-contracts/streams';
import { ConflictException } from '@nestjs/common';
import * as postgres from 'postgres';
import { drizzle, PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { DbService } from '@app/db';
import { wmsTables, wmsSchema, DbTx } from '../../schema/inventory.schema';
import { StockEventStore } from './stock-event.store';
import { allocationSettlerFor } from '../../../fulfillment/stock-allocation/__support__/settler-wiring';
import { InventoryCommandService } from '../services/inventory-command.service';
import { LocationService } from '../services/location.service';
import { ProductSellableQuantityService } from '../../product-sellable-quantity/services/product-sellable-quantity.service';
import { seedShipmentLineFor } from '../../../fulfillment/services/__support__/logistics-fixtures';

/**
 * reverseEvent 락·가드(작업 10b) 통합 테스트 — rollback 전용 (adjust 통합 스펙과 동일 패턴).
 *
 * 실행 (core dev DB 는 VPC 내부 — 터널 + sst shell 필요):
 *   1) 별도 터미널: ./scripts/sst-tunnel.sh deployments/lcnine/services dev
 *   2) ./scripts/test-core-integration.sh dev reverse-event-guard.integration
 */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

class Rollback extends Error {}

describeIfDb('StockEventStore.reverseEvent lock+guard (DB integration, rollback-only)', () => {
  jest.setTimeout(120_000);

  let sql: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let command: InventoryCommandService;
  let eventStore: StockEventStore;
  let locationService: LocationService;

  beforeAll(() => {
    sql = postgres(DATABASE_URL as string, { max: 1 });
    db = drizzle(sql, { schema: wmsSchema });

    const dbService = {
      db,
      run: <T>(fn: (tx: DbTx) => Promise<T>, tx?: DbTx): Promise<T> =>
        tx ? fn(tx) : db.transaction((inner) => fn(inner as unknown as DbTx)),
    } as unknown as DbService<typeof wmsSchema>;
    const outbox = outboxPublisherFor(INVENTORY_STREAM, dbService);
    const sellable = new ProductSellableQuantityService(dbService as never, outbox);
    eventStore = new StockEventStore(dbService, sellable, allocationSettlerFor(dbService, sellable));
    const location = new LocationService(dbService);
    locationService = location;
    command = new InventoryCommandService(dbService, eventStore, outbox, location);
  });

  afterAll(async () => {
    await sql.end();
  });

  async function inRollbackTx(fn: (tx: DbTx) => Promise<void>) {
    await expect(
      db.transaction(async (tx) => {
        await fn(tx);
        throw new Rollback('intentional rollback');
      }),
    ).rejects.toThrow(Rollback);
  }

  async function createFixture(tx: DbTx) {
    const [warehouse] = await tx
      .insert(wmsTables.warehouses)
      .values({ name: `it-wh-${randomUUID().slice(0, 8)}` })
      .returning();
    const [holder] = await tx
      .insert(wmsTables.holders)
      .values({ name: `it-holder-${randomUUID().slice(0, 8)}` })
      .returning();
    const [sku] = await tx
      .insert(wmsTables.skus)
      .values({ name: 'it-sku', code: `IT-${randomUUID()}`, holderId: holder.id })
      .returning();
    return { warehouse, sku };
  }

  // 예약은 이제 shipment line 단위다 (target_type='SHIPMENT_LINE', shipment_line_id NOT NULL).
  // 이 스펙이 보는 건 "예약이 있으면 역분개가 409" 하나뿐이라, 예약을 걸 수 있는
  // 최소 라인만 심고 그 위에 confirmed 예약을 만든다.
  async function reserve(tx: DbTx, skuId: string, warehouseId: string, quantity: number) {
    const shipmentLineId = await seedShipmentLineFor(tx, { skuId, warehouseId, qty: quantity });
    await tx.insert(wmsTables.stockReservations).values({
      targetType: 'SHIPMENT_LINE',
      targetId: shipmentLineId,
      shipmentLineId,
      skuId,
      warehouseId,
      quantity,
      status: 'confirmed',
    });
  }

  it('ON_HAND 증가 이벤트(ADJUST_UP) 역분개는 예약이 있으면 409 로 거부된다', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku } = await createFixture(tx);
      const up = await command.adjustUp({ skuId: sku.id, warehouseId: warehouse.id, quantity: 10 }, tx);
      await reserve(tx, sku.id, warehouse.id, 10);
      // +10 역분개 → ON_HAND 0 < 예약 10
      await expect(eventStore.reverseEvent(up.eventId, 'TEST', tx)).rejects.toThrow(ConflictException);
    });
  });

  it('예약이 없으면 증가 이벤트 역분개가 성공한다', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku } = await createFixture(tx);
      const up = await command.adjustUp({ skuId: sku.id, warehouseId: warehouse.id, quantity: 10 }, tx);
      await expect(eventStore.reverseEvent(up.eventId, 'TEST', tx)).resolves.toBeDefined();
    });
  });

  it('사유 없이 역분개하면 사유에 원 이벤트 id 만 남긴다', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku } = await createFixture(tx);
      const up = await command.adjustUp({ skuId: sku.id, warehouseId: warehouse.id, quantity: 10 }, tx);
      const withoutReason = await eventStore.reverseEvent(up.eventId, undefined, tx);

      expect(withoutReason.reason).toBe(`REVERSAL of ${up.eventId}`);
    });
  });

  it('여유가 있으면(차감 후 ON_HAND ≥ 예약) 증가 이벤트 역분개가 성공한다', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku } = await createFixture(tx);
      await command.adjustUp({ skuId: sku.id, warehouseId: warehouse.id, quantity: 10 }, tx);
      const up2 = await command.adjustUp({ skuId: sku.id, warehouseId: warehouse.id, quantity: 5 }, tx);
      await reserve(tx, sku.id, warehouse.id, 6);
      // +5 역분개 → ON_HAND 15-5=10 ≥ 예약 6
      await expect(eventStore.reverseEvent(up2.eventId, 'TEST', tx)).resolves.toBeDefined();
    });
  });

  it('ON_HAND 감소 이벤트(ADJUST_DOWN) 역분개는 증가 방향이라 예약이 꽉 차도 가드 없이 성공한다', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku } = await createFixture(tx);
      await command.adjustUp({ skuId: sku.id, warehouseId: warehouse.id, quantity: 10 }, tx);
      const down = await command.adjustDown({ skuId: sku.id, warehouseId: warehouse.id, quantity: 5 }, tx);
      await reserve(tx, sku.id, warehouse.id, 5); // 예약 5 == 현재 ON_HAND 5
      // ADJUST_DOWN 역분개 = +5 (증가) → 가드 미적용, 성공
      await expect(eventStore.reverseEvent(down.eventId, 'TEST', tx)).resolves.toBeDefined();
    });
  });

  it('RETURN_RECEIVE 이벤트 역분개 → 409 RETURN_EVENT_REVERSAL_NOT_ALLOWED, 원장 그대로', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku } = await createFixture(tx);
      await locationService.ensureSystemLocations(warehouse.id, tx);
      const received = await command.returnReceive(
        { skuId: sku.id, warehouseId: warehouse.id, quantity: 3, idempotencyKey: `it-ret-${randomUUID()}` },
        tx,
      );
      const before = await tx.select().from(wmsTables.stockEvents).where(eq(wmsTables.stockEvents.skuId, sku.id));

      const error = await eventStore.reverseEvent(received.eventId as string, 'TEST', tx).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({ code: 'RETURN_EVENT_REVERSAL_NOT_ALLOWED' });
      const after = await tx.select().from(wmsTables.stockEvents).where(eq(wmsTables.stockEvents.skuId, sku.id));
      expect(after).toHaveLength(before.length);
    });
  });

  it('RECEIVE 계열(ADJUST_UP) 이벤트 역분개는 그대로 된다', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku } = await createFixture(tx);
      const up = await command.adjustUp({ skuId: sku.id, warehouseId: warehouse.id, quantity: 4 }, tx);
      await expect(eventStore.reverseEvent(up.eventId, 'TEST', tx)).resolves.toBeDefined();
    });
  });
});
