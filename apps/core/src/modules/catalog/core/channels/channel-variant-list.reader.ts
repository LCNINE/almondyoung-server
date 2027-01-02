import { Inject, Injectable } from '@nestjs/common';
import { SQL, and, asc, desc, eq, exists, gte, ilike, inArray, isNotNull, isNull, lt, notInArray, or, sql } from 'drizzle-orm';
import { isUUID } from 'class-validator';
import { AnyTx, DbService, InjectDb, TxFor } from '@app/db';
import { type MergedSchema } from '../../../../platform/database/merged-schema';
import {
  channelVariantListings,
  productMasterCategories,
  productMasterVariants,
  productMasterVersions,
  productMasters,
  productVariantPriceCache,
  productVariants,
} from '../../schema/catalog.schema';
import { productSellableQuantityProjections } from '../../../inventory/schema/inventory.schema';
import { SOLD_OUT_REASONS } from '../../../inventory/product-sellable-quantity/services/product-sellable-quantity.service';
import { kstDayRange, kstDayStart } from '../../../sales-order/utils/kst-date.util';
import { ProductVariantsService } from '../products/services/product-variants.service';
import { ChannelVariantListQueryDto, ChannelVariantListResponseDto, ChannelVariantRowDto } from './dto';

const SOLD_OUT = [...SOLD_OUT_REASONS];

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * 한 판매 채널 기준으로 지금 팔고 있는 품목을 한 줄씩, 그 채널 리스팅과 함께 낸다.
 * 리스팅이 없는 품목도 줄로 나오고, 리스팅이 둘이면 줄도 둘이다.
 * 품목 축은 `SELLABLE_LISTING_PREDICATES` 에서 채널 축만 뺀 것이다(채널을 꺼도 목록은 봐야 한다).
 */
@Injectable()
export class ChannelVariantListReader {
  constructor(
    @InjectDb() private readonly db: DbService<MergedSchema>,
    @Inject(ProductVariantsService)
    private readonly productVariants: Pick<ProductVariantsService, 'findByIds'>,
  ) {}

  async list(query: ChannelVariantListQueryDto, tx?: AnyTx): Promise<ChannelVariantListResponseDto> {
    const client = tx ? (tx as TxFor<MergedSchema>) : this.db.db;
    const where = and(...this.conditions(query));

    const rows = await client
      .select({
        variantId: productVariants.id,
        masterId: productMasterVersions.masterId,
        productName: productMasterVersions.name,
        variantCode: productVariants.variantCode,
        basePrice: productVariantPriceCache.basePrice,
        sellableQuantity: productSellableQuantityProjections.sellableQuantity,
        reason: productSellableQuantityProjections.reason,
        productCreatedAt: productMasters.createdAt,
        listingId: channelVariantListings.id,
        channelItemId: channelVariantListings.channelItemId,
        channelItemName: channelVariantListings.channelItemName,
        channelOptionName: channelVariantListings.channelOptionName,
        channelPrice: channelVariantListings.channelPrice,
        channelProductUrl: channelVariantListings.channelProductUrl,
        listingActive: channelVariantListings.isActive,
      })
      .from(productVariants)
      .innerJoin(productMasterVariants, eq(productMasterVariants.variantId, productVariants.id))
      .innerJoin(productMasterVersions, this.versionJoin())
      .innerJoin(productMasters, eq(productMasters.id, productMasterVersions.masterId))
      .leftJoin(channelVariantListings, this.listingJoin(query.salesChannelId))
      .leftJoin(
        productVariantPriceCache,
        and(
          eq(productVariantPriceCache.variantId, productVariants.id),
          eq(productVariantPriceCache.versionId, productMasterVersions.id),
        ),
      )
      .leftJoin(productSellableQuantityProjections, this.projectionJoin())
      .where(where)
      .orderBy(...this.orderBy(query))
      .limit(query.limit)
      .offset(query.offset);

    const [counts] = await client
      .select({
        total: sql<number>`count(*)::int`,
        unlinked: sql<number>`(count(*) filter (where ${channelVariantListings.id} is null))::int`,
      })
      .from(productVariants)
      .innerJoin(productMasterVariants, eq(productMasterVariants.variantId, productVariants.id))
      .innerJoin(productMasterVersions, this.versionJoin())
      .innerJoin(productMasters, eq(productMasters.id, productMasterVersions.masterId))
      .leftJoin(channelVariantListings, this.listingJoin(query.salesChannelId))
      .leftJoin(productSellableQuantityProjections, this.projectionJoin())
      .where(where);

    const optionNames = await this.optionNamesOf(rows.map((row) => row.variantId));

    const items: ChannelVariantRowDto[] = rows.map((row) => ({
      variantId: row.variantId,
      masterId: row.masterId,
      productName: row.productName,
      optionName: optionNames.get(row.variantId) ?? null,
      variantCode: row.variantCode ?? null,
      basePrice: row.basePrice ?? null,
      sellableQuantity: row.sellableQuantity ?? null,
      soldOut: row.reason !== null && SOLD_OUT_REASONS.has(row.reason),
      productCreatedAt: row.productCreatedAt.toISOString(),
      listing:
        row.listingId && row.channelItemId !== null && row.listingActive !== null
          ? {
              id: row.listingId,
              channelItemId: row.channelItemId,
              channelItemName: row.channelItemName ?? null,
              channelOptionName: row.channelOptionName ?? null,
              channelPrice: row.channelPrice ?? null,
              channelProductUrl: row.channelProductUrl ?? null,
              isActive: row.listingActive,
            }
          : null,
    }));

    return { items, total: counts?.total ?? 0, unlinkedCount: counts?.unlinked ?? 0 };
  }

