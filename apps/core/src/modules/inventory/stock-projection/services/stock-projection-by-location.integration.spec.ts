import { outboxPublisherFor } from '../../../fulfillment/outbox/__support__/outbox-publisher.factory';
import { INVENTORY_STREAM } from '@packages/event-contracts/streams';
import * as postgres from 'postgres';
import { drizzle, PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { eq, sql as dsql } from 'drizzle-orm';
import { randomUUID } from 'crypto';
import { NotFoundError } from '@app/shared';
import { DbService } from '@app/db';
import { wmsTables, wmsSchema, DbTx } from '../../schema/inventory.schema';
import { StockProjectionReader } from './stock-projection.reader';
import { StockEventStore } from '../../core/repositories/stock-event.store';
import { DeferredStockAllocation } from '../../shared/ports/stock-allocation.port';
import { ProductSellableQuantityService } from '../../product-sellable-quantity/services/product-sellable-quantity.service';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;
class Rollback extends Error {}

// 이 파일의 두 describeIfDb 블록(by-location / getLocationContents)이 공유하는 셋업.
// 모듈 스코프에 둬야 두 블록에서 동일한 reader/inRollbackTx/seedEntities 를 재사용할 수 있다.
jest.setTimeout(120_000);
let sql: postgres.Sql;
let db: PostgresJsDatabase<typeof wmsSchema>;
let reader: StockProjectionReader;

beforeAll(() => {
  if (!DATABASE_URL) return;
  sql = postgres(DATABASE_URL, { max: 1 });
  db = drizzle(sql, { schema: wmsSchema });
  const dbService = {
    db,
    run: async (fn: (t: DbTx) => Promise<unknown>, t?: DbTx) => (t ? fn(t) : db.transaction(fn)),
  } as unknown as DbService<typeof wmsSchema>;
  const outbox = outboxPublisherFor(INVENTORY_STREAM, dbService);
  const sellable = new ProductSellableQuantityService(dbService as never, outbox);
  const eventStore = new StockEventStore(dbService, sellable, new DeferredStockAllocation());
  reader = new StockProjectionReader(dbService, eventStore);
});
afterAll(async () => {
  if (!DATABASE_URL) return;
  await sql.end();
});

async function inRollbackTx(fn: (tx: DbTx) => Promise<void>) {
  await expect(
    db.transaction(async (tx) => {
      await fn(tx);
      throw new Rollback();
    }),
  ).rejects.toThrow(Rollback);
}

// 엔티티(창고/보유자/SKU/로케이션)만 시딩한다. 원장 행은 각 테스트가 필요한 모양대로 얹는다.
async function seedEntities(tx: DbTx) {
  const [warehouse] = await tx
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
  // 코드 역순으로 삽입해 정렬이 실제로 적용되는지 본다.
  const [locB] = await tx
    .insert(wmsTables.locations)
    .values({ warehouseId: warehouse.id, code: `IT-LOC-B-${randomUUID().slice(0, 8)}`, locationType: 'zone' })
    .returning();
  const [locA] = await tx
    .insert(wmsTables.locations)
    .values({
      warehouseId: warehouse.id,
      code: `IT-LOC-A-${randomUUID().slice(0, 8)}`,
      displayName: '입고기본존',
      locationType: 'zone',
    })
    .returning();
  return { warehouse, sku, locA, locB };
}

describeIfDb('stock projection by-location (DB integration, rollback-only)', () => {
  it('details 각 행에 locationCode·locationName 을 동반하고 위치 코드 오름차순으로 정렬한다', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku, locA, locB } = await seedEntities(tx);
      await tx.insert(wmsTables.stockLedgers).values([
        { skuId: sku.id, warehouseId: warehouse.id, locationId: locB.id, stockState: 'ON_HAND', qty: 7 },
        { skuId: sku.id, warehouseId: warehouse.id, locationId: locA.id, stockState: 'ON_HAND', qty: 5 },
      ]);

      const result = await reader.getBySkuAndWarehouse(sku.id, warehouse.id, tx);

      expect(result.details).toHaveLength(2);
      expect(result.details[0].locationId).toBe(locA.id);
      expect(result.details[0].locationCode).toBe(locA.code);
      expect(result.details[0].locationName).toBe('입고기본존');
      expect(result.details[0].quantity).toBe(5);
      expect(result.details[1].locationId).toBe(locB.id);
      expect(result.details[1].locationCode).toBe(locB.code);
      expect(result.details[1].locationName).toBeNull();
      expect(result.details[1].quantity).toBe(7);
    });
  });

  it('재고 기록이 없는 상품도 정해진 선반을 싣고, 이 창고 선반이 아니면 가져온 글자를 싣는다', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku, locA } = await seedEntities(tx);
      const other = await seedEntities(tx);
      const read = () => reader.getBySkuAndWarehouse(sku.id, warehouse.id, tx);
      const setUsual = (primaryLocationId: string) =>
        tx.update(wmsTables.skus).set({ primaryLocationId }).where(eq(wmsTables.skus.id, sku.id));

      expect(await read()).toEqual({
        summary: expect.objectContaining({ currentQuantity: 0, availableQuantity: 0 }),
        details: [],
        usualShelfId: null,
        usualShelfCode: null,
        canRememberUsual: true,
      });

      await tx.insert(wmsTables.skuShelfPositions).values({ skuId: sku.id, positionCode: 'OLD-1' });
      expect(await read()).toMatchObject({ usualShelfId: null, usualShelfCode: 'OLD-1', canRememberUsual: true });

      await setUsual(locA.id);
      expect(await read()).toMatchObject({
        usualShelfId: locA.id,
        usualShelfCode: locA.code,
        canRememberUsual: false,
      });

      await setUsual(other.locA.id);
      expect(await read()).toMatchObject({ usualShelfId: null, usualShelfCode: 'OLD-1', canRememberUsual: false });
    });
  });

  // stock_ledgers.location_id 는 NOT NULL 이자 복합 PK 구성 컬럼이다
  // (apps/core/drizzle/20260518141559_baseline.sql:1205,1209) — locationId: null 행은
  // 애초에 삽입 불가능해 "NULLS LAST" 경로 자체는 실사용 데이터로 재현할 수 없다.
  // 대신 동일 locationCode 내에서 stockState 오름차순으로 2차 정렬되는지 검증한다.
  it('locationCode 가 같으면 stockState 오름차순으로 2차 정렬한다', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku, locA, locB } = await seedEntities(tx);
      // 삽입 순서를 기대 출력 순서와 반대로 둔다(DEFECTIVE 먼저, ON_HAND 나중).
      await tx.insert(wmsTables.stockLedgers).values([
        { skuId: sku.id, warehouseId: warehouse.id, locationId: locB.id, stockState: 'ON_HAND', qty: 7 },
        { skuId: sku.id, warehouseId: warehouse.id, locationId: locA.id, stockState: 'DEFECTIVE', qty: 2 },
        { skuId: sku.id, warehouseId: warehouse.id, locationId: locA.id, stockState: 'ON_HAND', qty: 5 },
      ]);

      // 위 삽입 순서 역전만으로는 이 정렬 키 누락을 못 잡는다: 기본 플래너는
      // (sku_id, warehouse_id, location_id, stock_state) 복합 인덱스(ix_ledgers_lookup)의
      // Index Scan 이나, Hash Join 의 LIFO 버킷 순서를 타서 stockState ORDER BY 항을
      // 지워도 "우연히" location_id, stock_state 순으로 나온다 — EXPLAIN ANALYZE 로 직접
      // 확인함. 인덱스/해시/머지 경로를 꺼서 Nested Loop + Seq Scan 을 강제해야
      // 정렬 키가 실제로 하는 일(삽입 순서를 뒤엎는 것)이 드러난다.
      await tx.execute(dsql`SET LOCAL enable_indexscan = off`);
      await tx.execute(dsql`SET LOCAL enable_bitmapscan = off`);
      await tx.execute(dsql`SET LOCAL enable_indexonlyscan = off`);
      await tx.execute(dsql`SET LOCAL enable_hashjoin = off`);
      await tx.execute(dsql`SET LOCAL enable_mergejoin = off`);

      const result = await reader.getBySkuAndWarehouse(sku.id, warehouse.id, tx);

      expect(result.details).toHaveLength(3);
      // locA 코드가 locB보다 작으므로 locA 의 두 행이 먼저 오고, 그 안에서 stockState ASC.
      // stock_state 는 Postgres enum 이라 선언 순서(ON_HAND, DEFECTIVE, IN_TRANSFER)로
      // 정렬된다(사전순이 아님) — ON_HAND 가 DEFECTIVE 보다 먼저다.
      expect(result.details[0].locationId).toBe(locA.id);
      expect(result.details[0].stockState).toBe('ON_HAND');
      expect(result.details[0].quantity).toBe(5);
      expect(result.details[1].locationId).toBe(locA.id);
      expect(result.details[1].stockState).toBe('DEFECTIVE');
      expect(result.details[1].quantity).toBe(2);
      expect(result.details[2].locationId).toBe(locB.id);
      expect(result.details[2].stockState).toBe('ON_HAND');
      expect(result.details[2].quantity).toBe(7);
    });
  });
});

