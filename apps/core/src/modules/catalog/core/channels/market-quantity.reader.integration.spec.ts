import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import type { DbService } from '@app/db';
import { NotFoundError } from '@app/shared';
import { mergedSchema, type MergedSchema } from '../../../../platform/database/merged-schema';
import { DbTx, wmsTables } from '../../../inventory/schema/inventory.schema';
import { ProductSellableQuantityService } from '../../../inventory/product-sellable-quantity/services/product-sellable-quantity.service';
import {
  channelVariantListings,
  productMasters,
  productMasterVariants,
  productMasterVersions,
  productVariants,
  salesChannels,
} from '../../schema/catalog.schema';
import { MarketQuantityReader } from './market-quantity.reader';

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

class Rollback extends Error {}

describeIfDb('채널 리스팅마다 마켓에 보낼 수량 (실 Postgres)', () => {
  jest.setTimeout(120_000);
  let client: postgres.Sql;
  let run: (fn: (tx: DbTx) => Promise<void>) => Promise<void>;
  let reader: MarketQuantityReader;

  beforeAll(() => {
    client = postgres(process.env.DATABASE_URL as string, { max: 1 });
    const db = drizzle(client, { schema: mergedSchema });
    const dbService = {
      db,
      run: <T>(fn: (t: DbTx) => Promise<T>, tx?: DbTx): Promise<T> =>
        tx ? fn(tx) : db.transaction((t) => fn(t as unknown as DbTx)),
    } as unknown as DbService<MergedSchema>;
    run = async (fn) => {
      await expect(
        db.transaction(async (tx) => {
          await fn(tx as unknown as DbTx);
          throw new Rollback();
        }),
      ).rejects.toThrow(Rollback);
    };
    // 읽기만 하므로 발행기는 쓰이지 않는다
    const sellable = new ProductSellableQuantityService(dbService, {} as never);
    reader = new MarketQuantityReader(dbService, sellable);
  });
  afterAll(async () => {
    await client.end();
  });

  async function seedStock(tx: DbTx, qty: number): Promise<string> {
    const [holder] = await tx.insert(wmsTables.holders).values({ name: randomUUID() }).returning();
    const [warehouse] = await tx
      .insert(wmsTables.warehouses)
      .values({ name: randomUUID(), isSellable: true })
      .returning();
    const [location] = await tx
      .insert(wmsTables.locations)
      .values({ warehouseId: warehouse.id, code: randomUUID().slice(0, 12), locationType: 'zone' })
      .returning();
    const [sku] = await tx
      .insert(wmsTables.skus)
      .values({ name: 'mq', code: randomUUID(), holderId: holder.id })
      .returning();
    await tx
      .insert(wmsTables.stockLedgers)
      .values({ skuId: sku.id, warehouseId: warehouse.id, locationId: location.id, stockState: 'ON_HAND', qty });
    return sku.id;
  }

  async function seedVariant(tx: DbTx, skuId: string, perUnit = 1): Promise<string> {
    const [master] = await tx.insert(productMasters).values({}).returning();
    const [version] = await tx
      .insert(productMasterVersions)
      .values({ masterId: master.id, name: 'mq', status: 'active' })
      .returning();
    const [variant] = await tx.insert(productVariants).values({ variantName: 'mq' }).returning();
    await tx
      .insert(productMasterVariants)
      .values({ masterId: master.id, versionId: version.id, variantId: variant.id });
    const [matching] = await tx
      .insert(wmsTables.productMatchings)
      .values({ variantId: variant.id, masterId: master.id, status: 'matched', strategy: 'variant', isResolved: true })
      .returning();
    await tx
      .insert(wmsTables.productVariantSkuLinks)
      .values({ productMatchingId: matching.id, skuId, quantity: perUnit });
    return variant.id;
  }

  async function seedChannel(tx: DbTx) {
    const site = `mq-${randomUUID().slice(0, 8)}`;
    const [channel] = await tx.insert(salesChannels).values({ site, name: 'mq' }).returning();
    const list = async (variantId: string, channelItemId: string) => {
      await tx.insert(channelVariantListings).values({ variantId, salesChannelId: channel.id, channelItemId });
    };
    return { site, list };
  }

  async function seedOrder(tx: DbTx, variantId: string, quantity: number) {
    const [order] = await tx
      .insert(wmsTables.salesOrders)
      .values({
        channelOrderId: randomUUID(),
        salesChannel: 'medusa',
        status: 'pending',
        shippingAddress: { name: 'mq' },
        orderDate: new Date(),
      })
      .returning();
    await tx
      .insert(wmsTables.salesOrderLines)
      .values({ salesOrderId: order.id, variantId, productName: 'mq', quantity, unitPrice: 1000 });
  }

  const quantities = async (tx: DbTx, site: string, pending: Parameters<MarketQuantityReader['read']>[1] = []) =>
    Object.fromEntries((await reader.read(site, pending, tx)).map((row) => [row.channelItemId, row.quantity]));

  it('이미 들어왔지만 예약되지 않은 주문의 수량을 뺀다', async () => {
    await run(async (tx) => {
      const variantId = await seedVariant(tx, await seedStock(tx, 5));
      const naver = await seedChannel(tx);
      await naver.list(variantId, 'item-1');
      await seedOrder(tx, variantId, 2);

      expect(await quantities(tx, naver.site)).toEqual({ 'item-1': 3 });
    });
  });

  it('아직 못 넣은 마켓 주문으로 다 팔렸으면 자사몰에서 하나 더 팔려도 0 이다', async () => {
    await run(async (tx) => {
      const variantId = await seedVariant(tx, await seedStock(tx, 5));
      const naver = await seedChannel(tx);
      await naver.list(variantId, 'item-1');
      await seedOrder(tx, variantId, 1);

      const pending = [{ channelCode: naver.site, channelItemId: 'item-1', quantity: 5 }];
      expect(await quantities(tx, naver.site, pending)).toEqual({ 'item-1': 0 });
    });
  });

  it('다른 마켓에서 팔린 수량도 뺀다', async () => {
    await run(async (tx) => {
      const variantId = await seedVariant(tx, await seedStock(tx, 5));
      const naver = await seedChannel(tx);
      const coupang = await seedChannel(tx);
      await naver.list(variantId, 'item-1');
      await coupang.list(variantId, 'vendor-1');

      const pending = [{ channelCode: coupang.site, channelItemId: 'vendor-1', quantity: 2 }];
      expect(await quantities(tx, naver.site, pending)).toEqual({ 'item-1': 3 });
    });
  });

  it('낱개로 팔린 수량이 같은 SKU 를 쓰는 세트의 수량도 줄인다', async () => {
    await run(async (tx) => {
      const skuId = await seedStock(tx, 10);
      const single = await seedVariant(tx, skuId);
      const pair = await seedVariant(tx, skuId, 2);
      const naver = await seedChannel(tx);
      await naver.list(pair, 'pair');
      await seedOrder(tx, single, 4);

      expect(await quantities(tx, naver.site)).toEqual({ pair: 3 });
    });
  });

  it('리스팅이 없는 상품이 섞여 와도 나머지는 그대로 계산한다', async () => {
    await run(async (tx) => {
      const variantId = await seedVariant(tx, await seedStock(tx, 5));
      const naver = await seedChannel(tx);
      await naver.list(variantId, 'item-1');

      const pending = [{ channelCode: naver.site, channelItemId: 'unknown', quantity: 4 }];
      expect(await quantities(tx, naver.site, pending)).toEqual({ 'item-1': 5 });
    });
  });

  it('그 채널의 리스팅만 낸다', async () => {
    await run(async (tx) => {
      const variantId = await seedVariant(tx, await seedStock(tx, 5));
      const naver = await seedChannel(tx);
      const coupang = await seedChannel(tx);
      await naver.list(variantId, 'item-1');
      await coupang.list(variantId, 'vendor-1');

      expect(await reader.read(naver.site, [], tx)).toEqual([
        { channelItemId: 'item-1', variantId, quantity: 5, reason: 'SELLABLE' },
      ]);
    });
  });

  it('없는 채널이면 빈 목록이 아니라 오류다', async () => {
    await run(async (tx) => {
      await expect(reader.read(`none-${randomUUID()}`, [], tx)).rejects.toThrow(NotFoundError);
    });
  });
});
