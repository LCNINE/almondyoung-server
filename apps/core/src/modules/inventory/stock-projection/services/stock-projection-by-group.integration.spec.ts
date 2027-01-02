import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { DbService } from '@app/db';
import { eq } from 'drizzle-orm';
import { wmsSchema, wmsTables, DbTx, fulfillmentStatusEnum } from '../../schema/inventory.schema';
import { StockEventStore } from '../../core/repositories/stock-event.store';
import { StockProjectionReader } from './stock-projection.reader';
import { GetStockSummaryByGroupQueryDto, StockSummaryByGroupResponseDto } from '../dto/stock-summary-by-group.dto';
import {
  productMasters,
  productMasterVariants,
  productMasterVersions,
  productVariantPriceCache,
  productVariants,
} from '../../../catalog/schema/catalog.schema';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

if (process.env.REQUIRE_STOCK_GROUP_DB === '1' && !DATABASE_URL) {
  throw new Error('REQUIRE_STOCK_GROUP_DB=1 requires DATABASE_URL');
}

class Rollback extends Error {}

describeIfDb('stock summary by group (DB integration, rollback-only)', () => {
  let dbService: DbService<typeof wmsSchema>;
  let reader: StockProjectionReader;

  beforeAll(async () => {
    if (!DATABASE_URL) return;

    dbService = new DbService({ connectionString: DATABASE_URL }, wmsSchema);
    const module = await Test.createTestingModule({
      providers: [
        StockProjectionReader,
        { provide: DbService, useValue: dbService },
        { provide: StockEventStore, useValue: {} },
      ],
    }).compile();

    reader = module.get(StockProjectionReader);
  });

  afterAll(async () => {
    await dbService?.onApplicationShutdown();
  });

  function listGroups(query: GetStockSummaryByGroupQueryDto, tx: DbTx, includeCost = true) {
    return reader.listStockSummariesByGroup(query, { includeCost }, tx);
  }

  async function inRollbackTx(fn: (tx: DbTx) => Promise<void>) {
    await expect(
      dbService.run(async (tx) => {
        await fn(tx);
        throw new Rollback();
      }),
    ).rejects.toThrow(Rollback);
  }

  async function seed(tx: DbTx) {
    const [warehouse] = await tx
      .insert(wmsTables.warehouses)
      .values({ name: `group-test-${randomUUID()}` })
      .returning();
    const [otherWarehouse] = await tx
      .insert(wmsTables.warehouses)
      .values({ name: `group-other-${randomUUID()}` })
      .returning();
    const [location] = await tx
      .insert(wmsTables.locations)
      .values({ warehouseId: warehouse.id, code: 'A', locationType: 'zone' })
      .returning();
    const [holder] = await tx
      .insert(wmsTables.holders)
      .values({ name: `group-holder-${randomUUID()}` })
      .returning();
    const [group] = await tx.insert(wmsTables.skuGroups).values({ name: 'Z product', code: randomUUID() }).returning();
    const [demand, sibling, empty, standalone] = await tx
      .insert(wmsTables.skus)
      .values([
        { name: 'A demand', code: randomUUID(), holderId: holder.id, groupId: group.id },
        { name: 'B sibling', code: randomUUID(), holderId: holder.id, groupId: group.id },
        { name: 'C unused', code: randomUUID(), holderId: holder.id, groupId: group.id },
        { name: 'A standalone', code: randomUUID(), holderId: holder.id },
      ])
      .returning();

    await tx.insert(wmsTables.stockLedgers).values([
      { skuId: sibling.id, warehouseId: warehouse.id, locationId: location.id, stockState: 'ON_HAND', qty: 2 },
      { skuId: sibling.id, warehouseId: warehouse.id, locationId: location.id, stockState: 'DEFECTIVE', qty: 1 },
      { skuId: sibling.id, warehouseId: warehouse.id, locationId: location.id, stockState: 'IN_TRANSFER', qty: 3 },
      { skuId: sibling.id, warehouseId: warehouse.id, locationId: location.id, stockState: 'RETURNED', qty: 4 },
    ]);
    await tx.insert(wmsTables.skuShelfPositions).values({ skuId: sibling.id, positionCode: 'A-02' });
    await tx.insert(wmsTables.replenishmentSkuOverrides).values({ skuId: sibling.id, safetyStock: 3 });

    return { warehouse, otherWarehouse, group, demand, sibling, empty, standalone };
  }

  async function demandFor(
    tx: DbTx,
    skuId: string,
    warehouseId: string,
    status: (typeof fulfillmentStatusEnum.enumValues)[number] = 'created',
    item: Partial<
      Pick<typeof wmsTables.fulfillmentOrderItems.$inferInsert, 'qty' | 'shippedQty' | 'canceledQty' | 'status'>
    > = {},
  ) {
    const [fo] = await tx.insert(wmsTables.fulfillmentOrders).values({ warehouseId, status }).returning();

    await tx.insert(wmsTables.fulfillmentOrderItems).values({ fulfillmentOrderId: fo.id, skuId, qty: 10, ...item });
  }

  it('sums FOI demand by warehouse without reservations and excludes terminal FOs and canceled items', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, otherWarehouse, demand } = await seed(tx);

      const openStatuses: (typeof fulfillmentStatusEnum.enumValues)[number][] = [
        'created',
        'partially_reserved',
        'ready',
        'processing',
        'partially_shipped',
        'recovery_required',
      ];

      for (const status of openStatuses) {
        await demandFor(tx, demand.id, warehouse.id, status, { qty: 10, shippedQty: 3, canceledQty: 2 });
      }
      await demandFor(tx, demand.id, warehouse.id, 'shipped');
      await demandFor(tx, demand.id, warehouse.id, 'completed');
      await demandFor(tx, demand.id, warehouse.id, 'canceled');
      await demandFor(tx, demand.id, warehouse.id, 'created', { status: 'canceled' });
      await demandFor(tx, demand.id, warehouse.id, 'created', { qty: 5, shippedQty: 3, canceledQty: 2 });
      await demandFor(tx, demand.id, otherWarehouse.id, 'created', { qty: 7 });

      const result = await listGroups({ warehouseId: warehouse.id, queue: ['unshipped'] }, tx);

      expect(result.total).toBe(1);
      expect(result.data[0].skus[0]).toMatchObject({
        skuId: demand.id,
        currentQuantity: 0,
        unshippedQuantity: 30,
        shortageQuantity: 30,
      });
      expect(result.data[0].skus).toHaveLength(2);

      const other = await listGroups({ warehouseId: otherWarehouse.id }, tx);

      expect(other.data[0].skus).toHaveLength(1);
      expect(other.data[0].skus[0].unshippedQuantity).toBe(7);
    });
  });

  it('paginates groups and keeps sibling rows, shelf text and physical stock states', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, group, demand, sibling, standalone } = await seed(tx);

      await demandFor(tx, demand.id, warehouse.id, 'created', { qty: 12 });
      await demandFor(tx, standalone.id, warehouse.id, 'created', { qty: 1 });

      const first = await listGroups({ warehouseId: warehouse.id, limit: 1 }, tx);
      const second = await listGroups({ warehouseId: warehouse.id, page: 2, limit: 1 }, tx);
      const pastEnd = await listGroups({ warehouseId: warehouse.id, page: 3, limit: 1 }, tx);

      expect(first).toMatchObject({ total: 2, page: 1, limit: 1 });
      expect(first.data[0].groupId).toBe(group.id);
      expect(first.data[0].skus.map((sku) => sku.skuId)).toEqual([demand.id, sibling.id]);
      expect(first.data[0].skus[1]).toMatchObject({
        shelfPosition: 'A-02',
        currentQuantity: 10,
        safetyStock: 3,
        belowSafetyStock: true,
      });
      expect(second.data[0]).toMatchObject({ groupId: null, groupName: standalone.name, groupCode: null });
      expect(pastEnd).toMatchObject({ data: [], total: 2 });
    });
  });

  it('applies every queue to the group while retaining nonmatching siblings', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, group, demand } = await seed(tx);

      await demandFor(tx, demand.id, warehouse.id);

      const queues: NonNullable<GetStockSummaryByGroupQueryDto['queue']>[number][] = [
        'unshipped',
        'shortage',
        'below_safety_stock',
        'out_of_stock',
      ];

      for (const queue of queues) {
        const result = await listGroups({ warehouseId: warehouse.id, queue: [queue] }, tx);

        expect(result.data[0].groupId).toBe(group.id);
        expect(result.data[0].skus).toHaveLength(2);
      }

      // 부족 = 미발송이 정상 재고보다 많은 옵션 — 이 시드의 수요 SKU 는 재고 0 에 미발송이 있다.
      const shortage = await listGroups({ warehouseId: warehouse.id, queue: ['shortage'] }, tx);

      expect(shortage.total).toBe(1);
      expect(shortage.data[0].skus).toHaveLength(2);
      expect(shortage.summary.shortageOptions).toBeGreaterThan(0);

      // 여러 큐는 한 옵션이 모두 해당해야 한다 — 수요 SKU 는 미발송이면서 부족하다.
      const both = await listGroups({ warehouseId: warehouse.id, queue: ['unshipped', 'shortage'] }, tx);

      expect(both.data.map((g) => g.groupId)).toContain(group.id);

      // 미발송은 수요 SKU, 안정재고 미만은 형제 SKU 라 둘 다 해당하는 옵션이 없다.
      const split = await listGroups({ warehouseId: warehouse.id, queue: ['unshipped', 'below_safety_stock'] }, tx);

      expect(split.data.map((g) => g.groupId)).not.toContain(group.id);
    });
  });

  it('matches SKU name/code and supplier without dropping siblings or multiplying quantities', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, demand } = await seed(tx);
      const [supplier, anotherSupplier] = await tx
        .insert(wmsTables.suppliers)
        .values([{ name: randomUUID() }, { name: randomUUID() }])
        .returning();

      await demandFor(tx, demand.id, warehouse.id);
      await tx.insert(wmsTables.skuSuppliers).values([
        { skuId: demand.id, supplierId: supplier.id },
        { skuId: demand.id, supplierId: anotherSupplier.id },
      ]);

      for (const search of [`  ${demand.code}  `, 'a DEMAND']) {
        const result = await listGroups({ warehouseId: warehouse.id, supplierId: supplier.id, search }, tx);

        expect(result.total).toBe(1);
        expect(result.data[0].skus).toHaveLength(2);
        expect(result.data[0].skus[0].unshippedQuantity).toBe(10);
      }

      expect(await listGroups({ warehouseId: warehouse.id, supplierId: randomUUID() }, tx)).toMatchObject({
        data: [],
        total: 0,
      });
    });
  });

  it('matches active, undeleted product names through all matching links', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, demand } = await seed(tx);
      const [master] = await tx.insert(productMasters).values({}).returning();
      const [variant] = await tx.insert(productVariants).values({}).returning();
      const [version] = await tx
        .insert(productMasterVersions)
        .values({ masterId: master.id, name: 'Unique catalog title', status: 'active' })
        .returning();
      const [matching] = await tx
        .insert(wmsTables.productMatchings)
        .values({ masterId: master.id, variantId: variant.id })
        .returning();

      await tx
        .insert(productMasterVariants)
        .values({ masterId: master.id, variantId: variant.id, versionId: version.id });
      await tx.insert(wmsTables.productVariantSkuLinks).values({ productMatchingId: matching.id, skuId: demand.id });
      await demandFor(tx, demand.id, warehouse.id);

      const query = { warehouseId: warehouse.id, search: 'catalog TITLE' };
      const active = await listGroups(query, tx);

      expect(active.total).toBe(1);
      expect(active.data[0].skus).toHaveLength(2);

      await tx
        .update(productMasterVersions)
        .set({ status: 'inactive' })
        .where(eq(productMasterVersions.id, version.id));
      expect(await listGroups(query, tx)).toMatchObject({ data: [], total: 0 });

      await tx
        .update(productMasterVersions)
        .set({ status: 'active', deletedAt: new Date() })
        .where(eq(productMasterVersions.id, version.id));
      expect(await listGroups(query, tx)).toMatchObject({ data: [], total: 0 });
    });
  });

  it('breaks shortage ties by maximum unshipped, then group name', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, group, sibling, standalone } = await seed(tx);

      await demandFor(tx, sibling.id, warehouse.id, 'created', { qty: 15 });
      await demandFor(tx, standalone.id, warehouse.id, 'created', { qty: 5 });

      const first = await listGroups({ warehouseId: warehouse.id, limit: 1 }, tx);

      expect(first.data[0].groupId).toBe(group.id);

      await tx
        .update(wmsTables.fulfillmentOrderItems)
        .set({ qty: 0 })
        .where(eq(wmsTables.fulfillmentOrderItems.skuId, sibling.id));
      await tx
        .update(wmsTables.fulfillmentOrderItems)
        .set({ qty: 0 })
        .where(eq(wmsTables.fulfillmentOrderItems.skuId, standalone.id));
      const [location] = await tx
        .insert(wmsTables.locations)
        .values({ warehouseId: warehouse.id, code: 'B', locationType: 'zone' })
        .returning();

      await tx.insert(wmsTables.stockLedgers).values({
        skuId: standalone.id,
        warehouseId: warehouse.id,
        locationId: location.id,
        stockState: 'ON_HAND',
        qty: 1,
      });

      const tied = await listGroups({ warehouseId: warehouse.id, limit: 1 }, tx);

      expect(tied.data[0].groupName).toBe('A standalone');
    });
  });

  it('drops direct-ship demand and keeps an option that ran out in this warehouse', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, empty, standalone } = await seed(tx);
      const [location] = await tx
        .select()
        .from(wmsTables.locations)
        .where(eq(wmsTables.locations.warehouseId, warehouse.id));

      await tx.update(wmsTables.skus).set({ stockType: 'drop_shipped' }).where(eq(wmsTables.skus.id, standalone.id));
      await demandFor(tx, standalone.id, warehouse.id);
      await tx
        .insert(wmsTables.stockLedgers)
        .values({ skuId: empty.id, warehouseId: warehouse.id, locationId: location.id, stockState: 'ON_HAND', qty: 0 });

      const all = await listGroups({ warehouseId: warehouse.id }, tx);
      const rows = all.data.flatMap((group) => group.skus);

      expect(rows.find((row) => row.skuId === standalone.id)?.unshippedQuantity ?? 0).toBe(0);
      expect(rows.find((row) => row.skuId === empty.id)).toMatchObject({ onHandQuantity: 0, availableQuantity: 0 });

      const outOfStock = await listGroups({ warehouseId: warehouse.id, queue: ['out_of_stock'] }, tx);

      expect(outOfStock.data.flatMap((group) => group.skus).map((row) => row.skuId)).toContain(empty.id);
      expect(outOfStock.summary.emptyOptions).toBeGreaterThan(0);
    });
  });

  it('leaves out deleted options even when a zero ledger row remains', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, empty, sibling } = await seed(tx);
      const [location] = await tx
        .select()
        .from(wmsTables.locations)
        .where(eq(wmsTables.locations.warehouseId, warehouse.id));

      await tx
        .insert(wmsTables.stockLedgers)
        .values({ skuId: empty.id, warehouseId: warehouse.id, locationId: location.id, stockState: 'ON_HAND', qty: 0 });
      await tx
        .update(wmsTables.skus)
        .set({ isDeleted: true, deletedAt: new Date() })
        .where(eq(wmsTables.skus.id, empty.id));

      const all = await listGroups({ warehouseId: warehouse.id }, tx);
      const ids = all.data.flatMap((group) => group.skus).map((row) => row.skuId);

      expect(ids).toContain(sibling.id);
      expect(ids).not.toContain(empty.id);
    });
  });

  it('matches barcode exactly and location/supplier by substring', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, group, demand, standalone } = await seed(tx);
      const [supplier] = await tx.insert(wmsTables.suppliers).values({ name: '미곤유통' }).returning();

      await demandFor(tx, demand.id, warehouse.id);
      await demandFor(tx, standalone.id, warehouse.id);
      await tx.insert(wmsTables.skuBarcodes).values({ skuId: demand.id, barcode: '880123' });
      await tx.insert(wmsTables.skuShelfPositions).values({ skuId: standalone.id, positionCode: 'P-11-02' });
      await tx.insert(wmsTables.skuSuppliers).values({ skuId: standalone.id, supplierId: supplier.id });

      const exact = await listGroups({ warehouseId: warehouse.id, searchBy: 'barcode', search: '880123' }, tx);

      expect(exact.total).toBe(1);
      expect(exact.data[0].groupId).toBe(group.id);
      expect(exact.data[0].skus).toHaveLength(2);
      expect(await listGroups({ warehouseId: warehouse.id, searchBy: 'barcode', search: '8801' }, tx)).toMatchObject({
        data: [],
        total: 0,
      });

      const byCode = await listGroups({ warehouseId: warehouse.id, searchBy: 'barcode', search: standalone.code }, tx);

      expect(byCode.data.map((g) => g.groupName)).toEqual(['A standalone']);

      const byLocation = await listGroups({ warehouseId: warehouse.id, searchBy: 'location', search: '11-0' }, tx);

      expect(byLocation.data.map((g) => g.groupName)).toEqual(['A standalone']);

      const bySupplier = await listGroups({ warehouseId: warehouse.id, searchBy: 'supplier', search: '미곤' }, tx);

      expect(bySupplier.data.map((g) => g.groupName)).toEqual(['A standalone']);

      const byName = await listGroups({ warehouseId: warehouse.id, searchBy: 'name', search: demand.code }, tx);

      expect(byName.total).toBe(0);
    });
  });

  it('ANDs the second keyword and ignores it when blank', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, demand, standalone } = await seed(tx);

      await demandFor(tx, demand.id, warehouse.id);
      await demandFor(tx, standalone.id, warehouse.id);

      const both = await listGroups({ warehouseId: warehouse.id, search: 'stand', search2: 'alone' }, tx);

      expect(both.data.map((g) => g.groupName)).toEqual(['A standalone']);
      expect(await listGroups({ warehouseId: warehouse.id, search: 'stand', search2: 'demand' }, tx)).toMatchObject({
        data: [],
        total: 0,
      });

      const onlyFirst = await listGroups({ warehouseId: warehouse.id, search: 'A demand' }, tx);
      const blankSecond = await listGroups({ warehouseId: warehouse.id, search: 'A demand', search2: '' }, tx);

      expect(onlyFirst.total).toBe(1);
      expect(blankSecond.total).toBe(onlyFirst.total);
    });
  });

  it('ANDs the two keywords per group, across sibling options', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse } = await seed(tx);
      const [location] = await tx
        .insert(wmsTables.locations)
        .values({ warehouseId: warehouse.id, code: `KW-${randomUUID()}`, locationType: 'zone' })
        .returning();
      const [holder] = await tx
        .insert(wmsTables.holders)
        .values({ name: `keyword-holder-${randomUUID()}` })
        .returning();
      const [group] = await tx
        .insert(wmsTables.skuGroups)
        .values({ name: 'Keyword shirt', code: randomUUID() })
        .returning();
      const [red, blue] = await tx
        .insert(wmsTables.skus)
        .values([
          { name: '레드 S', code: randomUUID(), holderId: holder.id, groupId: group.id },
          { name: '블루 M', code: randomUUID(), holderId: holder.id, groupId: group.id },
        ])
        .returning();

      await tx.insert(wmsTables.stockLedgers).values([
        { skuId: red.id, warehouseId: warehouse.id, locationId: location.id, stockState: 'ON_HAND', qty: 1 },
        { skuId: blue.id, warehouseId: warehouse.id, locationId: location.id, stockState: 'ON_HAND', qty: 1 },
      ]);

      const across = await listGroups({ warehouseId: warehouse.id, search: '레드', search2: '블루' }, tx);

      expect(across.total).toBe(1);
      expect(across.data[0].groupId).toBe(group.id);
      expect(across.data[0].skus.map((sku) => sku.skuId).sort()).toEqual([red.id, blue.id].sort());
      expect(await listGroups({ warehouseId: warehouse.id, search: '레드', search2: '그린' }, tx)).toMatchObject({
        data: [],
        total: 0,
      });
    });
  });

  async function seedOptions(tx: DbTx, warehouseId: string, blueOnHand: number) {
    const [location] = await tx
      .insert(wmsTables.locations)
      .values({ warehouseId, code: `OPT-${randomUUID()}`, locationType: 'zone' })
      .returning();
    const [holder] = await tx
      .insert(wmsTables.holders)
      .values({ name: `option-holder-${randomUUID()}` })
      .returning();
    const [group] = await tx
      .insert(wmsTables.skuGroups)
      .values({ name: 'Option shirt', code: randomUUID() })
      .returning();
    const [redS, redM, blueS] = await tx
      .insert(wmsTables.skus)
      .values([
        { name: '레드 S', code: randomUUID(), holderId: holder.id, groupId: group.id },
        { name: '레드 M', code: randomUUID(), holderId: holder.id, groupId: group.id },
        { name: '블루 S', code: randomUUID(), holderId: holder.id, groupId: group.id },
      ])
      .returning();

    await tx.insert(wmsTables.stockLedgers).values([
      { skuId: redS.id, warehouseId, locationId: location.id, stockState: 'ON_HAND', qty: 5 },
      { skuId: redM.id, warehouseId, locationId: location.id, stockState: 'ON_HAND', qty: 5 },
      { skuId: blueS.id, warehouseId, locationId: location.id, stockState: 'ON_HAND', qty: blueOnHand },
    ]);

    return { group, redS, redM, blueS };
  }

  it('narrows option rows by option search and ANDs two option keywords', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse } = await seed(tx);
      const { group, redS } = await seedOptions(tx, warehouse.id, 5);

      const result = await listGroups({ warehouseId: warehouse.id, optionSearch: '레드', optionSearch2: 'S' }, tx);

      expect(result.total).toBe(1);
      expect(result.data[0].groupId).toBe(group.id);
      expect(result.data[0].skus.map((sku) => sku.skuId)).toEqual([redS.id]);

      const red = await listGroups({ warehouseId: warehouse.id, optionSearch: '레드' }, tx);

      expect(red.data[0].skus).toHaveLength(2);
    });
  });

  it('judges queues on the rows left by option search', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse } = await seed(tx);
      const { group } = await seedOptions(tx, warehouse.id, 0);

      const unfiltered = await listGroups({ warehouseId: warehouse.id, queue: ['out_of_stock'] }, tx);

      expect(unfiltered.data.map((g) => g.groupId)).toContain(group.id);

      const red = await listGroups({ warehouseId: warehouse.id, optionSearch: '레드', queue: ['out_of_stock'] }, tx);

      expect(red.total).toBe(0);
      expect(red.summary.emptyOptions).toBe(0);
    });
  });
  async function seedWarehouse(tx: DbTx) {
    const [warehouse] = await tx
      .insert(wmsTables.warehouses)
      .values({ name: `extended-${randomUUID()}` })
      .returning();
    const [location] = await tx
      .insert(wmsTables.locations)
      .values({ warehouseId: warehouse.id, code: `EXT-${randomUUID()}`, locationType: 'zone' })
      .returning();
    const [holder] = await tx
      .insert(wmsTables.holders)
      .values({ name: `extended-holder-${randomUUID()}` })
      .returning();

    async function sku(name: string, onHand: number, extra: { groupId?: string; createdAt?: Date } = {}) {
      const [row] = await tx
        .insert(wmsTables.skus)
        .values({ name, code: randomUUID(), holderId: holder.id, ...extra })
        .returning();

      await tx.insert(wmsTables.stockLedgers).values({
        skuId: row.id,
        warehouseId: warehouse.id,
        locationId: location.id,
        stockState: 'ON_HAND',
        qty: onHand,
      });

      return row;
    }

    async function group(name: string) {
      const [row] = await tx.insert(wmsTables.skuGroups).values({ name, code: randomUUID() }).returning();

      return row;
    }

    return { warehouse, sku, group };
  }

  async function linkProduct(
    tx: DbTx,
    skuId: string,
    product: {
      status?: 'active' | 'inactive';
      restockDate?: string;
      supplyPrice?: number;
      basePrice?: number;
      quantity?: number;
      alsoSkuId?: string;
      createdAt?: Date;
      deletedAt?: Date;
    } = {},
  ) {
    const [master] = await tx
      .insert(productMasters)
      .values({ createdAt: product.createdAt, deletedAt: product.deletedAt })
      .returning();
    const [variant] = await tx.insert(productVariants).values({}).returning();
    const [version] = await tx
      .insert(productMasterVersions)
      .values({
        masterId: master.id,
        name: `product-${randomUUID()}`,
        status: product.status ?? 'active',
        supplyPrice: product.supplyPrice,
      })
      .returning();
    const [matching] = await tx
      .insert(wmsTables.productMatchings)
      .values({ masterId: master.id, variantId: variant.id })
      .returning();

    await tx
      .insert(productMasterVariants)
      .values({ masterId: master.id, variantId: variant.id, versionId: version.id });
    await tx
      .insert(wmsTables.productVariantSkuLinks)
      .values({ productMatchingId: matching.id, skuId, quantity: product.quantity });

    if (product.alsoSkuId) {
      await tx
        .insert(wmsTables.productVariantSkuLinks)
        .values({ productMatchingId: matching.id, skuId: product.alsoSkuId });
    }

    if (product.basePrice !== undefined) {
      await tx.insert(productVariantPriceCache).values({
        versionId: version.id,
        variantId: variant.id,
        basePrice: product.basePrice,
        membershipPrice: product.basePrice - 1,
      });
    }

    if (product.restockDate) {
      await tx
        .insert(wmsTables.salesVariantPolicies)
        .values({ variantId: variant.id, restockDate: product.restockDate });
    }

    return variant.id;
  }

  it('applies the four new display queues', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku } = await seedWarehouse(tx);
      const plenty = await sku('Q plenty', 3);
      const minus = await sku('Q minus', 1);

      await sku('Q zero', 0);
      await tx.insert(wmsTables.replenishmentSkuOverrides).values([
        { skuId: plenty.id, safetyStock: 0 },
        { skuId: minus.id, safetyStock: 5 },
      ]);
      await demandFor(tx, minus.id, warehouse.id, 'created', { qty: 3 });

      const names = async (queue: NonNullable<GetStockSummaryByGroupQueryDto['queue']>) =>
        (await listGroups({ warehouseId: warehouse.id, queue }, tx)).data.map((g) => g.groupName).sort();

      expect(await names(['in_stock'])).toEqual(['Q minus', 'Q plenty']);
      expect(await names(['has_safety_stock'])).toEqual(['Q minus']);
      expect(await names(['negative'])).toEqual(['Q minus']);
      expect(await names(['no_unshipped'])).toEqual(['Q plenty', 'Q zero']);
      expect(await names(['negative', 'no_unshipped'])).toEqual([]);
      expect(await names(['in_stock', 'no_unshipped'])).toEqual(['Q plenty']);
    });
  });

  it('filters by sale status and sold-out state', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku, group } = await seedWarehouse(tx);
      const selling = await group('S selling');
      const partial = await group('S partial');
      const gone = await group('S gone');
      const sellingA = await sku('S selling A', 5, { groupId: selling.id });

      await sku('S selling B', 5, { groupId: selling.id });
      const partialA = await sku('S partial A', 0, { groupId: partial.id });

      await sku('S partial B', 5, { groupId: partial.id });
      await sku('S gone A', 0, { groupId: gone.id });
      const goneB = await sku('S gone B', 3, { groupId: gone.id });

      await demandFor(tx, goneB.id, warehouse.id, 'created', { qty: 3 });
      await linkProduct(tx, sellingA.id);
      await linkProduct(tx, partialA.id, { status: 'inactive' });

      const names = async (filter: Partial<GetStockSummaryByGroupQueryDto>) =>
        (await listGroups({ warehouseId: warehouse.id, ...filter }, tx)).data.map((g) => g.groupName).sort();

      expect(await names({ saleStatus: 'on_sale' })).toEqual(['S selling']);
      expect(await names({ saleStatus: 'not_on_sale' })).toEqual(['S gone', 'S partial']);
      expect(await names({ soldOut: 'none' })).toEqual(['S selling']);
      expect(await names({ soldOut: 'partial' })).toEqual(['S partial']);
      expect(await names({ soldOut: 'all' })).toEqual(['S gone']);

      const all = await listGroups({ warehouseId: warehouse.id, soldOut: 'all' }, tx);

      expect(all.total).toBe(1);
      expect(all.data[0].skus).toHaveLength(2);
      expect(all.summary.emptyOptions).toBe(2);
    });
  });

  it('includes the whole end day for date ranges', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku } = await seedWarehouse(tx);
      const lateNight = await sku('D late night', 1, { createdAt: new Date('2026-12-17T14:59:00Z') });
      const nextDay = await sku('D next day', 1, { createdAt: new Date('2026-12-17T15:00:00Z') });

      await linkProduct(tx, lateNight.id, { restockDate: '2026-12-20' });
      await linkProduct(tx, nextDay.id, { restockDate: '2026-12-21' });

      const names = async (filter: Partial<GetStockSummaryByGroupQueryDto>) =>
        (await listGroups({ warehouseId: warehouse.id, ...filter }, tx)).data.map((g) => g.groupName).sort();

      expect(await names({ registeredTo: '2026-12-17' })).toEqual(['D late night']);
      expect(await names({ registeredFrom: '2026-12-18' })).toEqual(['D next day']);
      expect(await names({ registeredFrom: '2026-12-17', registeredTo: '2026-12-18' })).toEqual([
        'D late night',
        'D next day',
      ]);
      expect(await names({ restockFrom: '2026-12-20', restockTo: '2026-12-20' })).toEqual(['D late night']);
      expect(await names({ restockFrom: '2026-12-21' })).toEqual(['D next day']);
    });
  });

  async function purchaseOrder(
    tx: DbTx,
    skuId: string,
    warehouseId: string,
    line: { orderedQty: number; receivedQty?: number; expectedArrival?: string; type?: 'domestic' | 'foreign' },
  ) {
    const { type = 'domestic', ...quantities } = line;
    const [order] = await tx
      .insert(wmsTables.purchaseOrders)
      .values({ type, sourceWarehouseId: warehouseId, destinationWarehouseId: warehouseId })
      .returning();

    await tx
      .insert(wmsTables.purchaseOrderLines)
      .values({ poId: order.id, skuId, quantity: line.orderedQty, status: 'ordered', ...quantities });
  }

  async function inboundShipment(
    tx: DbTx,
    skuId: string,
    warehouseId: string,
    line: { expectedQty: number; countedQty?: number; expectedArrival?: string },
  ) {
    const [shipment] = await tx
      .insert(wmsTables.inboundShipments)
      .values({
        warehouseId,
        status: 'receiving',
        name: `shipment-${randomUUID()}`,
        expectedArrival: line.expectedArrival,
      })
      .returning();
    const [openBox, receivedBox] = await tx
      .insert(wmsTables.inboundShipmentBoxes)
      .values([
        { shipmentId: shipment.id, label: 'L1', sortKey: 1, origin: 'list' },
        { shipmentId: shipment.id, label: 'L2', sortKey: 2, origin: 'list', status: 'received' },
      ])
      .returning();
    const [shipmentLine] = await tx
      .insert(wmsTables.inboundShipmentLines)
      .values({ shipmentId: shipment.id, rowNumber: 1, raw: {}, kind: 'sku', skuId, expectedQty: line.expectedQty })
      .returning();

    await tx.insert(wmsTables.inboundShipmentLineBoxes).values([
      { lineId: shipmentLine.id, boxId: openBox.id },
      { lineId: shipmentLine.id, boxId: receivedBox.id },
    ]);

    if (line.countedQty) {
      await tx
        .insert(wmsTables.inboundShipmentBoxCounts)
        .values({ boxId: receivedBox.id, lineId: shipmentLine.id, skuId, countedQty: line.countedQty });
    }
  }

  it('carries the incoming date and remaining quantity of this warehouse even while stock remains', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku } = await seedWarehouse(tx);
      const { warehouse: otherWarehouse } = await seedWarehouse(tx);
      const ordered = await sku('I ordered', 5);
      const shipped = await sku('I shipped', 5);
      const both = await sku('I both', 5);
      const elsewhere = await sku('I elsewhere', 5);
      const manual = await sku('I manual', 5);
      const foreign = await sku('I foreign', 5);

      await purchaseOrder(tx, ordered.id, warehouse.id, {
        orderedQty: 500,
        receivedQty: 200,
        expectedArrival: '2099-12-24',
      });
      await purchaseOrder(tx, ordered.id, otherWarehouse.id, { orderedQty: 70, expectedArrival: '2099-12-01' });
      await inboundShipment(tx, shipped.id, warehouse.id, {
        expectedQty: 200,
        countedQty: 50,
        expectedArrival: '2099-12-28',
      });
      await inboundShipment(tx, shipped.id, otherWarehouse.id, { expectedQty: 30, expectedArrival: '2099-12-02' });
      await purchaseOrder(tx, both.id, warehouse.id, { orderedQty: 100 });
      await inboundShipment(tx, both.id, warehouse.id, { expectedQty: 200, expectedArrival: '2099-12-28' });
      await purchaseOrder(tx, elsewhere.id, otherWarehouse.id, { orderedQty: 70, expectedArrival: '2099-12-01' });
      await linkProduct(tx, manual.id, { restockDate: '2099-12-30' });
      await linkProduct(tx, manual.id, { restockDate: '2099-12-31' });
      await purchaseOrder(tx, manual.id, warehouse.id, { orderedQty: 10, expectedArrival: '2099-12-24' });
      await purchaseOrder(tx, foreign.id, warehouse.id, {
        orderedQty: 10,
        expectedArrival: '2099-12-24',
        type: 'foreign',
      });

      const result = await listGroups({ warehouseId: warehouse.id }, tx);
      const incoming = Object.fromEntries(
        result.data
          .flatMap((group) => group.skus)
          .map((row) => [row.skuName, [row.incomingDate, row.incomingApproximate, row.incomingQuantity]]),
      );

      expect(incoming).toEqual({
        'I ordered': ['2099-12-24', false, 300],
        'I shipped': ['2099-12-28', true, 150],
        'I both': ['2099-12-28', true, 300],
        'I elsewhere': [null, false, 0],
        'I manual': ['2099-12-30', false, 10],
        'I foreign': ['2099-12-24', true, 10],
      });

      const other = await listGroups({ warehouseId: otherWarehouse.id, search: ordered.code }, tx);

      expect(other.data[0].skus[0]).toMatchObject({ incomingDate: '2099-12-01', incomingQuantity: 70 });
    });
  }, 30_000);

  it('finds arrivals of this warehouse by incoming date', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku } = await seedWarehouse(tx);
      const { warehouse: otherWarehouse } = await seedWarehouse(tx);
      const ordered = await sku('F ordered', 1);
      const shipped = await sku('F shipped', 1);
      const elsewhere = await sku('F elsewhere', 1);
      const received = await sku('F received', 1);
      const later = await sku('F later', 1);
      const undated = await sku('F undated', 1);

      await purchaseOrder(tx, ordered.id, warehouse.id, { orderedQty: 5, expectedArrival: '2026-12-24' });
      await inboundShipment(tx, shipped.id, warehouse.id, { expectedQty: 5, expectedArrival: '2026-12-24' });
      await purchaseOrder(tx, elsewhere.id, otherWarehouse.id, { orderedQty: 5, expectedArrival: '2026-12-24' });
      await purchaseOrder(tx, received.id, warehouse.id, {
        orderedQty: 5,
        receivedQty: 5,
        expectedArrival: '2026-12-24',
      });
      await purchaseOrder(tx, later.id, warehouse.id, { orderedQty: 5, expectedArrival: '2026-12-25' });
      await purchaseOrder(tx, undated.id, warehouse.id, { orderedQty: 5 });

      const names = async (filter: Partial<GetStockSummaryByGroupQueryDto>) =>
        (await listGroups({ warehouseId: warehouse.id, ...filter }, tx)).data.map((g) => g.groupName).sort();

      expect(await names({ restockFrom: '2026-12-24', restockTo: '2026-12-24' })).toEqual(['F ordered', 'F shipped']);
      expect(await names({ restockFrom: '2026-12-25' })).toEqual(['F later']);
    });
  }, 30_000);

  it('sorts groups by each key without duplicates across pages', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku, group } = await seedWarehouse(tx);
      const day = (d: number) => new Date(`2026-01-0${d}T00:00:00Z`);
      const a = await sku('P alpha', 5, { createdAt: day(1) });
      const b = await sku('P bravo', 1, { createdAt: day(3) });
      const c = await sku('P charlie', 3, { createdAt: day(2) });
      const golf = await group('P golf');

      await sku('P golf 1', 2, { groupId: golf.id, createdAt: day(5) });
      await sku('P golf 2', 2, { groupId: golf.id, createdAt: day(5) });
      const d = await sku('P tie', 4, { createdAt: day(4) });
      const e = await sku('P tie', 4, { createdAt: day(4) });

      for (const [skuId, code] of [
        [a.id, 'c2'],
        [b.id, 'c3'],
        [c.id, 'c1'],
        [d.id, 'c4'],
        [e.id, 'c5'],
      ]) {
        await tx
          .update(wmsTables.skus)
          .set({ code: `${code}-${randomUUID()}` })
          .where(eq(wmsTables.skus.id, skuId));
      }

      await tx
        .update(wmsTables.skuGroups)
        .set({ code: `c0-${randomUUID()}` })
        .where(eq(wmsTables.skuGroups.id, golf.id));

      const [supplierA, supplierB] = await tx
        .insert(wmsTables.suppliers)
        .values([{ name: `sup-a-${randomUUID()}` }, { name: `sup-b-${randomUUID()}` }])
        .returning();

      await tx.insert(wmsTables.skuSuppliers).values([
        { skuId: b.id, supplierId: supplierA.id },
        { skuId: a.id, supplierId: supplierB.id },
      ]);
      await demandFor(tx, a.id, warehouse.id, 'created', { qty: 1 });
      await demandFor(tx, b.id, warehouse.id, 'created', { qty: 3 });
      await demandFor(tx, c.id, warehouse.id, 'created', { qty: 2 });

      const label = new Map([
        [`sku:${a.id}`, 'A'],
        [`sku:${b.id}`, 'B'],
        [`sku:${c.id}`, 'C'],
        [`group:${golf.id}`, 'G'],
        [`sku:${d.id}`, 'D'],
        [`sku:${e.id}`, 'E'],
      ]);
      const [t1, t2] = [`sku:${d.id}`, `sku:${e.id}`].sort().map((key) => label.get(key));
      const cases: [NonNullable<GetStockSummaryByGroupQueryDto['sort']>, (string | undefined)[]][] = [
        ['name_asc', ['A', 'B', 'C', 'G', t1, t2]],
        ['name_desc', [t1, t2, 'G', 'C', 'B', 'A']],
        ['registered_asc', ['A', 'C', 'B', t1, t2, 'G']],
        ['registered_desc', ['G', t1, t2, 'B', 'C', 'A']],
        ['supplier_asc', ['B', 'A', 'C', 'G', t1, t2]],
        ['code_asc', ['G', 'C', 'A', 'B', 'D', 'E']],
        ['code_desc', ['E', 'D', 'B', 'A', 'C', 'G']],
        ['option_stock_asc', ['B', 'G', 'C', t1, t2, 'A']],
        ['option_stock_desc', ['A', t1, t2, 'C', 'G', 'B']],
        ['product_stock_asc', ['B', 'C', 'G', t1, t2, 'A']],
        ['product_stock_desc', ['A', 'G', t1, t2, 'C', 'B']],
        ['unshipped_asc', ['G', t1, t2, 'A', 'C', 'B']],
        ['unshipped_desc', ['B', 'C', 'A', 'G', t1, t2]],
      ];

      for (const [sort, order] of cases) {
        const keys: string[] = [];

        for (let page = 1; page <= 7; page++) {
          const result = await listGroups({ warehouseId: warehouse.id, sort, page, limit: 1 }, tx);

          keys.push(...result.data.map((g) => (g.groupId ? `group:${g.groupId}` : `sku:${g.skus[0].skuId}`)));
        }

        expect({ sort, order: keys.map((key) => label.get(key)) }).toEqual({ sort, order });
        expect(new Set(keys).size).toBe(6);
      }
    });
  }, 120_000);

  it('sorts Hangul group names in 가나다 order', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku } = await seedWarehouse(tx);
      const names = ['도장', '광파일', '가위'];

      for (const name of names) await sku(name, 1);

      const order = async (sort: 'name_asc' | 'name_desc') =>
        (await listGroups({ warehouseId: warehouse.id, sort }, tx)).data
          .map((g) => g.groupName)
          .filter((name) => names.includes(name));

      expect(await order('name_asc')).toEqual(['가위', '광파일', '도장']);
      expect(await order('name_desc')).toEqual(['도장', '광파일', '가위']);
    });
  }, 30_000);

  it('orders option rows by optionSort', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse } = await seed(tx);
      const { redS, redM, blueS } = await seedOptions(tx, warehouse.id, 9);

      await tx.insert(wmsTables.skuBarcodes).values([
        { skuId: redS.id, barcode: '300' },
        { skuId: redM.id, barcode: '100' },
        { skuId: blueS.id, barcode: '200' },
      ]);

      const order = async (optionSort: NonNullable<GetStockSummaryByGroupQueryDto['optionSort']>) =>
        (await listGroups({ warehouseId: warehouse.id, optionSearch: 'S', optionSort }, tx)).data
          .find((g) => g.groupName === 'Option shirt')
          ?.skus.map((row) => row.skuId);

      expect(await order('name_asc')).toEqual([redS.id, blueS.id]);
      expect(await order('name_desc')).toEqual([blueS.id, redS.id]);
      expect(await order('stock_desc')).toEqual([blueS.id, redS.id]);
      expect(await order('stock_asc')).toEqual([redS.id, blueS.id]);
      expect(await order('barcode_asc')).toEqual([blueS.id, redS.id]);
      expect(await order('barcode_desc')).toEqual([redS.id, blueS.id]);
    });
  }, 30_000);

  it('sums quantity and cost amount over filtered rows', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku } = await seedWarehouse(tx);
      const priced = await sku('T priced', 3);

      await sku('T unpriced', 2);
      await linkProduct(tx, priced.id, { supplyPrice: 1000 });
      await linkProduct(tx, priced.id, { supplyPrice: 400 });
      await linkProduct(tx, priced.id, { supplyPrice: 5000, status: 'inactive' });

      const result = await listGroups({ warehouseId: warehouse.id }, tx);

      expect(result.total).toBe(2);
      expect(result.summary).toMatchObject({ totalQuantity: 5, totalCostAmount: 3000 });

      const narrowed = await listGroups({ warehouseId: warehouse.id, optionSearch: 'unpriced' }, tx);

      expect(narrowed.summary).toMatchObject({ totalQuantity: 2, totalCostAmount: 0 });

      const searched = await listGroups({ warehouseId: warehouse.id, search: 'T priced' }, tx);

      expect(searched.summary).toMatchObject({ totalQuantity: 3, totalCostAmount: 3000 });

      const queued = await listGroups({ warehouseId: warehouse.id, queue: ['negative'] }, tx);

      expect(queued.total).toBe(0);
      expect(queued.summary).toMatchObject({ totalQuantity: 0, totalCostAmount: 0, emptyOptions: 0 });
    });
  });

  it('shows the base price only for products that sell one piece of a single SKU', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku } = await seedWarehouse(tx);
      const single = await sku('R single', 1);
      const bundled = await sku('R bundled', 1);
      const partner = await sku('R partner', 1);
      const pack = await sku('R pack', 1);
      const several = await sku('R several', 1);
      const inactive = await sku('R inactive', 1);
      const mixed = await sku('R mixed', 1);

      await linkProduct(tx, single.id, { basePrice: 1500 });
      await linkProduct(tx, bundled.id, { basePrice: 9000, alsoSkuId: partner.id });
      await linkProduct(tx, pack.id, { basePrice: 8000, quantity: 2 });
      await linkProduct(tx, several.id, { basePrice: 2000, createdAt: new Date('2026-02-01T00:00:00Z') });
      await linkProduct(tx, several.id, { basePrice: 1000, createdAt: new Date('2026-01-01T00:00:00Z') });
      await linkProduct(tx, inactive.id, { basePrice: 700, status: 'inactive' });
      await linkProduct(tx, mixed.id, {
        basePrice: 6000,
        quantity: 3,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      });
      await linkProduct(tx, mixed.id, { basePrice: 2500, createdAt: new Date('2026-02-01T00:00:00Z') });

      const result = await listGroups({ warehouseId: warehouse.id }, tx);
      const prices = new Map(result.data.flatMap((group) => group.skus).map((row) => [row.skuId, row.unitPrice]));

      expect(prices.get(single.id)).toBe(1500);
      expect(prices.get(bundled.id)).toBeNull();
      expect(prices.get(partner.id)).toBeNull();
      expect(prices.get(pack.id)).toBeNull();
      expect(prices.get(several.id)).toBe(1000);
      expect(prices.get(inactive.id)).toBeNull();
      expect(prices.get(mixed.id)).toBe(2500);
    });
  });

  it('matches row costs to the total cost and hides both without the cost permission', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku, group } = await seedWarehouse(tx);
      const grouped = await group('S group');
      const first = await sku('S first', 3, { groupId: grouped.id });
      const second = await sku('S second', 2, { groupId: grouped.id });
      const third = await sku('S third', 4);
      const unpriced = await sku('S unpriced', 5);

      await linkProduct(tx, first.id, { supplyPrice: 1000, basePrice: 1900 });
      await linkProduct(tx, first.id, { supplyPrice: 400 });
      await linkProduct(tx, second.id, { supplyPrice: 250 });
      await linkProduct(tx, third.id, { supplyPrice: 70 });

      const readPages = async (includeCost: boolean) => {
        const pages: StockSummaryByGroupResponseDto[] = [];

        for (const page of [1, 2, 3]) {
          pages.push(await listGroups({ warehouseId: warehouse.id, page, limit: 1 }, tx, includeCost));
        }

        return pages;
      };
      const rowsOf = (pages: StockSummaryByGroupResponseDto[]) =>
        pages.flatMap((page) => page.data).flatMap((item) => item.skus);

      const visible = await readPages(true);
      const visibleRows = rowsOf(visible);
      const rowTotal = visibleRows.reduce((sum, row) => sum + row.onHandQuantity * (row.unitCost ?? 0), 0);

      expect(visibleRows).toHaveLength(4);
      expect(rowTotal).toBe(3780);
      expect(visible.map((page) => page.summary.totalCostAmount)).toEqual([rowTotal, rowTotal, rowTotal]);
      expect(visibleRows.find((row) => row.skuId === unpriced.id)?.unitCost).toBeNull();

      const hidden = await readPages(false);
      const hiddenRows = rowsOf(hidden);

      expect(hiddenRows.map((row) => row.unitCost)).toEqual([null, null, null, null]);
      expect(hidden.map((page) => page.summary.totalCostAmount)).toEqual([null, null, null]);
      expect(hidden.map((page) => page.summary.totalQuantity)).toEqual([14, 14, 14]);
      expect(hiddenRows.map((row) => row.unitPrice)).toEqual(visibleRows.map((row) => row.unitPrice));
      expect(hiddenRows.find((row) => row.skuId === first.id)?.unitPrice).toBe(1900);
    });
  });

  it('ignores prices and costs of deleted products that still have an active version', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku } = await seedWarehouse(tx);
      const onlyDeleted = await sku('X only deleted', 3);
      const replaced = await sku('X replaced', 2);
      const deletedAt = new Date('2026-04-01T00:00:00Z');

      await linkProduct(tx, onlyDeleted.id, { basePrice: 1500, supplyPrice: 900, deletedAt });
      await linkProduct(tx, replaced.id, {
        basePrice: 5000,
        supplyPrice: 3000,
        createdAt: new Date('2026-01-01T00:00:00Z'),
        deletedAt,
      });
      await linkProduct(tx, replaced.id, {
        basePrice: 2000,
        supplyPrice: 700,
        createdAt: new Date('2026-02-01T00:00:00Z'),
      });

      const result = await listGroups({ warehouseId: warehouse.id }, tx);
      const rows = result.data.flatMap((group) => group.skus);
      const amountsOf = (skuId: string) => {
        const found = rows.find((row) => row.skuId === skuId);

        return { unitPrice: found?.unitPrice, unitCost: found?.unitCost };
      };

      expect({
        onlyDeleted: amountsOf(onlyDeleted.id),
        replaced: amountsOf(replaced.id),
        totalCostAmount: result.summary.totalCostAmount,
      }).toEqual({
        onlyDeleted: { unitPrice: null, unitCost: null },
        replaced: { unitPrice: 2000, unitCost: 700 },
        totalCostAmount: 1400,
      });
    });
  });

  it('carries the earliest registration time and the first supplier name of the group', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku, group } = await seedWarehouse(tx);
      const grouped = await group('U group');
      const later = await sku('U later', 1, { groupId: grouped.id, createdAt: new Date('2026-03-02T00:00:00Z') });
      const earlier = await sku('U earlier', 1, { groupId: grouped.id, createdAt: new Date('2026-03-01T00:00:00Z') });

      await sku('U alone', 1);

      const suffix = randomUUID();
      const [supplierB, supplierA, supplierC] = await tx
        .insert(wmsTables.suppliers)
        .values([{ name: `b-${suffix}` }, { name: `a-${suffix}` }, { name: `c-${suffix}` }])
        .returning();

      await tx.insert(wmsTables.skuSuppliers).values([
        { skuId: earlier.id, supplierId: supplierB.id },
        { skuId: later.id, supplierId: supplierC.id },
        { skuId: later.id, supplierId: supplierA.id },
      ]);

      const { data } = await listGroups({ warehouseId: warehouse.id }, tx);

      expect(data.find((item) => item.groupId === grouped.id)).toMatchObject({
        registeredAt: '2026-03-01T00:00:00.000Z',
        supplierName: supplierA.name,
      });
      expect(data.find((item) => item.groupId === null)?.supplierName).toBeNull();
    });
  });

  async function shelves(tx: DbTx, warehouseId: string, column: string, bins: string[]) {
    const [col] = await tx.insert(wmsTables.locationColumns).values({ warehouseId, columnName: column }).returning();
    const [rack] = await tx.insert(wmsTables.locationRacks).values({ columnId: col.id, rackNumber: 1 }).returning();

    return tx
      .insert(wmsTables.locations)
      .values(
        bins.map((bin) => ({
          warehouseId,
          code: `${column}-${bin}`,
          locationType: 'standard' as const,
          rackId: rack.id,
          binIdentifier: bin,
        })),
      )
      .returning();
  }

  it('carries sales variants, stock type and barcodes on each option row', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku } = await seedWarehouse(tx);
      const linked = await sku('W linked', 1);
      const bare = await sku('W bare', 1);
      const firstVariant = await linkProduct(tx, linked.id);
      const secondVariant = await linkProduct(tx, linked.id, { status: 'inactive' });

      await tx.update(wmsTables.skus).set({ stockType: 'infinite' }).where(eq(wmsTables.skus.id, linked.id));
      await tx.insert(wmsTables.skuBarcodes).values([
        { skuId: linked.id, barcode: 'B2' },
        { skuId: linked.id, barcode: 'A1' },
        { skuId: linked.id, barcode: 'Z9', isPrimary: true },
      ]);

      const result = await listGroups({ warehouseId: warehouse.id }, tx);
      const rows = result.data.flatMap((group) => group.skus);
      const linkedRow = rows.find((row) => row.skuId === linked.id);
      const bareRow = rows.find((row) => row.skuId === bare.id);

      expect([...(linkedRow?.variantIds ?? [])].sort()).toEqual([firstVariant, secondVariant].sort());
      expect(linkedRow).toMatchObject({ stockType: 'infinite', barcodes: ['Z9', 'A1', 'B2'] });
      expect(bareRow).toMatchObject({ variantIds: [], stockType: 'physical', barcodes: [] });
    });
  });

  it('sorts options by the first barcode shown, which is the earliest registered when none is primary', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse } = await seed(tx);
      const { redS, blueS } = await seedOptions(tx, warehouse.id, 9);

      await tx.insert(wmsTables.skuBarcodes).values([
        { skuId: redS.id, barcode: '900', createdAt: new Date('2026-12-01T00:00:00Z') },
        { skuId: redS.id, barcode: '100', createdAt: new Date('2026-12-02T00:00:00Z') },
        { skuId: blueS.id, barcode: '500', createdAt: new Date('2026-12-01T00:00:00Z') },
      ]);

      const order = async (optionSort: NonNullable<GetStockSummaryByGroupQueryDto['optionSort']>) =>
        (await listGroups({ warehouseId: warehouse.id, optionSearch: 'S', optionSort }, tx)).data
          .find((g) => g.groupName === 'Option shirt')
          ?.skus.map((row) => row.skuId);

      expect(await order('barcode_asc')).toEqual([blueS.id, redS.id]);
      expect(await order('barcode_desc')).toEqual([redS.id, blueS.id]);
    });
  }, 30_000);

  it('orders barcodes primary first, then by registration time, like the label server', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, sku } = await seedWarehouse(tx);
      const target = await sku('W no primary', 1);

      await tx.insert(wmsTables.skuBarcodes).values([
        { skuId: target.id, barcode: 'A1', createdAt: new Date('2026-12-03T00:00:00Z') },
        { skuId: target.id, barcode: 'B2', createdAt: new Date('2026-12-01T00:00:00Z') },
        { skuId: target.id, barcode: 'C3', createdAt: new Date('2026-12-02T00:00:00Z') },
      ]);

      const result = await listGroups({ warehouseId: warehouse.id }, tx);
      const row = result.data.flatMap((group) => group.skus).find((item) => item.skuId === target.id);

      expect(row?.barcodes).toEqual(['B2', 'C3', 'A1']);
    });
  });

  it('reads an imported label as a registered shelf of each warehouse on its own', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, otherWarehouse, standalone } = await seed(tx);
      const [here] = await shelves(tx, warehouse.id, 'Z-02', ['09']);
      const [there] = await shelves(tx, otherWarehouse.id, 'A', ['00']);
      await tx.insert(wmsTables.stockLedgers).values([
        { skuId: standalone.id, warehouseId: warehouse.id, locationId: here.id, stockState: 'ON_HAND', qty: 1 },
        { skuId: standalone.id, warehouseId: otherWarehouse.id, locationId: there.id, stockState: 'ON_HAND', qty: 1 },
      ]);
      await tx.insert(wmsTables.skuShelfPositions).values({ skuId: standalone.id, positionCode: 'z-2-9' });

      const { data } = await listGroups({ search: standalone.code }, tx);
      const usual = data
        .flatMap((group) => group.skus)
        .filter((sku) => sku.skuId === standalone.id)
        .map((sku) => [sku.warehouseId, sku.usualShelfId, sku.usualShelfCode, sku.canRememberUsual]);

      expect(usual).toHaveLength(2);
      expect(usual).toEqual(
        expect.arrayContaining([
          [warehouse.id, here.id, 'Z-02-09', false],
          [otherWarehouse.id, null, 'z-2-9', true],
        ]),
      );
    });
  });

  it('shows the usual shelf of this warehouse before the imported label, apart from the shelf holding stock', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, otherWarehouse, standalone } = await seed(tx);
      const [z01, z09] = await shelves(tx, warehouse.id, 'Z', ['01', '09']);
      const [elsewhere] = await shelves(tx, otherWarehouse.id, 'A', ['00']);

      await tx
        .insert(wmsTables.stockLedgers)
        .values({ skuId: standalone.id, warehouseId: warehouse.id, locationId: z01.id, stockState: 'ON_HAND', qty: 1 });

      const codes = async () => {
        const { data } = await listGroups({ warehouseId: warehouse.id }, tx);
        const row = data.flatMap((group) => group.skus).find((sku) => sku.skuId === standalone.id);

        return [row?.shelfPosition, row?.usualShelfCode];
      };
      const setUsual = (primaryLocationId: string) =>
        tx.update(wmsTables.skus).set({ primaryLocationId }).where(eq(wmsTables.skus.id, standalone.id));

      expect(await codes()).toEqual(['Z-01', null]);

      await tx.insert(wmsTables.skuShelfPositions).values({ skuId: standalone.id, positionCode: 'OLD-1' });
      expect(await codes()).toEqual(['Z-01', 'OLD-1']);

      await setUsual(z09.id);
      expect(await codes()).toEqual(['Z-01', 'Z-09']);

      await setUsual(elsewhere.id);
      expect(await codes()).toEqual(['Z-01', 'OLD-1']);

      await setUsual(z09.id);
      await tx.update(wmsTables.locations).set({ isActive: false }).where(eq(wmsTables.locations.id, z09.id));
      expect(await codes()).toEqual(['Z-01', 'OLD-1']);
    });
  });

  it('shows the shelf holding stock in this warehouse before the imported label, and searches by the same rule', async () => {
    await inRollbackTx(async (tx) => {
      const { warehouse, otherWarehouse, standalone } = await seed(tx);
      const [c02, c01] = await shelves(tx, warehouse.id, 'C', ['02', '01']);
      const [elsewhere] = await shelves(tx, otherWarehouse.id, 'A', ['00']);

      await tx.insert(wmsTables.skuShelfPositions).values({ skuId: standalone.id, positionCode: 'OLD-1' });
      await tx.insert(wmsTables.stockLedgers).values([
        { skuId: standalone.id, warehouseId: warehouse.id, locationId: c02.id, stockState: 'ON_HAND', qty: 2 },
        { skuId: standalone.id, warehouseId: warehouse.id, locationId: c01.id, stockState: 'ON_HAND', qty: 1 },
        {
          skuId: standalone.id,
          warehouseId: otherWarehouse.id,
          locationId: elsewhere.id,
          stockState: 'ON_HAND',
          qty: 5,
        },
      ]);

      const positionOf = async () =>
        (await listGroups({ warehouseId: warehouse.id }, tx)).data
          .flatMap((group) => group.skus)
          .find((row) => row.skuId === standalone.id)?.shelfPosition;
      const foundBy = async (search: string) =>
        (await listGroups({ warehouseId: warehouse.id, searchBy: 'location', search }, tx)).data.some((group) =>
          group.skus.some((row) => row.skuId === standalone.id),
        );

      expect(await positionOf()).toBe('C-01');
      expect(await foundBy('C-02')).toBe(true);
      expect(await foundBy('OLD-1')).toBe(false);
      expect(await foundBy('A-00')).toBe(false);

      await tx
        .update(wmsTables.stockLedgers)
        .set({ qty: 0 })
        .where(eq(wmsTables.stockLedgers.warehouseId, warehouse.id));

      expect(await positionOf()).toBe('OLD-1');
      expect(await foundBy('OLD-1')).toBe(true);
      expect(await foundBy('C-02')).toBe(false);
    });
  }, 30_000);

  it('lists only suppliers linked to an SKU, by name', async () => {
    await inRollbackTx(async (tx) => {
      const { sku } = await seedWarehouse(tx);
      const option = await sku('V option', 1);
      const [later, earlier] = await tx
        .insert(wmsTables.suppliers)
        .values([{ name: `zz-${randomUUID()}` }, { name: `aa-${randomUUID()}` }])
        .returning();
      const [unlinked] = await tx
        .insert(wmsTables.suppliers)
        .values({ name: `unlinked-${randomUUID()}` })
        .returning();

      await tx.insert(wmsTables.skuSuppliers).values([
        { skuId: option.id, supplierId: later.id },
        { skuId: option.id, supplierId: earlier.id },
      ]);

      const { data } = await reader.listStockSummarySuppliers(tx);
      const ids = data.map((supplier) => supplier.id);

      expect(ids).toEqual(expect.arrayContaining([later.id, earlier.id]));
      expect(ids).not.toContain(unlinked.id);
      expect(ids.indexOf(earlier.id)).toBeLessThan(ids.indexOf(later.id));
      expect(data.find((supplier) => supplier.id === earlier.id)).toEqual({ id: earlier.id, name: earlier.name });
    });
  });
});