describeIfDb('getLocationContents (DB integration, rollback-only)', () => {
  it('로케이션 내용물을 skuCode 오름차순으로, 조인된 코드·이름과 함께 반환한다', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, locA } = await seedEntities(tx);
      const [holderX] = await tx
        .insert(wmsTables.holders)
        .values({ name: `it-hx-${randomUUID().slice(0, 8)}` })
        .returning();
      // 4번째 문자 'A' < 'Z' 라 접미 uuid 와 무관하게 skuLo.code < skuHi.code 가 확정된다.
      const [skuLo] = await tx
        .insert(wmsTables.skus)
        .values({ name: 'lo', code: `IT-A-${randomUUID()}`, holderId: holderX.id })
        .returning();
      const [skuHi] = await tx
        .insert(wmsTables.skus)
        .values({ name: 'hi', code: `IT-Z-${randomUUID()}`, holderId: holderX.id })
        .returning();
      // 기대 출력과 반대 순서로 삽입해 정렬이 실제로 적용되는지 본다.
      await tx.insert(wmsTables.stockLedgers).values([
        { skuId: skuHi.id, warehouseId: warehouse.id, locationId: locA.id, stockState: 'ON_HAND', qty: 4 },
        { skuId: skuLo.id, warehouseId: warehouse.id, locationId: locA.id, stockState: 'ON_HAND', qty: 9 },
      ]);

      const result = await reader.getLocationContents(locA.id, tx);

      expect(result.locationId).toBe(locA.id);
      expect(result.locationCode).toBe(locA.code);
      expect(result.warehouseId).toBe(warehouse.id);
      expect(result.items).toHaveLength(2);
      expect(result.items[0].skuId).toBe(skuLo.id);
      expect(result.items[0].skuCode).toBe(skuLo.code);
      expect(result.items[0].skuName).toBe('lo');
      expect(result.items[0].quantity).toBe(9);
      expect(result.items[1].skuId).toBe(skuHi.id);
    });
  });

  it('없는 로케이션은 NotFoundError 를 던진다', async () => {
    await inRollbackTx(async (tx) => {
      await expect(reader.getLocationContents(randomUUID(), tx)).rejects.toThrow(NotFoundError);
    });
  });

  it('재고가 없는 로케이션은 빈 items 를 준다', async () => {
    await inRollbackTx(async (tx) => {
      const { locB } = await seedEntities(tx);
      const result = await reader.getLocationContents(locB.id, tx);
      expect(result.items).toEqual([]);
    });
  });

  it('줄마다 대표 사진부터 사진 id 와 대표 바코드를 싣는다', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku, locA } = await seedEntities(tx);
      const [bare] = await tx
        .insert(wmsTables.skus)
        .values({ name: 'bare', code: `IT-${randomUUID()}`, holderId: sku.holderId })
        .returning();
      const primary = randomUUID();
      const other = randomUUID();
      const barcode = `88${randomUUID().replace(/\D/g, '').slice(0, 11)}`;
      await tx.insert(wmsTables.skuImages).values([
        { skuId: sku.id, uploadId: other, isPrimary: false, sortOrder: 0 },
        { skuId: sku.id, uploadId: primary, isPrimary: true, sortOrder: 1 },
      ]);
      await tx.insert(wmsTables.skuBarcodes).values([
        { skuId: sku.id, barcode: `${barcode}9`, isPrimary: false },
        { skuId: sku.id, barcode, isPrimary: true },
      ]);
      await tx.insert(wmsTables.stockLedgers).values([
        { skuId: sku.id, warehouseId: warehouse.id, locationId: locA.id, stockState: 'ON_HAND', qty: 5 },
        { skuId: bare.id, warehouseId: warehouse.id, locationId: locA.id, stockState: 'ON_HAND', qty: 2 },
      ]);

      const result = await reader.getLocationContents(locA.id, tx);

      expect(result.items.find((i) => i.skuId === sku.id)).toMatchObject({
        imageFileIds: [primary, other],
        barcode,
      });
      expect(result.items.find((i) => i.skuId === bare.id)).toMatchObject({ imageFileIds: [], barcode: null });
    });
  });

  it('ON_HAND 가 아닌 상태(DEFECTIVE)도 필터 없이 함께 반환한다', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku, locA } = await seedEntities(tx);
      await tx.insert(wmsTables.stockLedgers).values([
        { skuId: sku.id, warehouseId: warehouse.id, locationId: locA.id, stockState: 'ON_HAND', qty: 5 },
        { skuId: sku.id, warehouseId: warehouse.id, locationId: locA.id, stockState: 'DEFECTIVE', qty: 1 },
      ]);
      const result = await reader.getLocationContents(locA.id, tx);
      expect(result.items).toHaveLength(2);
      expect(result.items.map((i) => i.stockState).sort()).toEqual(['DEFECTIVE', 'ON_HAND']);
    });
  });
});

