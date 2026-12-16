import { outboxPublisherFor } from '../../../fulfillment/outbox/__support__/outbox-publisher.factory';
import { INVENTORY_STREAM } from '@packages/event-contracts/streams';
import { BadRequestException, ConflictException } from '@nestjs/common';
import * as postgres from 'postgres';
import { drizzle, PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { eq, and } from 'drizzle-orm';
import { randomUUID } from 'crypto';
import { DbService } from '@app/db';
import { wmsTables, wmsSchema, DbTx } from '../../schema/inventory.schema';
import { InventoryCommandService } from './inventory-command.service';
import { LocationService } from './location.service';
import { StockEventStore } from '../repositories/stock-event.store';
import { allocationSettlerFor } from '../../../fulfillment/stock-allocation/__support__/settler-wiring';
import { ProductSellableQuantityService } from '../../product-sellable-quantity/services/product-sellable-quantity.service';
import { seedShipmentLineFor } from '../../../fulfillment/services/__support__/logistics-fixtures';

/**
 * adjustUp/adjustDown 위치 미지정(관리자 재고 조정 다이얼로그) 경로 통합 테스트 —
 * rollback 전용 트랜잭션 (facade 통합 스펙과 동일 패턴).
 *
 * 실행 (core dev DB는 VPC 내부 — 터널 + sst shell 필요):
 *   1) 별도 터미널: ./scripts/sst-tunnel.sh deployments/lcnine/services dev
 *   2) ./scripts/test-core-integration.sh dev inventory-command.service.adjust.integration
 */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

class Rollback extends Error {}

describeIfDb('InventoryCommandService adjust (DB integration, rollback-only)', () => {
  jest.setTimeout(120_000);

  let sql: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let command: InventoryCommandService;

  beforeAll(() => {
    sql = postgres(DATABASE_URL as string, { max: 1 });
    db = drizzle(sql, { schema: wmsSchema });

    const dbService = {
      db,
      run: <T>(fn: (tx: DbTx) => Promise<T>, tx?: DbTx) => (tx ? fn(tx) : db.transaction(fn)),
    } as unknown as DbService<typeof wmsSchema>;
    const outbox = outboxPublisherFor(INVENTORY_STREAM, dbService);
    const sellable = new ProductSellableQuantityService(dbService as never, outbox);
    const eventStore = new StockEventStore(dbService, sellable, allocationSettlerFor(dbService, sellable));
    const location = new LocationService(dbService);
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

  async function onHandTotal(tx: DbTx, skuId: string, warehouseId: string) {
    const rows = await tx
      .select({ qty: wmsTables.stockLedgers.qty })
      .from(wmsTables.stockLedgers)
      .where(
        and(
          eq(wmsTables.stockLedgers.skuId, skuId),
          eq(wmsTables.stockLedgers.warehouseId, warehouseId),
          eq(wmsTables.stockLedgers.stockState, 'ON_HAND'),
        ),
      );
    return rows.reduce((sum, r) => sum + r.qty, 0);
  }

  it('위치 미지정 adjustUp: 시스템 입고기본존으로 ledger가 증가하고 ADJUST_UP 이벤트가 남는다', async () => {
    await inRollbackTx(async (tx) => {
      const f = await createFixture(tx);

      const result = await command.adjustUp(
        { skuId: f.sku.id, warehouseId: f.warehouse.id, quantity: 5, reason: 'STOCKTAKING' },
        tx,
      );
      expect(result.eventId).toBeTruthy();

      expect(await onHandTotal(tx, f.sku.id, f.warehouse.id)).toBe(5);

      const [event] = await tx.select().from(wmsTables.stockEvents).where(eq(wmsTables.stockEvents.id, result.eventId));
      expect(event).toMatchObject({ transitionType: 'ADJUST_UP', quantity: 5, eventStatus: 'POSTED' });
      expect(event.toLocationId).toBeTruthy();
    });
  });

  it('위치 미지정 adjustDown: ON_HAND가 있는 위치에서 차감된다', async () => {
    await inRollbackTx(async (tx) => {
      const f = await createFixture(tx);
      await command.adjustUp({ skuId: f.sku.id, warehouseId: f.warehouse.id, quantity: 3, reason: 'SEED' }, tx);

      await command.adjustDown({ skuId: f.sku.id, warehouseId: f.warehouse.id, quantity: 2, reason: 'DAMAGED' }, tx);

      expect(await onHandTotal(tx, f.sku.id, f.warehouse.id)).toBe(1);
    });
  });

  it('위치 미지정 adjustDown: 재고 부족이면 400으로 거부되고 ledger가 변하지 않는다', async () => {
    await inRollbackTx(async (tx) => {
      const f = await createFixture(tx);
      await command.adjustUp({ skuId: f.sku.id, warehouseId: f.warehouse.id, quantity: 1, reason: 'SEED' }, tx);

      await expect(
        command.adjustDown({ skuId: f.sku.id, warehouseId: f.warehouse.id, quantity: 2, reason: 'LOST' }, tx),
      ).rejects.toThrow(BadRequestException);

      expect(await onHandTotal(tx, f.sku.id, f.warehouse.id)).toBe(1);
    });
  });

  it('위치 미지정 adjustDown: ON_HAND가 전혀 없으면 400으로 거부된다', async () => {
    await inRollbackTx(async (tx) => {
      const f = await createFixture(tx);

      await expect(
        command.adjustDown({ skuId: f.sku.id, warehouseId: f.warehouse.id, quantity: 1, reason: 'LOST' }, tx),
      ).rejects.toThrow(BadRequestException);
    });
  });

  it('예약 초과 adjustDown 은 409 로 거부된다', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku } = await createFixture(tx);
      await command.adjustUp({ skuId: sku.id, warehouseId: warehouse.id, quantity: 10 }, tx);
      // 예약은 shipment line 단위다 — 예약을 걸 수 있는 최소 라인을 먼저 심는다.
      const shipmentLineId = await seedShipmentLineFor(tx, {
        skuId: sku.id,
        warehouseId: warehouse.id,
        qty: 6,
      });
      await tx.insert(wmsTables.stockReservations).values({
        targetType: 'SHIPMENT_LINE',
        targetId: shipmentLineId,
        shipmentLineId: shipmentLineId,
        skuId: sku.id,
        warehouseId: warehouse.id,
        quantity: 6,
        status: 'confirmed',
      });
      await expect(command.adjustDown({ skuId: sku.id, warehouseId: warehouse.id, quantity: 5 }, tx)).rejects.toThrow(
        /주문이 잡아 둔 재고/,
      );
      // 4 까지는 허용 (10-4=6 >= 6)
      await expect(
        command.adjustDown({ skuId: sku.id, warehouseId: warehouse.id, quantity: 4 }, tx),
      ).resolves.toBeDefined();
    });
  });

  it('예약 보호 거절은 RESERVATION_PINNED 코드를 단다', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku } = await createFixture(tx);
      await command.adjustUp({ skuId: sku.id, warehouseId: warehouse.id, quantity: 10 }, tx);
      const shipmentLineId = await seedShipmentLineFor(tx, { skuId: sku.id, warehouseId: warehouse.id, qty: 6 });
      await tx.insert(wmsTables.stockReservations).values({
        targetType: 'SHIPMENT_LINE',
        targetId: shipmentLineId,
        shipmentLineId: shipmentLineId,
        skuId: sku.id,
        warehouseId: warehouse.id,
        quantity: 6,
        status: 'confirmed',
      });

      const error = await command
        .adjustDown({ skuId: sku.id, warehouseId: warehouse.id, quantity: 5 }, tx)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'RESERVATION_PINNED',
        message: expect.stringMatching(/^주문이 잡아 둔 재고라 줄일 수 없습니다/),
      });
    });
  });

  describe('expectedQuantity', () => {
    async function shelfWith(tx: DbTx, qty: number) {
      const f = await createFixture(tx);
      const [shelf] = await tx
        .insert(wmsTables.locations)
        .values({ warehouseId: f.warehouse.id, code: `IT-S-${randomUUID().slice(0, 8)}`, locationType: 'zone' })
        .returning();
      if (qty > 0)
        await command.adjustUp(
          { skuId: f.sku.id, warehouseId: f.warehouse.id, locationId: shelf.id, quantity: qty },
          tx,
        );

      return { ...f, shelf };
    }

    async function shelfQty(tx: DbTx, skuId: string, locationId: string) {
      const [row] = await tx
        .select({ qty: wmsTables.stockLedgers.qty })
        .from(wmsTables.stockLedgers)
        .where(
          and(
            eq(wmsTables.stockLedgers.skuId, skuId),
            eq(wmsTables.stockLedgers.locationId, locationId),
            eq(wmsTables.stockLedgers.stockState, 'ON_HAND'),
          ),
        );

      return row?.qty ?? 0;
    }

    it('원장 수와 같으면 줄이고, 다르면 STOCK_QUANTITY_CHANGED 로 거절하며 원장은 그대로다', async () => {
      await inRollbackTx(async (tx) => {
        const { warehouse, sku, shelf } = await shelfWith(tx, 20);
        const input = { skuId: sku.id, warehouseId: warehouse.id, locationId: shelf.id, quantity: 2 };

        const error = await command.adjustDown({ ...input, expectedQuantity: 19 }, tx).catch((e: unknown) => e);

        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toMatchObject({ code: 'STOCK_QUANTITY_CHANGED' });
        expect(await shelfQty(tx, sku.id, shelf.id)).toBe(20);

        await command.adjustDown({ ...input, expectedQuantity: 20 }, tx);

        expect(await shelfQty(tx, sku.id, shelf.id)).toBe(18);
      });
    });

    it('늘릴 때도 원장 수가 다르면 거절한다', async () => {
      await inRollbackTx(async (tx) => {
        const { warehouse, sku, shelf } = await shelfWith(tx, 5);

        const error = await command
          .adjustUp(
            { skuId: sku.id, warehouseId: warehouse.id, locationId: shelf.id, quantity: 1, expectedQuantity: 4 },
            tx,
          )
          .catch((e: unknown) => e);

        expect((error as ConflictException).getResponse()).toMatchObject({ code: 'STOCK_QUANTITY_CHANGED' });
        expect(await shelfQty(tx, sku.id, shelf.id)).toBe(5);
      });
    });

    it('원장 행이 없는 위치는 0 으로 보고 늘린다', async () => {
      await inRollbackTx(async (tx) => {
        const { warehouse, sku, shelf } = await shelfWith(tx, 0);

        await command.adjustUp(
          { skuId: sku.id, warehouseId: warehouse.id, locationId: shelf.id, quantity: 3, expectedQuantity: 0 },
          tx,
        );

        expect(await shelfQty(tx, sku.id, shelf.id)).toBe(3);
      });
    });
  });

  it('bypassReservationGuard=true 면 예약 초과여도 적용된다', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku } = await createFixture(tx);
      await command.adjustUp({ skuId: sku.id, warehouseId: warehouse.id, quantity: 10 }, tx);
      // 예약은 shipment line 단위다 — 예약을 걸 수 있는 최소 라인을 먼저 심는다.
      const shipmentLineId = await seedShipmentLineFor(tx, {
        skuId: sku.id,
        warehouseId: warehouse.id,
        qty: 10,
      });
      await tx.insert(wmsTables.stockReservations).values({
        targetType: 'SHIPMENT_LINE',
        targetId: shipmentLineId,
        shipmentLineId: shipmentLineId,
        skuId: sku.id,
        warehouseId: warehouse.id,
        quantity: 10,
        status: 'confirmed',
      });
      await expect(
        command.adjustDown({ skuId: sku.id, warehouseId: warehouse.id, quantity: 5, bypassReservationGuard: true }, tx),
      ).resolves.toBeDefined();
      expect(await onHandTotal(tx, sku.id, warehouse.id)).toBe(5); // 실물 반영
    });
  });
});
