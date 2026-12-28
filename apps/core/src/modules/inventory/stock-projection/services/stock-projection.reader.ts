import { Injectable } from '@nestjs/common';
import {
  and,
  asc,
  count,
  countDistinct,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  min,
  ne,
  notExists,
  or,
  SQL,
  sql,
  type SQLWrapper,
} from 'drizzle-orm';
import { alias, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { NotFoundError } from '@app/shared';
import { InjectTypedDb, DbService } from '@app/db';
import { wmsTables, wmsSchema, DbTx } from '../../schema/inventory.schema';
import { StockEventStore } from '../../core/repositories/stock-event.store';
import { placeName } from '../../shared/location/place-name';
import { GetStockQueryDto } from '../dto/get-stock-query.dto';
import { GetStockSummaryListQueryDto, StockSummaryListItemDto } from '../dto/stock-summary-list.dto';
import { CurrentStockDto } from '../dto/current-stock.dto';
import { SkuStockSummaryDto } from '../dto/sku-stock-summary.dto';
import { PaginatedResponseDto } from '../../shared/dto';
import {
  LocationContentsDto,
  LocationHistoryDto,
  ReturnZoneGoodsDto,
  WarehouseShelvesDto,
} from '../dto/location-contents.dto';
import { readLocationStockAvailability } from '../../shared/availability/location-stock-availability';
import { readSkuImageFileIds } from '../../sku-catalog/services/sku-image-files';
import { readPrimaryBarcodes } from '../../sku-catalog/services/sku-primary-barcode';
import { physicalQuantity } from './physical-quantity';
import {
  GetStockSummaryByGroupQueryDto,
  StockOptionSort,
  StockSearchBy,
  StockSort,
  StockSummaryByGroupResponseDto,
  StockSummarySuppliersResponseDto,
} from '../dto/stock-summary-by-group.dto';
import { groupStockSummaries } from './group-stock-summaries';
import { incomingOf, IncomingStock, skuWarehouseKey } from './incoming-stock';
import { outstandingLineWhere, outstandingQtySql } from '../../procurement/services/purchase-order-outstanding.sql';
import {
  outstandingShipmentLineWhere,
  outstandingShipmentQtySql,
} from '../../inbound-shipment/services/inbound-shipment-outstanding.sql';
import { restockToday } from '../../product-sellable-quantity/services/product-restock';
import {
  productImages,
  productMasters,
  productMasterVariants,
  productMasterVersions,
  productVariantPriceCache,
  productVariants,
  salesChannels,
} from '../../../catalog/schema/catalog.schema';
import { remainingUnshippedQuantity, unshippedDemandPredicate } from './unshipped-demand';
import { unshippedOrders } from './unshipped-orders';
import { UnshippedOrdersResponseDto } from '../dto/unshipped-orders.dto';
import { ResolvedShelf, resolveUsualShelves, usualShelfFields } from '../../core/services/usual-shelf';
import { StockEventListQueryDto, StockEventListResponseDto } from '../dto/stock-event-list.dto';
import {
  MANUAL_OUT_REASON,
  MANUAL_OUT_REASON_PREFIX,
  kstDayRange,
  ReceiptLineLink,
  toStockEventListRows,
  transitionsOf,
} from './stock-event-list';

function collectBySku<T extends { skuId: string }>(rows: T[], valueOf: (row: T) => string): Map<string, string[]> {
  const bySku = new Map<string, string[]>();

  for (const row of rows) {
    bySku.set(row.skuId, [...(bySku.get(row.skuId) ?? []), valueOf(row)]);
  }

  return bySku;
}

@Injectable()
export class StockProjectionReader {
  constructor(
    @InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>,
    private readonly eventStore: StockEventStore,
  ) {}

  async getCurrentStock(query: GetStockQueryDto, tx?: DbTx): Promise<PaginatedResponseDto<CurrentStockDto>> {
    const { skuId, warehouseId, page = 1, limit = 20 } = query;
    const offset = (page - 1) * limit;

    return this.dbService.run(async (trx) => {
      const conditions: SQL[] = [eq(wmsSchema.stockSummary.warehouseId, warehouseId)];

      if (skuId) {
        conditions.push(eq(wmsSchema.stockSummary.skuId, skuId));
      }

      const summaries = await trx
        .select()
        .from(wmsSchema.stockSummary)
        .where(and(...conditions))
        .limit(limit)
        .offset(offset);

      const data = summaries.map((s) => ({
        skuId: s.skuId,
        skuName: s.skuName ?? '',
        warehouseId: s.warehouseId,
        warehouseName: s.warehouseName ?? '',
        onHandQty: s.onHandQty,
        defectiveQty: s.defectiveQty,
        inTransferQty: s.inTransferQty,
        returnedQty: s.returnedQty,
        reservedQty: s.reservedQty,
        availableQty: s.availableQty,
        inboundPendingQty: s.inboundPendingQty,
        projectedAvailableQty: s.projectedAvailableQty,
        lastCalculatedAt: s.lastCalculatedAt,
      }));

      const [countResult] = await trx
        .select({ count: sql<number>`count(*)` })
        .from(wmsSchema.stockSummary)
        .where(and(...conditions));

      return {
        data,
        total: Number(countResult?.count || 0),
        page,
        limit,
      };
    }, tx);
  }

  async listStockSummaries(
    query: GetStockSummaryListQueryDto,
    tx?: DbTx,
  ): Promise<PaginatedResponseDto<StockSummaryListItemDto>> {
    const { skuId, warehouseId, search, quantityState, page = 1, limit = 20 } = query;
    const offset = (page - 1) * limit;

    return this.dbService.run(async (trx) => {
      const v = wmsSchema.stockSummary;
      // view는 SKU × 창고 CROSS JOIN — 재고 움직임이 전혀 없는 조합은 목록에서 제외
      const conditions: SQL[] = [
        sql`(${v.onHandQty} <> 0 OR ${v.defectiveQty} <> 0 OR ${v.inTransferQty} <> 0 OR ${v.returnedQty} <> 0 OR ${v.reservedQty} <> 0 OR ${v.inboundPendingQty} <> 0 OR ${v.transferPendingQty} <> 0)`,
      ];
      if (skuId) {
        conditions.push(eq(v.skuId, skuId));
      }
      if (warehouseId) {
        conditions.push(eq(v.warehouseId, warehouseId));
      }
      if (search?.trim()) {
        const like = `%${search.trim()}%`;
        // 3소스(SKU 라벨/코드 + 활성 버전 상품명)를 union 해 매칭되는 sku_id로 뷰를 필터.
        conditions.push(sql`${v.skuId} IN (
          SELECT s.id FROM skus s WHERE s.name ILIKE ${like} OR s.code ILIKE ${like}
          UNION
          SELECT l.sku_id
          FROM product_master_versions pmv
          JOIN product_master_variants pmvar ON pmvar.version_id = pmv.id
          JOIN product_matchings pm ON pm.variant_id = pmvar.variant_id
          JOIN product_variant_sku_links l ON l.product_matching_id = pm.id
          WHERE pmv.name ILIKE ${like} AND pmv.status = 'active' AND pmv.deleted_at IS NULL
        )`);
      }
      if (quantityState === 'out_of_stock') {
        conditions.push(sql`${v.availableQty} <= 0`);
      }
      if (quantityState === 'reserved') {
        conditions.push(sql`${v.reservedQty} > 0`);
      }
      if (quantityState === 'inbound_pending') {
        conditions.push(sql`${v.inboundPendingQty} > 0`);
      }
      if (quantityState === 'outbound_pending') {
        conditions.push(sql`${v.onOrderQty} > 0`);
      }

      const rows = await trx
        .select()
        .from(v)
        .where(and(...conditions))
        .orderBy(v.skuName, v.warehouseName)
        .limit(limit)
        .offset(offset);

      const [countResult] = await trx
        .select({ count: sql<number>`count(*)` })
        .from(v)
        .where(and(...conditions));

      return {
        data: rows.map((s) => ({
          skuId: s.skuId,
          skuName: s.skuName ?? '',
          warehouseId: s.warehouseId,
          warehouseName: s.warehouseName ?? '',
          currentQuantity: physicalQuantity(s),
          availableQuantity: s.availableQty,
          reservedQuantity: s.reservedQty,
          inboundPendingQuantity: s.inboundPendingQty,
          outboundPendingQuantity: s.onOrderQty,
          lastUpdated: s.lastCalculatedAt,
        })),
        total: Number(countResult?.count || 0),
        page,
        limit,
      };
    }, tx);
  }

  async listStockSummariesByGroup(
    query: GetStockSummaryByGroupQueryDto,
    { includeCost }: { includeCost: boolean },
    tx?: DbTx,
  ): Promise<StockSummaryByGroupResponseDto> {
    const {
      warehouseId,
      supplierId,
      search,
      search2,
      optionSearch,
      optionSearch2,
      queue,
      saleStatus,
      soldOut,
      registeredFrom,
      registeredTo,
      restockFrom,
      restockTo,
      sort,
      optionSort,
      page = 1,
      limit = 20,
    } = query;
    const { searchBy = 'all', searchBy2 = 'all' } = query;

    return this.dbService.run(async (trx) => {
      const v = wmsSchema.stockSummary;
      const {
        skus,
        skuGroups,
        skuShelfPositions,
        skuSuppliers,
        suppliers,
        skuBarcodes,
        replenishmentSkuOverrides,
        salesVariantPolicies,
      } = wmsTables;
      const { fulfillmentOrders: fo, fulfillmentOrderItems: foi, productMatchings, productVariantSkuLinks } = wmsTables;
      const unshipped = trx.$with('unshipped_stock').as(
        trx
          .select({
            skuId: foi.skuId,
            warehouseId: fo.warehouseId,
            quantity: sql<number>`sum(${remainingUnshippedQuantity})`.mapWith(Number).as('unshipped_quantity'),
          })
          .from(foi)
          .innerJoin(fo, eq(fo.id, foi.fulfillmentOrderId))
          .where(and(unshippedDemandPredicate, warehouseId ? eq(fo.warehouseId, warehouseId) : undefined))
          .groupBy(foi.skuId, fo.warehouseId),
      );
      const unshippedQuantity = sql<number>`coalesce(${unshipped.quantity}, 0)`.mapWith(Number);
      const matches: (SQL | undefined)[] = [];

      if (supplierId) {
        matches.push(
          inArray(
            skus.id,
            trx.select({ skuId: skuSuppliers.skuId }).from(skuSuppliers).where(eq(skuSuppliers.supplierId, supplierId)),
          ),
        );
      }

      const { stockLedgers: sl, locations: loc } = wmsTables;
      const shelfStock = and(eq(sl.stockState, 'ON_HAND'), gt(sl.qty, 0), eq(loc.locationType, 'standard'));
      const ledgerShelves = trx
        .select({ skuId: sl.skuId, warehouseId: sl.warehouseId, code: min(loc.code).as('ledger_shelf_code') })
        .from(sl)
        .innerJoin(loc, eq(loc.id, sl.locationId))
        .where(and(shelfStock, warehouseId ? eq(sl.warehouseId, warehouseId) : undefined))
        .groupBy(sl.skuId, sl.warehouseId)
        .as('ledger_shelves');
      const locationMatch = (like: string) =>
        or(
          sql`(${v.skuId}, ${v.warehouseId}) in (${trx
            .select({ skuId: sl.skuId, warehouseId: sl.warehouseId })
            .from(sl)
            .innerJoin(loc, eq(loc.id, sl.locationId))
            .where(and(shelfStock, ilike(loc.code, like)))})`,
          and(ilike(skuShelfPositions.positionCode, like), isNull(ledgerShelves.skuId)),
        );
      const keywordMatch = this.keywordMatch(trx, searchBy, search, locationMatch);
      const keywordMatch2 = this.keywordMatch(trx, searchBy2, search2, locationMatch);

      const optionMatches = [optionSearch, optionSearch2]
        .map((keyword) => keyword?.trim())
        .filter((keyword) => !!keyword)
        .map((keyword) => ilike(skus.name, `%${keyword}%`));

      const { purchaseOrders: po, purchaseOrderLines: pol } = wmsTables;
      const { inboundShipments: shipment, inboundShipmentLines: shipmentLine } = wmsTables;
      const inRestockRange = (date: AnyPgColumn) =>
        and(restockFrom ? gte(date, restockFrom) : undefined, restockTo ? lte(date, restockTo) : undefined);
      const restockMatch =
        restockFrom || restockTo
          ? or(
              inArray(
                skus.id,
                trx
                  .select({ skuId: productVariantSkuLinks.skuId })
                  .from(productVariantSkuLinks)
                  .innerJoin(productMatchings, eq(productMatchings.id, productVariantSkuLinks.productMatchingId))
                  .innerJoin(salesVariantPolicies, eq(salesVariantPolicies.variantId, productMatchings.variantId))
                  .where(inRestockRange(salesVariantPolicies.restockDate)),
              ),
              sql`(${v.skuId}, ${v.warehouseId}) in (${trx
                .select({ skuId: pol.skuId, warehouseId: po.sourceWarehouseId })
                .from(pol)
                .innerJoin(po, eq(po.id, pol.poId))
                .where(and(outstandingLineWhere(), inRestockRange(pol.expectedArrival)))})`,
              sql`(${v.skuId}, ${v.warehouseId}) in (${trx
                .select({ skuId: shipmentLine.skuId, warehouseId: shipment.warehouseId })
                .from(shipmentLine)
                .innerJoin(shipment, eq(shipment.id, shipmentLine.shipmentId))
                .where(and(outstandingShipmentLineWhere(), inRestockRange(shipment.expectedArrival)))})`,
            )
          : undefined;

      const skuCosts = trx.$with('sku_costs').as(this.skuCosts(trx));
      const skuSupplierName = trx
        .select({ name: sql<string>`min(${suppliers.name})` })
        .from(skuSuppliers)
        .innerJoin(suppliers, eq(suppliers.id, skuSuppliers.supplierId))
        .where(eq(skuSuppliers.skuId, skus.id));
      const skuPrimaryBarcode = trx
        .select({ barcode: skuBarcodes.barcode })
        .from(skuBarcodes)
        .where(eq(skuBarcodes.skuId, skus.id))
        .orderBy(desc(skuBarcodes.isPrimary), asc(skuBarcodes.createdAt), asc(skuBarcodes.barcode))
        .limit(1);
      const supplierName =
        sort === 'supplier_asc' ? sql<string | null>`(${skuSupplierName})` : sql<string | null>`null::text`;
      const onSale = saleStatus
        ? sql<boolean>`${inArray(skus.id, this.activeProductSkuIds(trx))}`
        : sql<boolean>`null::boolean`;
      const barcode =
        optionSort === 'barcode_asc' || optionSort === 'barcode_desc'
          ? sql<string | null>`(${skuPrimaryBarcode})`
          : sql<string | null>`null::text`;

      const groupKey = sql<string>`case when ${skus.groupId} is null then 'sku:' || ${skus.id} else 'group:' || ${skus.groupId} end`;

      const rows = trx.$with('group_stock_rows').as(
        trx
          .select({
            groupKey: groupKey.as('group_key'),
            groupId: skus.groupId,
            groupName: sql<string>`coalesce(${skuGroups.name}, ${skus.name})`.as('group_name'),
            groupCode: sql<string | null>`${skuGroups.code}`.as('group_code'),
            skuId: v.skuId,
            skuName: skus.name,
            skuCode: skus.code,
            warehouseId: v.warehouseId,
            warehouseName: sql<string>`coalesce(${v.warehouseName}, '')`.as('warehouse_name'),
            shelfPosition: sql<string | null>`coalesce(${ledgerShelves.code}, ${skuShelfPositions.positionCode})`.as(
              'shelf_position',
            ),
            stockType: skus.stockType,
            onHandQty: v.onHandQty,
            defectiveQty: v.defectiveQty,
            inTransferQty: v.inTransferQty,
            returnedQty: v.returnedQty,
            // 셀메이트와 같은 가용 = 정상 재고 − 미발송. 예약은 가용만큼만 잡혀 재고 0 에 걸린 주문을 못 센다.
            availableQuantity: sql<number>`${v.onHandQty} - ${unshippedQuantity}`
              .mapWith(Number)
              .as('available_quantity'),
            unshippedQuantity: unshippedQuantity.as('unshipped_quantity'),
            safetyStock: replenishmentSkuOverrides.safetyStock,
            matchesFilters: sql<boolean>`${and(...matches) ?? sql`true`}`.as('matches_filters'),
            matchesKeyword: sql<boolean>`${keywordMatch ?? sql`true`}`.as('matches_keyword'),
            matchesKeyword2: sql<boolean>`${keywordMatch2 ?? sql`true`}`.as('matches_keyword2'),
            onSale: onSale.as('on_sale'),
            matchesRestock: sql<boolean>`${restockMatch ?? sql`true`}`.as('matches_restock'),
            skuCreatedAt: sql<Date>`${skus.createdAt}`.mapWith(skus.createdAt).as('sku_created_at'),
            supplierName: supplierName.as('supplier_name'),
            barcode: barcode.as('primary_barcode'),
          })
          .from(v)
          .innerJoin(skus, eq(skus.id, v.skuId))
          .leftJoin(skuGroups, eq(skuGroups.id, skus.groupId))
          .leftJoin(skuShelfPositions, eq(skuShelfPositions.skuId, v.skuId))
          .leftJoin(ledgerShelves, and(eq(ledgerShelves.skuId, v.skuId), eq(ledgerShelves.warehouseId, v.warehouseId)))
          .leftJoin(replenishmentSkuOverrides, eq(replenishmentSkuOverrides.skuId, v.skuId))
          .leftJoin(unshipped, and(eq(unshipped.skuId, v.skuId), eq(unshipped.warehouseId, v.warehouseId)))
          .where(
            and(
              warehouseId ? eq(v.warehouseId, warehouseId) : undefined,
              eq(skus.isDeleted, false),
              ...optionMatches,
              or(
                ne(v.onHandQty, 0),
                ne(v.defectiveQty, 0),
                ne(v.inTransferQty, 0),
                ne(v.returnedQty, 0),
                ne(v.reservedQty, 0),
                ne(v.inboundPendingQty, 0),
                ne(v.transferPendingQty, 0),
                gt(unshippedQuantity, 0),
                // 다 써서 0 이 된 옵션도 남긴다 — 그 창고에 원장 행이 있었으면 가용재고 없음·안정재고 미만에 걸려야 한다.
                sql`exists (select 1 from ${wmsTables.stockLedgers} where ${wmsTables.stockLedgers.skuId} = ${v.skuId} and ${wmsTables.stockLedgers.warehouseId} = ${v.warehouseId})`,
              ),
            ),
          ),
      );

      const isShort = sql`${rows.unshippedQuantity} > ${rows.onHandQty}`;
      const isBelowSafety = and(isNotNull(rows.safetyStock), lt(rows.availableQuantity, rows.safetyStock));
      const isEmpty = lte(rows.availableQuantity, 0);

      const queueConditions = {
        unshipped: gt(rows.unshippedQuantity, 0),
        shortage: isShort,
        below_safety_stock: isBelowSafety,
        out_of_stock: isEmpty,
        in_stock: gt(rows.onHandQty, 0),
        has_safety_stock: gt(rows.safetyStock, 0),
        negative: lt(rows.availableQuantity, 0),
        no_unshipped: eq(rows.unshippedQuantity, 0),
      };

      const soldOutConditions = {
        none: sql`not bool_or(${isEmpty})`,
        partial: sql`bool_or(${isEmpty}) and not bool_and(${isEmpty})`,
        all: sql`bool_and(${isEmpty})`,
      };
      const kstDayStart = (day: string) => sql`(${day}::date)::timestamp at time zone 'Asia/Seoul'`;
      const kstNextDayStart = (day: string) => sql`(${day}::date + 1)::timestamp at time zone 'Asia/Seoul'`;

      // 두 키워드는 상품 단위로 맞춘다 — 한 옵션이 첫 키워드, 형제 옵션이 두 번째 키워드에 맞아도 그 상품이 걸린다.
      const groupMatchesFilters =
        and(
          sql`bool_or(${rows.matchesFilters}) and bool_or(${rows.matchesKeyword}) and bool_or(${rows.matchesKeyword2})`,
          saleStatus === 'on_sale' ? sql`bool_or(${rows.onSale})` : undefined,
          saleStatus === 'not_on_sale' ? sql`not bool_or(${rows.onSale})` : undefined,
          soldOut ? soldOutConditions[soldOut] : undefined,
          registeredFrom ? sql`min(${rows.skuCreatedAt}) >= ${kstDayStart(registeredFrom)}` : undefined,
          registeredTo ? sql`min(${rows.skuCreatedAt}) < ${kstNextDayStart(registeredTo)}` : undefined,
          restockMatch ? sql`bool_or(${rows.matchesRestock})` : undefined,
        ) ?? sql`true`;

      const queueMatch = queue?.length ? and(...queue.map((q) => queueConditions[q])) : undefined;

      const groups = trx.$with('stock_groups').as(
        trx
          .select({
            groupKey: rows.groupKey,
            groupName: rows.groupName,
            // 불량·반품·이동 중 재고로는 못 보내므로 부족은 정상 재고(ON_HAND)와 비교한다.
            maxShortage: sql<number>`max(greatest(${rows.unshippedQuantity} - ${rows.onHandQty}, 0))`.as(
              'max_shortage',
            ),
            maxUnshipped: sql<number>`max(${rows.unshippedQuantity})`.as('max_unshipped'),
            registeredAt: sql<Date>`min(${rows.skuCreatedAt})`.as('registered_at'),
            supplierName: sql<string | null>`min(${rows.supplierName})`.as('group_supplier_name'),
            code: sql<string>`min(coalesce(${rows.groupCode}, ${rows.skuCode}))`.as('sort_code'),
            maxOnHand: sql<number>`max(${rows.onHandQty})`.as('max_on_hand'),
            totalOnHand: sql<number>`sum(${rows.onHandQty})`.as('total_on_hand'),
            totalUnshipped: sql<number>`sum(${rows.unshippedQuantity})`.as('total_unshipped'),
          })
          .from(rows)
          .groupBy(rows.groupKey, rows.groupName)
          // 검색·공급사·큐는 그룹을 고르고, 반환할 형제 SKU 행은 좁히지 않는다.
          .having(and(groupMatchesFilters, queueMatch ? sql`bool_or(${queueMatch})` : undefined)),
      );
      const [countResult] = await trx.with(unshipped, rows, groups).select({ total: count() }).from(groups);

      const totalQuantity = sql<number>`coalesce(sum(${rows.onHandQty}), 0)`.mapWith(Number);
      const listedRows = inArray(rows.groupKey, trx.select({ groupKey: groups.groupKey }).from(groups));
      const [totals] = includeCost
        ? await trx
            .with(unshipped, rows, groups, skuCosts)
            .select({
              totalQuantity,
              totalCostAmount:
                sql<number>`coalesce(sum(${rows.onHandQty} * coalesce(${skuCosts.unitCost}, 0)), 0)`.mapWith(Number),
            })
            .from(rows)
            .leftJoin(skuCosts, eq(skuCosts.skuId, rows.skuId))
            .where(listedRows)
        : await trx
            .with(unshipped, rows, groups)
            .select({ totalQuantity, totalCostAmount: sql<null>`null` })
            .from(rows)
            .where(listedRows);

      // 요약 카드 — 큐와 상관없이 창고·공급처·검색 조건 안의 전체 숫자.
      const [summary] = await trx
        .with(unshipped, rows)
        .select({
          unshippedProducts:
            sql<number>`count(distinct ${rows.groupKey}) filter (where ${rows.unshippedQuantity} > 0)`.mapWith(Number),
          shortageQuantity:
            sql<number>`coalesce(sum(greatest(${rows.unshippedQuantity} - ${rows.onHandQty}, 0)), 0)`.mapWith(Number),
          shortageOptions: sql<number>`count(*) filter (where ${isShort})`.mapWith(Number),
          belowSafetyOptions: sql<number>`count(*) filter (where ${isBelowSafety})`.mapWith(Number),
          emptyOptions: sql<number>`count(*) filter (where ${isEmpty})`.mapWith(Number),
        })
        .from(rows)
        // 카드를 누르면 상품(그룹) 단위로 형제 옵션까지 남으므로, 숫자도 검색·공급처에 걸린 상품의 옵션 전체로 센다.
        .where(
          sql`${rows.groupKey} in (select ${rows.groupKey} from ${rows} group by ${rows.groupKey} having ${groupMatchesFilters})`,
        );

      const byText = (column: SQLWrapper) => sql`${column} collate "C"`;
      const groupSorts: Record<StockSort, SQL[]> = {
        name_asc: [asc(byText(groups.groupName))],
        name_desc: [desc(byText(groups.groupName))],
        registered_asc: [asc(groups.registeredAt)],
        registered_desc: [desc(groups.registeredAt)],
        supplier_asc: [asc(byText(groups.supplierName))],
        code_asc: [asc(groups.code)],
        code_desc: [desc(groups.code)],
        option_stock_asc: [asc(groups.maxOnHand)],
        option_stock_desc: [desc(groups.maxOnHand)],
        product_stock_asc: [asc(groups.totalOnHand)],
        product_stock_desc: [desc(groups.totalOnHand)],
        unshipped_asc: [asc(groups.totalUnshipped)],
        unshipped_desc: [desc(groups.totalUnshipped)],
      };
      const optionSorts: Record<StockOptionSort, SQL[]> = {
        name_asc: [asc(byText(rows.skuName))],
        name_desc: [desc(byText(rows.skuName))],
        registered_asc: [asc(rows.skuCreatedAt)],
        registered_desc: [desc(rows.skuCreatedAt)],
        stock_asc: [asc(rows.onHandQty)],
        stock_desc: [desc(rows.onHandQty)],
        barcode_asc: [asc(rows.barcode)],
        barcode_desc: [sql`${rows.barcode} desc nulls last`],
      };
      // CTE 끼리 조인하면 drizzle 가 별칭 칸을 테이블 없이 써서("group_key" = "group_key") 모호해진다 — 두 번에 나눠 읽는다.
      const pageGroups = await trx
        .with(unshipped, rows, groups)
        .select({ groupKey: groups.groupKey })
        .from(groups)
        .orderBy(
          ...(sort ? groupSorts[sort] : [desc(groups.maxShortage), desc(groups.maxUnshipped)]),
          byText(groups.groupName),
          groups.groupKey,
        )
        .limit(limit)
        .offset((page - 1) * limit);
      const groupOrder = new Map(pageGroups.map((group, index) => [group.groupKey, index]));
      const pageSkuRows =
        groupOrder.size === 0
          ? []
          : (
              await trx
                .with(unshipped, rows)
                .select()
                .from(rows)
                .where(inArray(rows.groupKey, [...groupOrder.keys()]))
                .orderBy(
                  ...(optionSort ? optionSorts[optionSort] : []),
                  byText(rows.skuName),
                  rows.skuCode,
                  rows.warehouseName,
                  rows.warehouseId,
                )
            ).sort((a, b) => (groupOrder.get(a.groupKey) ?? 0) - (groupOrder.get(b.groupKey) ?? 0));

      const pageSkuIds = [...new Set(pageSkuRows.map((row) => row.skuId))];
      // 셀메이트 상품 사진 자리 — 스토어프론트와 같은 원천인 쇼핑몰 상품 대표 이미지. SKU 마다 매칭된 활성 상품 중 먼저 만든 것.
      const images =
        pageSkuIds.length === 0
          ? []
          : await trx
              .selectDistinctOn([productVariantSkuLinks.skuId], {
                skuId: productVariantSkuLinks.skuId,
                fileId: productImages.fileId,
                masterId: productMasterVersions.masterId,
              })
              .from(productVariantSkuLinks)
              .innerJoin(productMatchings, eq(productMatchings.id, productVariantSkuLinks.productMatchingId))
              .innerJoin(productMasterVariants, eq(productMasterVariants.variantId, productMatchings.variantId))
              .innerJoin(productMasterVersions, eq(productMasterVersions.id, productMasterVariants.versionId))
              .leftJoin(
                productImages,
                and(eq(productImages.versionId, productMasterVersions.id), eq(productImages.isPrimary, true)),
              )
              .where(
                and(
                  inArray(productVariantSkuLinks.skuId, pageSkuIds),
                  eq(productMasterVersions.status, 'active'),
                  isNull(productMasterVersions.deletedAt),
                ),
              )
              // 대표 이미지가 있는 상품을 먼저 고르고, 없으면 상품 링크만이라도 남긴다.
              .orderBy(
                productVariantSkuLinks.skuId,
                sql`${productImages.fileId} is null`,
                productMasterVersions.createdAt,
                productMasterVersions.id,
              );

      const variantLinks =
        pageSkuIds.length === 0
          ? []
          : await trx
              .selectDistinct({ skuId: productVariantSkuLinks.skuId, variantId: productMatchings.variantId })
              .from(productVariantSkuLinks)
              .innerJoin(productMatchings, eq(productMatchings.id, productVariantSkuLinks.productMatchingId))
              .where(inArray(productVariantSkuLinks.skuId, pageSkuIds))
              .orderBy(productVariantSkuLinks.skuId, productMatchings.variantId);
      const barcodeRows =
        pageSkuIds.length === 0
          ? []
          : await trx
              .select({ skuId: skuBarcodes.skuId, barcode: skuBarcodes.barcode })
              .from(skuBarcodes)
              .where(inArray(skuBarcodes.skuId, pageSkuIds))
              .orderBy(
                skuBarcodes.skuId,
                desc(skuBarcodes.isPrimary),
                asc(skuBarcodes.createdAt),
                asc(skuBarcodes.barcode),
              );

      const unitPrices = pageSkuIds.length === 0 ? [] : await this.singleSkuPrices(trx, pageSkuIds);
      const unitCosts = includeCost && pageSkuIds.length > 0 ? await this.skuCosts(trx, pageSkuIds) : [];
      const groupSuppliers =
        pageSkuIds.length === 0
          ? []
          : await trx
              .select({ groupKey, name: sql<string>`min(${suppliers.name})` })
              .from(skus)
              .innerJoin(skuSuppliers, eq(skuSuppliers.skuId, skus.id))
              .innerJoin(suppliers, eq(suppliers.id, skuSuppliers.supplierId))
              .where(inArray(skus.id, pageSkuIds))
              .groupBy(groupKey);
      const incomingBySkuWarehouse =
        pageSkuRows.length === 0 ? new Map<string, IncomingStock>() : await this.incomingStock(trx, pageSkuRows);

      return {
        data: groupStockSummaries(
          pageSkuRows,
          new Map(images.map((image) => [image.skuId, { fileId: image.fileId, masterId: image.masterId }])),
          collectBySku(variantLinks, (link) => link.variantId),
          collectBySku(barcodeRows, (row) => row.barcode),
          {
            unitPriceBySku: new Map(unitPrices.map((price) => [price.skuId, price.unitPrice])),
            unitCostBySku: new Map(unitCosts.map((cost) => [cost.skuId, cost.unitCost])),
            supplierNameByGroup: new Map(groupSuppliers.map((supplier) => [supplier.groupKey, supplier.name])),
            incomingBySkuWarehouse,
            usualShelfBySkuWarehouse: await this.usualShelvesByWarehouse(trx, pageSkuRows),
          },
        ),
        total: countResult?.total ?? 0,
        page,
        limit,
        summary: {
          unshippedProducts: summary?.unshippedProducts ?? 0,
          shortageQuantity: summary?.shortageQuantity ?? 0,
          shortageOptions: summary?.shortageOptions ?? 0,
          belowSafetyOptions: summary?.belowSafetyOptions ?? 0,
          emptyOptions: summary?.emptyOptions ?? 0,
          totalQuantity: totals?.totalQuantity ?? 0,
          totalCostAmount: totals?.totalCostAmount ?? null,
        },
      };
    }, tx);
  }

  private async incomingStock(
    trx: DbTx,
    rows: Array<{ skuId: string; warehouseId: string }>,
  ): Promise<Map<string, IncomingStock>> {
    const {
      productMatchings,
      productVariantSkuLinks,
      salesVariantPolicies,
      purchaseOrders: po,
      purchaseOrderLines: pol,
      inboundShipments: shipment,
      inboundShipmentLines: shipmentLine,
    } = wmsTables;
    const skuIds = [...new Set(rows.map((row) => row.skuId))];

    const manualRows = await trx
      .select({
        skuId: productVariantSkuLinks.skuId,
        date: salesVariantPolicies.restockDate,
        approximate: salesVariantPolicies.restockApproximate,
      })
      .from(productVariantSkuLinks)
      .innerJoin(productMatchings, eq(productMatchings.id, productVariantSkuLinks.productMatchingId))
      .innerJoin(salesVariantPolicies, eq(salesVariantPolicies.variantId, productMatchings.variantId))
      .where(and(inArray(productVariantSkuLinks.skuId, skuIds), isNotNull(salesVariantPolicies.restockDate)));
    const orderRows = await trx
      .select({
        skuId: pol.skuId,
        warehouseId: po.sourceWarehouseId,
        date: pol.expectedArrival,
        quantity: outstandingQtySql().mapWith(Number),
        approximate: sql<boolean>`${po.type} = 'foreign'`,
      })
      .from(pol)
      .innerJoin(po, eq(po.id, pol.poId))
      .where(and(inArray(pol.skuId, skuIds), outstandingLineWhere()));
    const shipmentRows = await trx
      .select({
        skuId: shipmentLine.skuId,
        warehouseId: shipment.warehouseId,
        date: shipment.expectedArrival,
        quantity: outstandingShipmentQtySql().mapWith(Number),
      })
      .from(shipmentLine)
      .innerJoin(shipment, eq(shipment.id, shipmentLine.shipmentId))
      .where(and(inArray(shipmentLine.skuId, skuIds), outstandingShipmentLineWhere()));

    const manualBySku = new Map<string, Array<{ date: string; approximate: boolean }>>();

    for (const { skuId, date, approximate } of manualRows) {
      if (date) {
        manualBySku.set(skuId, [...(manualBySku.get(skuId) ?? []), { date, approximate }]);
      }
    }

    const arrivalsByKey = new Map<string, Array<{ date: string | null; quantity: number; approximate: boolean }>>();

    for (const arrival of [...orderRows, ...shipmentRows.map((row) => ({ ...row, approximate: true }))]) {
      if (arrival.skuId) {
        const key = skuWarehouseKey(arrival.skuId, arrival.warehouseId);
        arrivalsByKey.set(key, [...(arrivalsByKey.get(key) ?? []), arrival]);
      }
    }

    const today = restockToday();

    return new Map(
      rows.map(({ skuId, warehouseId }) => {
        const key = skuWarehouseKey(skuId, warehouseId);

        return [
          key,
          incomingOf({ manual: manualBySku.get(skuId) ?? [], arrivals: arrivalsByKey.get(key) ?? [], today }),
        ];
      }),
    );
  }

  private skuCosts(trx: DbTx, skuIds?: string[]) {
    const { productMatchings, productVariantSkuLinks } = wmsTables;

    return trx
      .select({
        skuId: productVariantSkuLinks.skuId,
        unitCost: sql<number | null>`max(${productMasterVersions.supplyPrice})`.mapWith(Number).as('sku_unit_cost'),
      })
      .from(productVariantSkuLinks)
      .innerJoin(productMatchings, eq(productMatchings.id, productVariantSkuLinks.productMatchingId))
      .innerJoin(productMasterVariants, eq(productMasterVariants.variantId, productMatchings.variantId))
      .innerJoin(productMasterVersions, eq(productMasterVersions.id, productMasterVariants.versionId))
      .innerJoin(productMasters, eq(productMasters.id, productMasterVersions.masterId))
      .where(
        and(
          eq(productMasterVersions.status, 'active'),
          isNull(productMasterVersions.deletedAt),
          isNull(productMasters.deletedAt),
          skuIds ? inArray(productVariantSkuLinks.skuId, skuIds) : undefined,
        ),
      )
      .groupBy(productVariantSkuLinks.skuId);
  }

  private singleSkuPrices(trx: DbTx, skuIds: string[]) {
    const { productMatchings, productVariantSkuLinks } = wmsTables;
    const otherLinks = alias(productVariantSkuLinks, 'other_links');

    return trx
      .selectDistinctOn([productVariantSkuLinks.skuId], {
        skuId: productVariantSkuLinks.skuId,
        unitPrice: productVariantPriceCache.basePrice,
      })
      .from(productVariantSkuLinks)
      .innerJoin(productMatchings, eq(productMatchings.id, productVariantSkuLinks.productMatchingId))
      .innerJoin(productMasterVariants, eq(productMasterVariants.variantId, productMatchings.variantId))
      .innerJoin(productMasterVersions, eq(productMasterVersions.id, productMasterVariants.versionId))
      .innerJoin(productMasters, eq(productMasters.id, productMasterVersions.masterId))
      .innerJoin(productVariants, eq(productVariants.id, productMasterVariants.variantId))
      .innerJoin(
        productVariantPriceCache,
        and(
          eq(productVariantPriceCache.versionId, productMasterVersions.id),
          eq(productVariantPriceCache.variantId, productMasterVariants.variantId),
        ),
      )
      .where(
        and(
          inArray(productVariantSkuLinks.skuId, skuIds),
          eq(productVariantSkuLinks.quantity, 1),
          notExists(
            trx
              .select({ skuId: otherLinks.skuId })
              .from(otherLinks)
              .where(
                and(
                  eq(otherLinks.productMatchingId, productVariantSkuLinks.productMatchingId),
                  ne(otherLinks.skuId, productVariantSkuLinks.skuId),
                ),
              ),
          ),
          eq(productMasterVersions.status, 'active'),
          isNull(productMasterVersions.deletedAt),
          isNull(productMasters.deletedAt),
        ),
      )
      .orderBy(
        productVariantSkuLinks.skuId,
        productMasters.createdAt,
        productMasters.id,
        productVariants.createdAt,
        productVariants.id,
      );
  }

  async listStockSummarySuppliers(tx?: DbTx): Promise<StockSummarySuppliersResponseDto> {
    return this.dbService.run(async (trx) => {
      const { suppliers, skuSuppliers } = wmsTables;
      const data = await trx
        .selectDistinct({ id: suppliers.id, name: suppliers.name })
        .from(suppliers)
        .innerJoin(skuSuppliers, eq(skuSuppliers.supplierId, suppliers.id))
        .orderBy(suppliers.name, suppliers.id);

      return { data };
    }, tx);
  }

  private keywordMatch(
    trx: DbTx,
    by: StockSearchBy,
    keyword: string | undefined,
    locationMatch: (like: string) => SQL | undefined,
  ): SQL | undefined {
    const text = keyword?.trim();

    if (!text) {
      return undefined;
    }

    const { skus, skuBarcodes, skuSuppliers, suppliers } = wmsTables;
    const like = `%${text}%`;

    if (by === 'barcode') {
      return or(
        eq(skus.code, text),
        inArray(
          skus.id,
          trx.select({ skuId: skuBarcodes.skuId }).from(skuBarcodes).where(eq(skuBarcodes.barcode, text)),
        ),
      );
    }

    if (by === 'location') {
      return locationMatch(like);
    }

    if (by === 'supplier') {
      return inArray(
        skus.id,
        trx
          .select({ skuId: skuSuppliers.skuId })
          .from(skuSuppliers)
          .innerJoin(suppliers, eq(suppliers.id, skuSuppliers.supplierId))
          .where(ilike(suppliers.name, like)),
      );
    }

    const matchingProductSkus = this.activeProductSkuIds(trx, like);

    if (by === 'name') {
      return or(ilike(skus.name, like), inArray(skus.id, matchingProductSkus));
    }

    return or(ilike(skus.name, like), ilike(skus.code, like), inArray(skus.id, matchingProductSkus));
  }

  private activeProductSkuIds(trx: DbTx, nameLike?: string) {
    const { productMatchings, productVariantSkuLinks } = wmsTables;

    return trx
      .select({ skuId: productVariantSkuLinks.skuId })
      .from(productMasterVersions)
      .innerJoin(productMasterVariants, eq(productMasterVariants.versionId, productMasterVersions.id))
      .innerJoin(productMatchings, eq(productMatchings.variantId, productMasterVariants.variantId))
      .innerJoin(productVariantSkuLinks, eq(productVariantSkuLinks.productMatchingId, productMatchings.id))
      .where(
        and(
          nameLike ? ilike(productMasterVersions.name, nameLike) : undefined,
          eq(productMasterVersions.status, 'active'),
          isNull(productMasterVersions.deletedAt),
        ),
      );
  }

  async listUnshippedOrders(skuId: string, warehouseId: string, tx?: DbTx): Promise<UnshippedOrdersResponseDto> {
    return this.dbService.run(async (trx) => {
      const {
        fulfillmentOrderItems: foi,
        fulfillmentOrders: fo,
        salesOrders: so,
        shipmentLines,
        shipments,
      } = wmsTables;
      const rows = await trx
        .select({
          fulfillmentOrderItemId: foi.id,
          salesOrderId: so.id,
          orderNo: sql<string | null>`coalesce(${so.displayOrderNo}, ${so.channelOrderId})`,
          channelName: salesChannels.name,
          orderDate: so.orderDate,
          createdAt: fo.createdAt,
          customerName: so.customerName,
          remainingQuantity: remainingUnshippedQuantity,
          // 예약 정본은 상자 라인의 confirmed 예약이다 — FOI.reserved_qty 는 V2 출고에서 갱신되지 않는다.
          reservedQuantity: sql<number>`(
            select coalesce(sum(${wmsTables.stockReservations.quantity}), 0)
            from ${wmsTables.stockReservations}
            inner join ${shipmentLines} sl_r on sl_r.id = ${wmsTables.stockReservations.shipmentLineId}
            where sl_r.fulfillment_order_item_id = ${foi.id}
              and ${wmsTables.stockReservations.status} = 'confirmed'
          )`.mapWith(Number),
          shipmentStatus: shipments.status,
          shipmentQuantity: shipmentLines.qty,
          inspectedQuantity: shipmentLines.inspectedQty,
        })
        .from(foi)
        .innerJoin(fo, eq(fo.id, foi.fulfillmentOrderId))
        .leftJoin(so, eq(so.id, fo.salesOrderId))
        .leftJoin(salesChannels, eq(salesChannels.site, sql`${so.salesChannel}::text`))
        .leftJoin(shipmentLines, eq(shipmentLines.fulfillmentOrderItemId, foi.id))
        .leftJoin(shipments, eq(shipments.id, shipmentLines.shipmentId))
        .where(and(unshippedDemandPredicate, eq(foi.skuId, skuId), eq(fo.warehouseId, warehouseId)))
        .orderBy(sql`coalesce(${so.orderDate}, ${fo.createdAt})`, foi.id);

      return { items: unshippedOrders(rows, new Date()) };
    }, tx);
  }

  async getTotalBySku(
    skuId: string,
    tx?: DbTx,
  ): Promise<{
    skuId: string;
    totalRealQuantity: number;
    totalReservedQuantity: number;
    totalAvailableQuantity: number;
  }> {
    const summaries = await this.dbService.run(
      async (trx) => trx.select().from(wmsSchema.stockSummary).where(eq(wmsSchema.stockSummary.skuId, skuId)),
      tx,
    );

    const total = summaries.reduce(
      (acc, summary) => ({
        totalRealQuantity: acc.totalRealQuantity + physicalQuantity(summary),
        totalReservedQuantity: acc.totalReservedQuantity + summary.reservedQty,
        totalAvailableQuantity: acc.totalAvailableQuantity + summary.availableQty,
      }),
      { totalRealQuantity: 0, totalReservedQuantity: 0, totalAvailableQuantity: 0 },
    );

    return {
      skuId,
      ...total,
    };
  }

  private async usualShelvesByWarehouse(
    trx: DbTx,
    rows: readonly { skuId: string; warehouseId: string }[],
  ): Promise<Map<string, ResolvedShelf>> {
    const shelves = new Map<string, ResolvedShelf>();

    for (const warehouseId of new Set(rows.map((row) => row.warehouseId))) {
      const skuIds = rows.filter((row) => row.warehouseId === warehouseId).map((row) => row.skuId);

      for (const [skuId, shelf] of await resolveUsualShelves(trx, skuIds, warehouseId)) {
        shelves.set(skuWarehouseKey(skuId, warehouseId), shelf);
      }
    }

    return shelves;
  }

  async getBySkuAndWarehouse(skuId: string, warehouseId: string, tx?: DbTx) {
    const summary = await this.dbService.run(async (trx) => {
      const [row] = await trx
        .select()
        .from(wmsSchema.stockSummary)
        .where(and(eq(wmsSchema.stockSummary.skuId, skuId), eq(wmsSchema.stockSummary.warehouseId, warehouseId)))
        .limit(1);
      return row;
    }, tx);

    const details = await this.dbService.run(
      async (trx) =>
        trx
          .select({
            locationId: wmsTables.stockLedgers.locationId,
            locationCode: wmsTables.locations.code,
            locationName: wmsTables.locations.displayName,
            stockState: wmsTables.stockLedgers.stockState,
            quantity: wmsTables.stockLedgers.qty,
          })
          .from(wmsTables.stockLedgers)
          .leftJoin(wmsTables.locations, eq(wmsTables.stockLedgers.locationId, wmsTables.locations.id))
          .where(and(eq(wmsTables.stockLedgers.skuId, skuId), eq(wmsTables.stockLedgers.warehouseId, warehouseId)))
          .orderBy(sql`${wmsTables.locations.code} ASC NULLS LAST`, wmsTables.stockLedgers.stockState),
      tx,
    );

    const usualShelves = await this.dbService.run((trx) => resolveUsualShelves(trx, [skuId], warehouseId), tx);

    return {
      summary: summary
        ? {
            currentQuantity: physicalQuantity(summary),
            availableQuantity: summary.availableQty,
            reservedQuantity: summary.reservedQty,
            inboundPendingQuantity: summary.inboundPendingQty,
            outboundPendingQuantity: summary.onOrderQty,
            movingQuantity: summary.inTransferQty,
            defectiveQuantity: summary.defectiveQty,
            returnedQuantity: summary.returnedQty,
            lastUpdated: summary.lastCalculatedAt,
          }
        : null,
      details,
      ...usualShelfFields(usualShelves.get(skuId.toLowerCase())),
    };
  }

  async getLocationContents(locationId: string, tx?: DbTx): Promise<LocationContentsDto> {
    return this.dbService.run(async (trx) => {
      const [location] = await trx
        .select({
          id: wmsTables.locations.id,
          code: wmsTables.locations.code,
          warehouseId: wmsTables.locations.warehouseId,
        })
        .from(wmsTables.locations)
        .where(eq(wmsTables.locations.id, locationId))
        .limit(1);

      if (!location) {
        throw new NotFoundError(`Location not found: ${locationId}`);
      }

      const rows = await readLocationStockAvailability(trx, locationId, location.warehouseId);
      const skuIds = rows.map((row) => row.skuId);
      const imageFileIdsBySku = await readSkuImageFileIds(trx, skuIds);
      const barcodeBySku = await readPrimaryBarcodes(trx, skuIds);

      return {
        locationId: location.id,
        locationCode: location.code,
        warehouseId: location.warehouseId,
        items: rows.map((row) => ({
          ...row,
          imageFileIds: imageFileIdsBySku.get(row.skuId) ?? [],
          barcode: barcodeBySku.get(row.skuId) ?? null,
        })),
      };
    }, tx);
  }

  /**
   * 반품 검수에서 양품으로 판정돼 반품 기본존에 남은 판매 가능 재고. 선반으로 옮기는 일은 일반 이동이다.
   * 평소 선반은 상품에 하나뿐이라 다른 창고·사용 중지·시스템 로케이션이면 비워 둔다.
   */
  async getReturnZoneGoods(warehouseId: string, tx?: DbTx): Promise<ReturnZoneGoodsDto> {
    return this.dbService.run(async (trx) => {
      const [zone] = await trx
        .select({ id: wmsTables.locations.id, code: wmsTables.locations.code })
        .from(wmsTables.locations)
        .where(
          and(eq(wmsTables.locations.warehouseId, warehouseId), eq(wmsTables.locations.systemRole, 'return_default')),
        )
        .limit(1);
      if (!zone) throw new NotFoundError(`Return location not found in warehouse ${warehouseId}`);

      const goods = (await readLocationStockAvailability(trx, zone.id, warehouseId)).filter(
        (item) => item.stockState === 'ON_HAND' && item.generallyMovableQty > 0,
      );
      const usual = await resolveUsualShelves(
        trx,
        goods.map((item) => item.skuId),
        warehouseId,
      );

      return {
        locationId: zone.id,
        locationCode: zone.code,
        warehouseId,
        items: goods.map((item) => {
          const shelf = usual.get(item.skuId);

          return {
            skuId: item.skuId,
            skuCode: item.skuCode,
            skuName: item.skuName,
            quantity: item.generallyMovableQty,
            usualLocationId: shelf?.id ?? null,
            usualLocationCode: shelf?.id ? shelf.code : null,
            canRememberUsual: shelf?.canRemember ?? false,
          };
        }),
      };
    }, tx);
  }

  async getWarehouseShelves(warehouseId: string, tx?: DbTx): Promise<WarehouseShelvesDto> {
    return this.dbService.run(async (trx) => {
      const { locations, stockLedgers, skus } = wmsTables;
      const rows = await trx
        .select({
          locationId: locations.id,
          locationCode: locations.code,
          locationName: locations.displayName,
          isActive: locations.isActive,
          skuCount: countDistinct(stockLedgers.skuId),
          quantity: sql<number>`coalesce(sum(${stockLedgers.qty}), 0)::int`,
          skuNames: sql<
            string[]
          >`coalesce(array_agg(distinct ${skus.name} order by ${skus.name}) filter (where ${skus.name} is not null), '{}')`,
        })
        .from(locations)
        .leftJoin(stockLedgers, and(eq(stockLedgers.locationId, locations.id), gt(stockLedgers.qty, 0)))
        .leftJoin(skus, eq(skus.id, stockLedgers.skuId))
        .where(and(eq(locations.warehouseId, warehouseId), eq(locations.isSystem, false)))
        .groupBy(locations.id, locations.code, locations.displayName, locations.isActive)
        .having(or(eq(locations.isActive, true), gt(countDistinct(stockLedgers.skuId), 0)))
        .orderBy(locations.code);

      return { warehouseId, items: rows };
    }, tx);
  }

  async getLocationHistory(locationId: string, limit: number, tx?: DbTx): Promise<LocationHistoryDto> {
    return this.dbService.run(async (trx) => {
      const { locations, stockEvents, skus } = wmsTables;
      const [location] = await trx
        .select({ id: locations.id })
        .from(locations)
        .where(eq(locations.id, locationId))
        .limit(1);
      if (!location) throw new NotFoundError(`Location not found: ${locationId}`);

      const rows = await trx
        .select({
          eventId: stockEvents.id,
          occurredAt: stockEvents.occurredAt,
          transitionType: stockEvents.transitionType,
          skuId: stockEvents.skuId,
          skuCode: skus.code,
          skuName: skus.name,
          fromLocationId: stockEvents.fromLocationId,
          toLocationId: stockEvents.toLocationId,
          quantity: stockEvents.quantity,
          reason: stockEvents.reason,
          reversalOfEventId: stockEvents.reversalOfEventId,
        })
        .from(stockEvents)
        .innerJoin(skus, eq(skus.id, stockEvents.skuId))
        .where(
          and(
            or(eq(stockEvents.fromLocationId, locationId), eq(stockEvents.toLocationId, locationId)),
            eq(stockEvents.eventStatus, 'POSTED'),
            isNull(stockEvents.voidedByEventId),
          ),
        )
        .orderBy(desc(stockEvents.occurredAt), desc(stockEvents.recordedAt))
        .limit(limit);

      return {
        locationId,
        items: rows.map(({ fromLocationId, toLocationId, quantity, reversalOfEventId, ...row }) => {
          const into = toLocationId === locationId;
          const outOf = fromLocationId === locationId;

          return {
            ...row,
            quantity: into === outOf ? 0 : into ? quantity : -quantity,
            reversal: reversalOfEventId !== null,
          };
        }),
      };
    }, tx);
  }

  async getHistory(skuId: string, warehouseId?: string, startDate?: string, endDate?: string) {
    const events = await this.eventStore.getEventHistory(skuId, warehouseId, startDate, endDate);
    const lines = wmsTables.inboundReceiptLines;
    const memos = await this.dbService.run((trx) =>
      trx
        .select({ eventId: lines.eventId, memo: lines.memo })
        .from(lines)
        .where(and(eq(lines.skuId, skuId), isNotNull(lines.memo))),
    );
    const memoOf = new Map(memos.map((line) => [line.eventId, line.memo]));

    return events.map((event) => ({ ...event, memo: memoOf.get(event.id) ?? null }));
  }

  async listWarehouseEvents(query: StockEventListQueryDto, tx?: DbTx): Promise<StockEventListResponseDto> {
    const { warehouseId, from, to, type, search, page, limit } = query;
    const { start, end } = kstDayRange(from, to);

    return this.dbService.run(async (trx) => {
      const events = wmsTables.stockEvents;
      const skus = wmsTables.skus;
      const groups = wmsTables.skuGroups;
      const journals = wmsTables.stockJournals;
      const locations = wmsTables.locations;
      const keyword = search?.trim();

      const reason = sql`coalesce(${events.reason}, '')`;
      const manualOut = sql`(${events.transitionType} = 'ADJUST_DOWN' and (${reason} = ${MANUAL_OUT_REASON} or ${reason} like ${`${MANUAL_OUT_REASON_PREFIX}%`}))`;
      const ofType = inArray(events.transitionType, transitionsOf(type));
      const typeFilter =
        type === 'out' ? or(ofType, manualOut) : type === 'adjust' ? and(ofType, sql`not ${manualOut}`) : ofType;

      const conditions = and(
        eq(events.eventStatus, 'POSTED'),
        or(eq(events.fromWarehouseId, warehouseId), eq(events.toWarehouseId, warehouseId)),
        gte(events.occurredAt, start),
        lt(events.occurredAt, end),
        typeFilter,
        keyword ? or(ilike(skus.name, `%${keyword}%`), ilike(groups.name, `%${keyword}%`)) : undefined,
      );

      const sideLocationId = sql`case when ${events.toWarehouseId} = ${warehouseId} then ${events.toLocationId} else ${events.fromLocationId} end`;

      const rows = await trx
        .select({
          id: events.id,
          occurredAt: events.occurredAt,
          transitionType: events.transitionType,
          quantity: events.quantity,
          fromWarehouseId: events.fromWarehouseId,
          toWarehouseId: events.toWarehouseId,
          reason: events.reason,
          voidedByEventId: events.voidedByEventId,
          reversalOfEventId: events.reversalOfEventId,
          skuId: skus.id,
          skuName: skus.name,
          groupName: groups.name,
          locationCode: locations.code,
          locationName: placeName(locations),
          actorId: journals.actorId,
        })
        .from(events)
        .innerJoin(skus, eq(skus.id, events.skuId))
        .leftJoin(groups, eq(groups.id, skus.groupId))
        .leftJoin(journals, eq(journals.id, events.journalId))
        .leftJoin(locations, eq(locations.id, sideLocationId))
        .where(conditions)
        .orderBy(desc(events.occurredAt), desc(events.id))
        .limit(limit)
        .offset((page - 1) * limit);

      const [counted] = await trx
        .select({ total: count() })
        .from(events)
        .innerJoin(skus, eq(skus.id, events.skuId))
        .leftJoin(groups, eq(groups.id, skus.groupId))
        .where(conditions);

      const ids = rows.map((row) => row.id);
      const reversals = ids.length
        ? await trx
            .select({ reversalOfEventId: events.reversalOfEventId })
            .from(events)
            .where(inArray(events.reversalOfEventId, ids))
        : [];
      const reversedIds = new Set(reversals.flatMap((row) => (row.reversalOfEventId ? [row.reversalOfEventId] : [])));

      const receiptLines = wmsTables.inboundReceiptLines;
      const linked = ids.length
        ? await trx
            .select({
              eventId: receiptLines.eventId,
              receiptId: receiptLines.receiptId,
              lineId: receiptLines.id,
              memo: receiptLines.memo,
            })
            .from(receiptLines)
            .where(inArray(receiptLines.eventId, ids))
        : [];
      const receiptLinks = new Map<string, ReceiptLineLink>();

      for (const { eventId, receiptId, lineId, memo } of linked) {
        if (eventId && !receiptLinks.has(eventId)) {
          receiptLinks.set(eventId, { receiptId, lineId, memo });
        }
      }

      return { data: toStockEventListRows(rows, warehouseId, reversedIds, receiptLinks), total: counted?.total ?? 0 };
    }, tx);
  }

  async getSkuSummary(skuId: string, tx?: DbTx): Promise<SkuStockSummaryDto> {
    return this.dbService.run(async (trx) => {
      const [sku] = await trx.select().from(wmsTables.skus).where(eq(wmsTables.skus.id, skuId)).limit(1);

      if (!sku) {
        throw new NotFoundError(`SKU with ID ${skuId} not found`);
      }

      const summaries = await trx.select().from(wmsSchema.stockSummary).where(eq(wmsSchema.stockSummary.skuId, skuId));

      const warehouseIds = summaries.map((s) => s.warehouseId);
      const warehouses = warehouseIds.length
        ? await trx.select().from(wmsTables.warehouses).where(inArray(wmsTables.warehouses.id, warehouseIds))
        : [];

      const warehouseMap = new Map(warehouses.map((w) => [w.id, w]));

      const warehouseStocks = summaries.map((summary) => ({
        warehouseId: summary.warehouseId,
        warehouseName: warehouseMap.get(summary.warehouseId)?.name || 'Unknown Warehouse',
        realQuantity: physicalQuantity(summary),
        reservedQuantity: summary.reservedQty,
        availableQuantity: summary.availableQty,
      }));

      const totals = summaries.reduce(
        (acc, summary) => ({
          totalRealQuantity: acc.totalRealQuantity + physicalQuantity(summary),
          totalReservedQuantity: acc.totalReservedQuantity + summary.reservedQty,
          totalAvailableQuantity: acc.totalAvailableQuantity + summary.availableQty,
        }),
        { totalRealQuantity: 0, totalReservedQuantity: 0, totalAvailableQuantity: 0 },
      );

      return {
        skuId: sku.id,
        skuName: sku.name,
        skuCode: sku.code,
        ...totals,
        warehouseStocks,
      };
    }, tx);
  }
}