describeIfDb('getReturnZoneGoods (DB integration, rollback-only)', () => {
  async function seedReturnZone(tx: DbTx) {
    const base = await seedEntities(tx);
    const [zone] = await tx
      .insert(wmsTables.locations)
      .values({
        warehouseId: base.warehouse.id,
        code: `IT-RET-${randomUUID().slice(0, 8)}`,
        locationType: 'zone',
        isSystem: true,
        systemRole: 'return_default',
      })
      .returning();
    return { ...base, zone };
  }

  async function sku(tx: DbTx, primaryLocationId: string | null) {
    const [holder] = await tx
      .insert(wmsTables.holders)
      .values({ name: `it-h-${randomUUID().slice(0, 8)}` })
      .returning();
    const [row] = await tx
      .insert(wmsTables.skus)
      .values({ name: 'it-sku', code: `IT-${randomUUID()}`, holderId: holder.id, primaryLocationId })
      .returning();
    return row;
  }

  it('반품 기본존의 판매 가능 재고만, 평소 선반과 함께 돌려준다', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku: plain, locA, zone } = await seedReturnZone(tx);
      const withShelf = await sku(tx, locA.id);
      await tx.insert(wmsTables.stockLedgers).values([
        { skuId: plain.id, warehouseId: warehouse.id, locationId: zone.id, stockState: 'ON_HAND', qty: 2 },
        { skuId: plain.id, warehouseId: warehouse.id, locationId: zone.id, stockState: 'DEFECTIVE', qty: 4 },
        { skuId: withShelf.id, warehouseId: warehouse.id, locationId: zone.id, stockState: 'ON_HAND', qty: 3 },
        { skuId: withShelf.id, warehouseId: warehouse.id, locationId: zone.id, stockState: 'RETURNED', qty: 5 },
        { skuId: withShelf.id, warehouseId: warehouse.id, locationId: locA.id, stockState: 'ON_HAND', qty: 9 },
      ]);

      const result = await reader.getReturnZoneGoods(warehouse.id, tx);

      expect(result).toMatchObject({ locationId: zone.id, locationCode: zone.code, warehouseId: warehouse.id });
      expect(result.items).toHaveLength(2);
      expect(result.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            skuId: plain.id,
            quantity: 2,
            usualLocationId: null,
            usualLocationCode: null,
            canRememberUsual: true,
          }),
          expect.objectContaining({
            skuId: withShelf.id,
            quantity: 3,
            usualLocationId: locA.id,
            usualLocationCode: locA.code,
            canRememberUsual: false,
          }),
        ]),
      );
    });
  });

  it('가져온 상품위치도 등록된 선반이면 평소 선반이고, 등록되지 않은 글자면 비워 두고 기억할 수 있다', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, locA, zone } = await seedReturnZone(tx);
      const registered = await sku(tx, null);
      const unknown = await sku(tx, null);
      await tx.update(wmsTables.locations).set({ code: 'A-01-02' }).where(eq(wmsTables.locations.id, locA.id));
      await tx.insert(wmsTables.skuShelfPositions).values([
        { skuId: registered.id, positionCode: 'A-1-2' },
        { skuId: unknown.id, positionCode: '옛 창고' },
      ]);
      await tx.insert(wmsTables.stockLedgers).values(
        [registered, unknown].map((row) => ({
          skuId: row.id,
          warehouseId: warehouse.id,
          locationId: zone.id,
          stockState: 'ON_HAND' as const,
          qty: 1,
        })),
      );

      const { items } = await reader.getReturnZoneGoods(warehouse.id, tx);

      expect(items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            skuId: registered.id,
            usualLocationId: locA.id,
            usualLocationCode: 'A-01-02',
            canRememberUsual: false,
          }),
          expect.objectContaining({
            skuId: unknown.id,
            usualLocationId: null,
            usualLocationCode: null,
            canRememberUsual: true,
          }),
        ]),
      );
    });
  });

  it('다 옮겨 판매 가능 재고가 0 이면 비어 있다', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku: plain, zone } = await seedReturnZone(tx);
      await tx
        .insert(wmsTables.stockLedgers)
        .values({ skuId: plain.id, warehouseId: warehouse.id, locationId: zone.id, stockState: 'ON_HAND', qty: 0 });

      expect((await reader.getReturnZoneGoods(warehouse.id, tx)).items).toEqual([]);
    });
  });

  it('평소 선반이 다른 창고·사용 중지·시스템 로케이션이면 비워 둔다', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, zone } = await seedReturnZone(tx);
      const [otherWarehouse] = await tx
        .insert(wmsTables.warehouses)
        .values({ name: `it-wh-${randomUUID().slice(0, 8)}` })
        .returning();
      const [elsewhere] = await tx
        .insert(wmsTables.locations)
        .values({ warehouseId: otherWarehouse.id, code: `IT-OTHER-${randomUUID().slice(0, 8)}`, locationType: 'zone' })
        .returning();
      const [inactive] = await tx
        .insert(wmsTables.locations)
        .values({
          warehouseId: warehouse.id,
          code: `IT-OFF-${randomUUID().slice(0, 8)}`,
          locationType: 'zone',
          isActive: false,
        })
        .returning();
      const skus = [await sku(tx, elsewhere.id), await sku(tx, inactive.id), await sku(tx, zone.id)];
      await tx.insert(wmsTables.stockLedgers).values(
        skus.map((s) => ({
          skuId: s.id,
          warehouseId: warehouse.id,
          locationId: zone.id,
          stockState: 'ON_HAND' as const,
          qty: 1,
        })),
      );

      const { items } = await reader.getReturnZoneGoods(warehouse.id, tx);

      expect(items).toHaveLength(3);
      for (const item of items) {
        expect(item.usualLocationId).toBeNull();
        // 쓸 수 없는 자리라도 이미 정해져 있으니 적치가 덮지 않는다.
        expect(item.canRememberUsual).toBe(false);
      }
    });
  });

  it('반품 기본존이 없는 창고는 찾지 못했다고 알린다', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse } = await seedEntities(tx);
      await expect(reader.getReturnZoneGoods(warehouse.id, tx)).rejects.toBeInstanceOf(NotFoundError);
    });
  });
});

