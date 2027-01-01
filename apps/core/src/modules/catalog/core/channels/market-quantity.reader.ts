import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { AnyTx, DbService, InjectDb, TxFor } from '@app/db';
import { NotFoundError } from '@app/shared';
import { type MergedSchema } from '../../../../platform/database/merged-schema';
import { wmsTables } from '../../../inventory/schema/inventory.schema';
import { ProductSellableQuantityService } from '../../../inventory/product-sellable-quantity/services/product-sellable-quantity.service';
import { readUnheldDemandBySku } from '../../../sales-order/line-quantities/unheld-demand.reader';
import { channelVariantListings, salesChannels } from '../../schema/catalog.schema';
import { type MarketQuantity, marketQuantityOf } from './market-quantity';

/** 마켓은 팔았는데 core 에 아직 판매주문이 없는 수량. 부르는 쪽(channel-adapter)만 안다. */
export type PendingMarketItem = { channelCode: string; channelItemId: string; quantity: number };
export type MarketQuantityRow = MarketQuantity & { channelItemId: string; variantId: string };

type SkuLink = { variantId: string; skuId: string; quantity: number };

/** 한 채널의 리스팅마다 마켓에 보낼 수량을 낸다 (#1246). 읽기만 한다. */
@Injectable()
export class MarketQuantityReader {
  constructor(
    @InjectDb() private readonly db: DbService<MergedSchema>,
    private readonly sellableQuantity: ProductSellableQuantityService,
  ) {}

  /** 한 스냅샷에서 읽는다 — 따로 읽으면 그 사이 풀리거나 잡힌 예약이 재고와 수요 어느 쪽에서도 빠지지 않아 수량이 부푼다. */
  read(channelCode: string, pendingItems: readonly PendingMarketItem[], tx?: AnyTx): Promise<MarketQuantityRow[]> {
    if (tx) return this.readIn(tx as TxFor<MergedSchema>, channelCode, pendingItems);
    return this.db.db.transaction((trx) => this.readIn(trx, channelCode, pendingItems), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
  }

  private async readIn(
    trx: TxFor<MergedSchema>,
    channelCode: string,
    pendingItems: readonly PendingMarketItem[],
  ): Promise<MarketQuantityRow[]> {
    const listings = await this.listingsOf(trx, channelCode);
    if (listings.length === 0) return [];

    const pendingByVariant = await this.pendingByVariant(trx, pendingItems);
    const variantIds = [...new Set(listings.map((listing) => listing.variantId))];
    const links = await this.skuLinksOf(trx, [...new Set([...variantIds, ...pendingByVariant.keys()])]);

    const soldBySku = await readUnheldDemandBySku(trx, [...new Set(links.map((link) => link.skuId))]);
    for (const link of links) {
      const pending = (pendingByVariant.get(link.variantId) ?? 0) * link.quantity;
      if (pending > 0) soldBySku.set(link.skuId, (soldBySku.get(link.skuId) ?? 0) + pending);
    }

    const projections = await this.sellableQuantity.getByVariantIds(variantIds, trx, { soldBySku });
    const projectionByVariant = new Map(projections.map((projection) => [projection.variantId, projection]));

    return listings.flatMap(({ variantId, channelItemId, isActive }) => {
      const projection = projectionByVariant.get(variantId);
      return projection
        ? [{ channelItemId, variantId, ...marketQuantityOf({ listingActive: isActive, projection }) }]
        : [];
    });
  }

  private async listingsOf(trx: TxFor<MergedSchema>, channelCode: string) {
    const [channel] = await trx
      .select({ id: salesChannels.id })
      .from(salesChannels)
      .where(eq(salesChannels.site, channelCode))
      .limit(1);
    if (!channel) throw new NotFoundError(`Sales channel not found: ${channelCode}`);

    return trx
      .select({
        variantId: channelVariantListings.variantId,
        channelItemId: channelVariantListings.channelItemId,
        isActive: channelVariantListings.isActive,
      })
      .from(channelVariantListings)
      .where(eq(channelVariantListings.salesChannelId, channel.id))
      .orderBy(asc(channelVariantListings.channelItemId));
  }

  /** 리스팅이 없는 항목은 어느 품목인지 몰라 뺄 수 없다 — 결과에서 빠진다. */
  private async pendingByVariant(
    trx: TxFor<MergedSchema>,
    pendingItems: readonly PendingMarketItem[],
  ): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    if (pendingItems.length === 0) return result;

    const rows = await trx
      .select({
        site: salesChannels.site,
        channelItemId: channelVariantListings.channelItemId,
        variantId: channelVariantListings.variantId,
      })
      .from(channelVariantListings)
      .innerJoin(salesChannels, eq(salesChannels.id, channelVariantListings.salesChannelId))
      .where(
        and(
          inArray(salesChannels.site, [...new Set(pendingItems.map((item) => item.channelCode))]),
          inArray(channelVariantListings.channelItemId, [...new Set(pendingItems.map((item) => item.channelItemId))]),
        ),
      );
    const keyOf = (site: string, channelItemId: string) => JSON.stringify([site, channelItemId]);
    const variantByItem = new Map(rows.map((row) => [keyOf(row.site, row.channelItemId), row.variantId]));
    for (const item of pendingItems) {
      const variantId = variantByItem.get(keyOf(item.channelCode, item.channelItemId));
      if (variantId) result.set(variantId, (result.get(variantId) ?? 0) + item.quantity);
    }
    return result;
  }

  private async skuLinksOf(trx: TxFor<MergedSchema>, variantIds: string[]): Promise<SkuLink[]> {
    const matching = wmsTables.productMatchings;
    const link = wmsTables.productVariantSkuLinks;
    return trx
      .select({ variantId: matching.variantId, skuId: link.skuId, quantity: link.quantity })
      .from(link)
      .innerJoin(matching, eq(matching.id, link.productMatchingId))
      .where(
        and(inArray(matching.variantId, variantIds), eq(matching.status, 'matched'), eq(matching.strategy, 'variant')),
      );
  }
}