  // 정션의 master_id 는 버전의 것과 같다는 DB 제약이 없어 갈린 행이 같은 품목을 두 번 세게 만든다.
  private versionJoin(): SQL | undefined {
    return and(
      eq(productMasterVersions.id, productMasterVariants.versionId),
      eq(productMasterVersions.masterId, productMasterVariants.masterId),
    );
  }

  private listingJoin(salesChannelId: string): SQL | undefined {
    return and(
      eq(channelVariantListings.variantId, productVariants.id),
      eq(channelVariantListings.salesChannelId, salesChannelId),
    );
  }

  private projectionJoin(): SQL | undefined {
    return and(
      eq(productSellableQuantityProjections.variantId, productVariants.id),
      eq(productSellableQuantityProjections.versionId, productMasterVersions.id),
    );
  }

  private conditions(query: ChannelVariantListQueryDto): (SQL | undefined)[] {
    const conditions: (SQL | undefined)[] = [
      eq(productVariants.status, 'active'),
      eq(productMasterVersions.status, 'active'),
      isNull(productMasterVersions.deletedAt),
      isNull(productMasters.deletedAt),
    ];

    if (query.linkStatus === 'linked') conditions.push(isNotNull(channelVariantListings.id));
    if (query.linkStatus === 'unlinked') conditions.push(isNull(channelVariantListings.id));

    if (query.exposure === 'active') conditions.push(eq(channelVariantListings.isActive, true));
    if (query.exposure === 'inactive') conditions.push(eq(channelVariantListings.isActive, false));

    if (query.soldOut === 'sold_out') conditions.push(inArray(productSellableQuantityProjections.reason, SOLD_OUT));
    if (query.soldOut === 'selling') {
      conditions.push(
        or(
          isNull(productSellableQuantityProjections.reason),
          notInArray(productSellableQuantityProjections.reason, SOLD_OUT),
        ),
      );
    }

    if (query.inStockOnly) conditions.push(gte(productSellableQuantityProjections.sellableQuantity, 1));

    if (query.categoryId) {
      conditions.push(
        exists(
          this.db.db
            .select({ one: sql`1` })
            .from(productMasterCategories)
            .where(
              and(
                eq(productMasterCategories.versionId, productMasterVersions.id),
                eq(productMasterCategories.categoryId, query.categoryId),
              ),
            ),
        ),
      );
    }

    if (query.createdFrom) conditions.push(gte(productMasters.createdAt, kstDayStart(query.createdFrom)));
    if (query.createdTo) conditions.push(lt(productMasters.createdAt, kstDayRange(query.createdTo).endExclusive));

    if (query.keyword) conditions.push(this.keywordCondition(query));

    return conditions;
  }

  private keywordCondition(query: ChannelVariantListQueryDto): SQL | undefined {
    const keyword = query.keyword ?? '';
    const contains = `%${escapeLike(keyword)}%`;

    switch (query.keywordType) {
      case 'sku':
        return ilike(productVariants.variantCode, contains);
      case 'channel_item_id':
        return eq(channelVariantListings.channelItemId, keyword);
      case 'channel_item_name':
        return ilike(channelVariantListings.channelItemName, contains);
      case 'variant_id':
        return isUUID(keyword) ? eq(productVariants.id, keyword) : sql`false`;
      default:
        return ilike(productMasterVersions.name, contains);
    }
  }

  private orderBy(query: ChannelVariantListQueryDto): SQL[] {
    const head =
      query.sort === 'recent'
        ? [desc(productMasters.createdAt), asc(productMasters.id)]
        : [asc(productMasterVersions.name), asc(productMasters.id)];

    return [...head, asc(productVariants.displayOrder), asc(productVariants.id), asc(channelVariantListings.createdAt), asc(channelVariantListings.id)];
  }

  private async optionNamesOf(variantIds: string[]): Promise<Map<string, string>> {
    const found = await this.productVariants.findByIds([...new Set(variantIds)]);
    const names = new Map<string, string>();

    for (const variant of found) {
      const name = variant.variantName?.trim() || variant.optionLabel;
      if (name) names.set(variant.id, name);
    }

    return names;
  }
}