describeIfDb('getWarehouseShelves (DB integration, rollback-only)', () => {
  it('창고의 시스템 아닌 선반마다 물리 재고(판매 불가 포함)의 종류 수·합계·상품 이름을 코드 순으로 주고, 빈 선반도 0 으로 준다', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku, locA, locB } = await seedEntities(tx);
      const [other] = await tx
        .insert(wmsTables.skus)
        .values({ name: 'aa-other', code: `IT-${randomUUID()}`, holderId: sku.holderId })
        .returning();
      const [system] = await tx
        .insert(wmsTables.locations)
        .values({
          warehouseId: warehouse.id,
          code: `IT-SYS-${randomUUID().slice(0, 8)}`,
          locationType: 'zone',
          isSystem: true,
          systemRole: 'inbound_default',
        })
        .returning();
      const [defectOnly] = await tx
        .insert(wmsTables.locations)
        .values({ warehouseId: warehouse.id, code: `IT-LOC-C-${randomUUID().slice(0, 8)}`, locationType: 'zone' })
        .returning();
      const [retiredFull] = await tx
        .insert(wmsTables.locations)
        .values({
          warehouseId: warehouse.id,
          code: `IT-LOC-D-${randomUUID().slice(0, 8)}`,
          locationType: 'zone',
          isActive: false,
        })
        .returning();
      await tx
        .insert(wmsTables.locations)
        .values({
          warehouseId: warehouse.id,
          code: `IT-LOC-E-${randomUUID().slice(0, 8)}`,
          locationType: 'zone',
          isActive: false,
        })
        .returning();
      await tx.insert(wmsTables.stockLedgers).values([
        { skuId: sku.id, warehouseId: warehouse.id, locationId: locA.id, stockState: 'ON_HAND', qty: 5 },
        { skuId: other.id, warehouseId: warehouse.id, locationId: locA.id, stockState: 'ON_HAND', qty: 2 },
        { skuId: sku.id, warehouseId: warehouse.id, locationId: locA.id, stockState: 'DEFECTIVE', qty: 7 },
        { skuId: sku.id, warehouseId: warehouse.id, locationId: locB.id, stockState: 'ON_HAND', qty: 0 },
        { skuId: sku.id, warehouseId: warehouse.id, locationId: system.id, stockState: 'ON_HAND', qty: 9 },
        { skuId: sku.id, warehouseId: warehouse.id, locationId: defectOnly.id, stockState: 'DEFECTIVE', qty: 3 },
        { skuId: other.id, warehouseId: warehouse.id, locationId: retiredFull.id, stockState: 'ON_HAND', qty: 4 },
      ]);

      const result = await reader.getWarehouseShelves(warehouse.id, tx);

      expect(result.warehouseId).toBe(warehouse.id);
      expect(result.items).toEqual([
        {
          locationId: locA.id,
          locationCode: locA.code,
          locationName: '입고기본존',
          isActive: true,
          skuCount: 2,
          quantity: 14,
          skuNames: ['aa-other', 'it-sku'],
        },
        {
          locationId: locB.id,
          locationCode: locB.code,
          locationName: null,
          isActive: true,
          skuCount: 0,
          quantity: 0,
          skuNames: [],
        },
        {
          locationId: defectOnly.id,
          locationCode: defectOnly.code,
          locationName: null,
          isActive: true,
          skuCount: 1,
          quantity: 3,
          skuNames: ['it-sku'],
        },
        {
          locationId: retiredFull.id,
          locationCode: retiredFull.code,
          locationName: null,
          isActive: false,
          skuCount: 1,
          quantity: 4,
          skuNames: ['aa-other'],
        },
      ]);
    });
  });
});

describeIfDb('getLocationHistory (DB integration, rollback-only)', () => {
  it('그 선반에 들어오고 나간 확정 변동을 최근 것부터, 들어옴은 +·나감은 - 로 주고 되돌린 변동은 표시와 함께 남긴다', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku, locA, locB } = await seedEntities(tx);
      const at = (m: number) => new Date(Date.UTC(2026, 11, 14, 0, m));
      const [putaway] = await tx
        .insert(wmsTables.stockEvents)
        .values({
          skuId: sku.id,
          toWarehouseId: warehouse.id,
          toLocationId: locA.id,
          toState: 'ON_HAND',
          transitionType: 'RECEIVE',
          quantity: 5,
          occurredAt: at(1),
        })
        .returning();
      await tx.insert(wmsTables.stockEvents).values([
        {
          skuId: sku.id,
          fromWarehouseId: warehouse.id,
          fromLocationId: locA.id,
          fromState: 'ON_HAND',
          toWarehouseId: warehouse.id,
          toLocationId: locB.id,
          toState: 'ON_HAND',
          transitionType: 'MOVE',
          quantity: 2,
          occurredAt: at(2),
        },
        {
          skuId: sku.id,
          fromWarehouseId: warehouse.id,
          fromLocationId: locB.id,
          fromState: 'ON_HAND',
          transitionType: 'SHIP',
          quantity: 1,
          occurredAt: at(3),
        },
        {
          skuId: sku.id,
          fromWarehouseId: warehouse.id,
          fromLocationId: locA.id,
          fromState: 'ON_HAND',
          transitionType: 'ADJUST_DOWN',
          quantity: 5,
          occurredAt: at(4),
          reversalOfEventId: putaway.id,
        },
        {
          skuId: sku.id,
          toWarehouseId: warehouse.id,
          toLocationId: locA.id,
          toState: 'ON_HAND',
          transitionType: 'RECEIVE',
          quantity: 9,
          occurredAt: at(5),
          eventStatus: 'VOIDED',
        },
      ]);

      const result = await reader.getLocationHistory(locA.id, 20, tx);

      expect(result.locationId).toBe(locA.id);
      expect(result.items.map((i) => [i.transitionType, i.quantity, i.reversal, i.skuName])).toEqual([
        ['ADJUST_DOWN', -5, true, 'it-sku'],
        ['MOVE', -2, false, 'it-sku'],
        ['RECEIVE', 5, false, 'it-sku'],
      ]);
      expect(result.items[2].occurredAt.toISOString()).toBe(at(1).toISOString());
    });
  });

  it('없는 선반은 NotFoundError 를 던진다', async () => {
    await inRollbackTx(async (tx) => {
      await expect(reader.getLocationHistory(randomUUID(), 20, tx)).rejects.toThrow(NotFoundError);
    });
  });
});
