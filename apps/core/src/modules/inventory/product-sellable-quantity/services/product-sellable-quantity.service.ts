import { randomUUID } from 'crypto';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { CronExpression } from '@nestjs/schedule';
import { CronOnce } from '@app/cron-once';
import { AnyTx, DbService, InjectTypedDb, TxFor } from '@app/db';
import { and, desc, eq, inArray, isNotNull, isNull, lte, or, sql, gte } from 'drizzle-orm';
import { INVENTORY_STREAM } from '@packages/event-contracts/streams';
import { InjectPublisher, PublisherFor } from '@app/events';
import { ProductSellableQuantityChangedPayload } from '@packages/event-contracts';
import { MergedSchema } from '../../../../platform/database/merged-schema';
import {
  productMasters,
  productMasterVariants,
  productMasterVersions,
  productVariants,
} from '../../../catalog/schema/catalog.schema';
import { stockSummary, wmsTables } from '../../schema/inventory.schema';
import { inSellableWarehouse } from '../../shared/availability/sellable-warehouses';
import { StockKeyRef } from '../../shared/ports/stock-allocation.port';
import {
  calculateProductSellableQuantity,
  ProductSellableQuantityInput,
  ProductSellableQuantityResult,
} from './product-sellable-quantity.calculator';

import { outstandingLineWhere } from '../../procurement/services/purchase-order-outstanding.sql';
import { outstandingShipmentLineWhere } from '../../inbound-shipment/services/inbound-shipment-outstanding.sql';
import { resolveRestockSchedule, restockToday, RestockArrival } from './product-restock';
import { lockProductVariants } from './product-variant-lock';

type MergedTx = TxFor<MergedSchema>;

export type SoldOutState = 'none' | 'partial' | 'all';

export type OnHandChange = StockKeyRef & { delta: number; transferredFrom?: string };

export interface RecalculateOptions {
  onHandChanges?: OnHandChange[];
}

// 목록의 품절 배지로 집계할 '실제 품절' 사유. 설정 미완(매칭없음 등)/판매기간/비활성은 제외.
// 품절 판정 사유의 단일 정의 — 재고 통계(stock-valuation)도 이 목록을 쓴다.
export const SOLD_OUT_REASONS = new Set(['MANUAL_OUT_OF_STOCK', 'INSUFFICIENT_COMPONENT_STOCK']);

@Injectable()
export class ProductSellableQuantityService {
  private readonly logger = new Logger(ProductSellableQuantityService.name);
  private isRefreshingSalesPeriodProjections = false;
  private isRefreshingRestockProjections = false;

  constructor(
    @InjectTypedDb<MergedSchema>()
    private readonly dbService: DbService<MergedSchema>,
    @InjectPublisher(INVENTORY_STREAM)
    private readonly inventory: PublisherFor<typeof INVENTORY_STREAM>,
  ) {}

  async getByVariantId(variantId: string, tx?: AnyTx): Promise<ProductSellableQuantityResult> {
    const [projection] = await this.getByVariantIds([variantId], tx);

    if (!projection) {
      throw new NotFoundException(`Variant not found: ${variantId}`);
    }

    return projection;
  }

  /**
   * `soldBySku` 는 이미 팔렸지만 예약되지 않은 SKU 수량이다. 주면 가용 수량에서 뺀 뒤 계산한다 — 외부 마켓에 보낼
   * 수량만 쓴다(#1246). 안 주면 투영·이벤트와 같은 값이다.
   */
  async getByVariantIds(
    variantIds: string[],
    tx?: AnyTx,
    options: { soldBySku?: ReadonlyMap<string, number> } = {},
  ): Promise<ProductSellableQuantityResult[]> {
    const uniqueVariantIds = [...new Set(variantIds.filter(Boolean))];

    if (uniqueVariantIds.length === 0) {
      return [];
    }

    return this.dbService.run(
      async (trx) => {
        const variantRows = await trx
          .select({
            id: productVariants.id,
            status: productVariants.status,
          })
          .from(productVariants)
          .where(inArray(productVariants.id, uniqueVariantIds));

        if (variantRows.length === 0) {
          return [];
        }

        const existingVariantIds = variantRows.map((variant) => variant.id);

        const activeVersions = await trx
          .select({
            variantId: productMasterVariants.variantId,
            masterId: productMasterVariants.masterId,
            versionId: productMasterVariants.versionId,
            salesStartDate: productMasterVersions.salesStartDate,
            salesEndDate: productMasterVersions.salesEndDate,
          })
          .from(productMasterVariants)
          .innerJoin(productMasterVersions, eq(productMasterVariants.versionId, productMasterVersions.id))
          .innerJoin(productMasters, eq(productMasterVariants.masterId, productMasters.id))
          .where(
            and(
              inArray(productMasterVariants.variantId, existingVariantIds),
              eq(productMasterVersions.status, 'active'),
              isNull(productMasterVersions.deletedAt),
              isNull(productMasters.deletedAt),
            ),
          )
          .orderBy(desc(productMasterVersions.updatedAt), desc(productMasterVersions.createdAt));

        const matchingRows = await trx
          .select({
            id: wmsTables.productMatchings.id,
            variantId: wmsTables.productMatchings.variantId,
            status: wmsTables.productMatchings.status,
            strategy: wmsTables.productMatchings.strategy,
            preStockSellable: wmsTables.productMatchings.preStockSellable,
            alwaysSellableZeroStock: wmsTables.productMatchings.alwaysSellableZeroStock,
          })
          .from(wmsTables.productMatchings)
          .where(inArray(wmsTables.productMatchings.variantId, existingVariantIds));

        const policyRows = await trx
          .select({
            variantId: wmsTables.salesVariantPolicies.variantId,
            availabilityOverride: wmsTables.salesVariantPolicies.availabilityOverride,
            comingSoonDate: wmsTables.salesVariantPolicies.comingSoonDate,
            restockDate: wmsTables.salesVariantPolicies.restockDate,
            restockApproximate: wmsTables.salesVariantPolicies.restockApproximate,
            discontinuing: wmsTables.salesVariantPolicies.discontinuing,
          })
          .from(wmsTables.salesVariantPolicies)
          .where(inArray(wmsTables.salesVariantPolicies.variantId, existingVariantIds));

        const matchingIds = matchingRows.map((matching) => matching.id);
        const linkRows =
          matchingIds.length > 0
            ? await trx
                .select({
                  productMatchingId: wmsTables.productVariantSkuLinks.productMatchingId,
                  skuId: wmsTables.productVariantSkuLinks.skuId,
                  quantity: wmsTables.productVariantSkuLinks.quantity,
                  stockType: wmsTables.skus.stockType,
                })
                .from(wmsTables.productVariantSkuLinks)
                .leftJoin(wmsTables.skus, eq(wmsTables.skus.id, wmsTables.productVariantSkuLinks.skuId))
                .where(inArray(wmsTables.productVariantSkuLinks.productMatchingId, matchingIds))
            : [];

        const skuIds = [...new Set(linkRows.map((link) => link.skuId))];
        const stockRows =
          skuIds.length > 0
            ? await trx
                .select({
                  skuId: stockSummary.skuId,
                  // 창고별로 먼저 0 으로 자른 뒤 합산한다. 합산 후 자르면(GREATEST(SUM(..)))
                  // 한 창고의 음수 available(과다 예약/이동중)이 다른 창고의 실재고를 상쇄해
                  // 팔 수 있는 재고가 0 으로 사라진다.
                  availableQuantity: sql<number>`COALESCE(SUM(GREATEST(${stockSummary.availableQty}, 0)), 0)::int`,
                })
                .from(stockSummary)
                // 비판매 창고(해외 등) 재고는 실판매 게이트에 들어가면 안 된다 — 판정은
                // sellable-warehouses.ts 가 소유한다.
                .where(and(inArray(stockSummary.skuId, skuIds), inSellableWarehouse(stockSummary.warehouseId)))
                .groupBy(stockSummary.skuId)
            : [];

        const today = restockToday();
        const pol = wmsTables.purchaseOrderLines;
        const po = wmsTables.purchaseOrders;
        const arrivalRows =
          matchingIds.length > 0
            ? await trx
                .select({
                  variantId: wmsTables.productMatchings.variantId,
                  expectedArrival: pol.expectedArrival,
                  approximate: sql<boolean>`${po.type} = 'foreign'`,
                })
                .from(pol)
                .innerJoin(po, eq(po.id, pol.poId))
                .innerJoin(wmsTables.productVariantSkuLinks, eq(wmsTables.productVariantSkuLinks.skuId, pol.skuId))
                .innerJoin(
                  wmsTables.productMatchings,
                  eq(wmsTables.productMatchings.id, wmsTables.productVariantSkuLinks.productMatchingId),
                )
                .where(
                  and(
                    inArray(wmsTables.productMatchings.variantId, existingVariantIds),
                    outstandingLineWhere(),
                    gte(pol.expectedArrival, today),
                  ),
                )
            : [];
        // 선적 «오는 중» 줄 — 선적 날짜는 항상 대략(approximate)이다
        const shipmentLine = wmsTables.inboundShipmentLines;
        const shipment = wmsTables.inboundShipments;
        const shipmentArrivalRows =
          matchingIds.length > 0
            ? await trx
                .select({
                  variantId: wmsTables.productMatchings.variantId,
                  expectedArrival: shipment.expectedArrival,
                })
                .from(shipmentLine)
                .innerJoin(shipment, eq(shipment.id, shipmentLine.shipmentId))
                .innerJoin(
                  wmsTables.productVariantSkuLinks,
                  eq(wmsTables.productVariantSkuLinks.skuId, shipmentLine.skuId),
                )
                .innerJoin(
                  wmsTables.productMatchings,
                  eq(wmsTables.productMatchings.id, wmsTables.productVariantSkuLinks.productMatchingId),
                )
                .where(
                  and(
                    inArray(wmsTables.productMatchings.variantId, existingVariantIds),
                    outstandingShipmentLineWhere(),
                    isNotNull(shipment.expectedArrival),
                    gte(shipment.expectedArrival, today),
                    inSellableWarehouse(shipment.warehouseId),
                  ),
                )
            : [];
        const arrivalsByVariant = new Map<string, RestockArrival[]>();

        for (const arrival of arrivalRows) {
          if (!arrival.expectedArrival) continue;

          const arrivals = arrivalsByVariant.get(arrival.variantId) ?? [];
          arrivals.push({
            expectedArrival: arrival.expectedArrival,
            approximate: arrival.approximate,
            source: 'purchase_order',
          });
          arrivalsByVariant.set(arrival.variantId, arrivals);
        }

        for (const arrival of shipmentArrivalRows) {
          if (!arrival.expectedArrival) continue;

          const arrivals = arrivalsByVariant.get(arrival.variantId) ?? [];
          arrivals.push({ expectedArrival: arrival.expectedArrival, approximate: true, source: 'inbound_shipment' });
          arrivalsByVariant.set(arrival.variantId, arrivals);
        }

        const variantMap = new Map(variantRows.map((variant) => [variant.id, variant]));
        const activeVersionMap = new Map<string, (typeof activeVersions)[number]>();
        for (const activeVersion of activeVersions) {
          if (!activeVersionMap.has(activeVersion.variantId)) {
            activeVersionMap.set(activeVersion.variantId, activeVersion);
          }
        }

        const matchingMap = new Map(matchingRows.map((matching) => [matching.variantId, matching]));
        const policyMap = new Map(policyRows.map((policy) => [policy.variantId, policy]));
        const linksByMatchingId = new Map<string, typeof linkRows>();
        for (const link of linkRows) {
          const links = linksByMatchingId.get(link.productMatchingId) ?? [];
          links.push(link);
          linksByMatchingId.set(link.productMatchingId, links);
        }

        const availableBySkuId = new Map(
          stockRows.map((stock) => [
            stock.skuId,
            Math.max(0, Number(stock.availableQuantity ?? 0) - (options.soldBySku?.get(stock.skuId) ?? 0)),
          ]),
        );

        return uniqueVariantIds
          .map((variantId) => {
            const variant = variantMap.get(variantId);

            if (!variant) {
              return null;
            }

            const activeVersion = activeVersionMap.get(variantId);
            const matching = matchingMap.get(variantId);
            const policy = policyMap.get(variantId);
            const links = matching ? (linksByMatchingId.get(matching.id) ?? []) : [];

            const input: ProductSellableQuantityInput = {
              variantId,
              variantStatus: variant.status,
              activeVersion: activeVersion
                ? {
                    masterId: activeVersion.masterId,
                    versionId: activeVersion.versionId,
                    salesStartDate: activeVersion.salesStartDate,
                    salesEndDate: activeVersion.salesEndDate,
                  }
                : null,
              matching: matching
                ? {
                    id: matching.id,
                    status: matching.status,
                    strategy: matching.strategy,
                    preStockSellable: matching.preStockSellable,
                    alwaysSellableZeroStock: matching.alwaysSellableZeroStock,
                  }
                : null,
              availabilityOverride: policy?.availabilityOverride ?? null,
              comingSoonDate: policy?.comingSoonDate ?? null,
              discontinuing: policy?.discontinuing ?? false,
              components: links.map((link) => ({
                skuId: link.skuId,
                requiredQuantity: link.quantity,
                availableQuantity: availableBySkuId.get(link.skuId) ?? 0,
                stockType: link.stockType ?? undefined,
              })),
            };

            const projection = calculateProductSellableQuantity(input);

            return {
              ...projection,
              ...resolveRestockSchedule(
                policy,
                arrivalsByVariant.get(variantId) ?? [],
                projection.stockBoundQuantity,
                today,
              ),
            };
          })
          .filter((projection) => projection !== null);
      },
      tx as MergedTx | undefined,
    );
  }

  /**
   * versionId별 품절 상태를 실시간 계산한다 (상품 목록 요약용).
   * 각 version 의 품목을 모아 getByVariantIds 로 한 번에 판정(품목 수 무관 상수 쿼리)한 뒤
   * version 기준으로 집계한다.
   * 품절성 사유(수동품절/재고부족)만 세고, 매칭없음 등 설정 미완은 제외한다.
   * - 'all': 모든 품목이 품절 (전체 품절)
   * - 'partial': 일부 품목만 품절 (부분 품절)
   * - 'none': 품절인 품목 없음 / 품목 없음
   * 판정 결과가 없는 version 은 Map 에 담기지 않으므로 호출부에서 'none' 으로 취급한다.
   */
  async getSoldOutStateByVersionIds(versionIds: string[], tx?: AnyTx): Promise<Map<string, SoldOutState>> {
    const uniqueVersionIds = [...new Set(versionIds.filter(Boolean))];
    const result = new Map<string, SoldOutState>();

    if (uniqueVersionIds.length === 0) {
      return result;
    }

    return this.dbService.run(
      async (trx) => {
        const variantRows = await trx
          .select({
            variantId: productMasterVariants.variantId,
            versionId: productMasterVariants.versionId,
          })
          .from(productMasterVariants)
          .where(inArray(productMasterVariants.versionId, uniqueVersionIds));

        if (variantRows.length === 0) {
          return result;
        }

        // 품목→목록 versionId 매핑 (getByVariantIds 가 내부적으로 active 버전을 다시 풀지만,
        // 목록에 뜬 version 기준으로 집계해야 하므로 여기서 잡은 versionId 를 쓴다)
        const versionIdByVariant = new Map(variantRows.map((row) => [row.variantId, row.versionId]));
        const projections = await this.getByVariantIds([...versionIdByVariant.keys()], trx);

        // 실제 '품절성' 사유만 품절로 집계한다. 매칭없음/판매기간아님/비활성 같은
        // '설정 미완/판매 안 함' 상태는 품절이 아니므로 제외한다
        // (예: 선판매 켰지만 매칭 전 → MATCHING_MISSING → 품절 아님).
        const agg = new Map<string, { total: number; soldOut: number }>();
        for (const projection of projections) {
          const versionId = versionIdByVariant.get(projection.variantId);
          if (!versionId) continue;
          const bucket = agg.get(versionId) ?? { total: 0, soldOut: 0 };
          bucket.total += 1;
          if (SOLD_OUT_REASONS.has(projection.reason)) bucket.soldOut += 1;
          agg.set(versionId, bucket);
        }

        for (const [versionId, { total, soldOut }] of agg) {
          result.set(versionId, soldOut === 0 ? 'none' : soldOut === total ? 'all' : 'partial');
        }

        return result;
      },
      tx as MergedTx | undefined,
    );
  }

  async recalculateAndPublishForVariant(
    variantId: string,
    tx?: AnyTx,
    options: RecalculateOptions = {},
  ): Promise<{ projection: ProductSellableQuantityResult | null; published: boolean }> {
    return this.dbService.run(
      async (trx) => {
        await lockProductVariants(trx, [variantId]);

        let projection: ProductSellableQuantityResult;
        try {
          projection = await this.getByVariantId(variantId, trx);
        } catch (error) {
          if (error instanceof NotFoundException) {
            return { projection: null, published: false };
          }
          throw error;
        }

        const previous = await trx.query.productSellableQuantityProjections.findFirst({
          where: eq(wmsTables.productSellableQuantityProjections.variantId, variantId),
        });

        // 입고로 실재고가 붙는 순간 출시예정 플래그를 걷는다 (ADR-0028). 남겨두면 두 가지가 샌다 —
        // 선판매·항상판매가 계속 눌린 채로 있고, 나중에 진짜 품절됐을 때 "곧 출시 예정"이 되살아난다.
        // void 매칭은 실재고가 없어 여기 걸리지 않으므로 관리자가 직접 체크를 풀어야 한다.
        if (projection.masterId && (await this.hasReceivedFirstStock(variantId, options.onHandChanges ?? [], trx))) {
          await trx
            .update(wmsTables.salesVariantPolicies)
            .set({
              restockDate: null,
              restockApproximate: false,
              ...(projection.availabilityOverride === 'coming_soon'
                ? { availabilityOverride: null, comingSoonDate: null }
                : {}),
              updatedAt: new Date(),
            })
            .where(eq(wmsTables.salesVariantPolicies.variantId, variantId));
          projection = await this.getByVariantId(variantId, trx);
        }

        if (previous?.restockCalculatedAt && !hasProductSellableQuantityProjectionChanged(projection, previous)) {
          return { projection, published: false };
        }

        const now = new Date();
        await trx
          .insert(wmsTables.productSellableQuantityProjections)
          .values({
            variantId: projection.variantId,
            masterId: projection.masterId,
            versionId: projection.versionId,
            matchingId: projection.matchingId,
            sellableQuantity: projection.sellableQuantity,
            stockBoundQuantity: projection.stockBoundQuantity,
            isSellable: projection.isSellable,
            reason: projection.reason,
            comingSoonDate: projection.comingSoonDate,
            discontinuing: projection.discontinuing,
            unlimitedStock: projection.unlimitedStock,
            inboundDate: projection.inboundDate ?? null,
            inboundApproximate: projection.inboundApproximate ?? false,
            restockCalculatedAt: now,
            calculatedAt: projection.calculatedAt,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: wmsTables.productSellableQuantityProjections.variantId,
            set: {
              masterId: projection.masterId,
              versionId: projection.versionId,
              matchingId: projection.matchingId,
              sellableQuantity: projection.sellableQuantity,
              stockBoundQuantity: projection.stockBoundQuantity,
              isSellable: projection.isSellable,
              reason: projection.reason,
              comingSoonDate: projection.comingSoonDate,
              discontinuing: projection.discontinuing,
              unlimitedStock: projection.unlimitedStock,
              inboundDate: projection.inboundDate ?? null,
              inboundApproximate: projection.inboundApproximate ?? false,
              restockCalculatedAt: now,
              calculatedAt: projection.calculatedAt,
              updatedAt: now,
            },
          });

        // masterId 가 없으면(NOT_ACTIVE_VERSION — 죽은 버전에 남은 매칭) 소비자가 Medusa 상품을
        // 특정할 수 없어 반드시 실패한다. 프로젝션은 남기되 발행은 건너뛴다.
        if (!projection.masterId) {
          return { projection, published: false };
        }

        await this.inventory.enqueue(
          {
            // 판매가능수량 변경은 variant 당 여러 번이 정당해 자연 멱등키가 없다 —
            // 호출마다 고유 키로 topicless 시절의 무중복 동작을 유지한다.
            idempotencyKey: `psq-changed:${projection.variantId}:${randomUUID()}`,
            eventType: 'ProductSellableQuantityChanged',
            aggregateId: projection.variantId,
            // aggregateId 와 같은 값이지만 명시한다 — 이 스트림에는 파생 함수가 없고,
            // 재고 이벤트는 `skuId` 로 파티션되므로 "기본값이 우연히 맞다" 에 기대지 않는다.
            partitionKey: projection.variantId,
            payload: toProductSellableQuantityChangedPayload(projection),
          },
          trx,
        );

        return { projection, published: true };
      },
      tx as MergedTx | undefined,
    );
  }

  private async hasReceivedFirstStock(variantId: string, changes: OnHandChange[], tx: MergedTx): Promise<boolean> {
    if (!changes.some((change) => change.delta > 0)) {
      return false;
    }

    const links = await tx
      .select({ skuId: wmsTables.productVariantSkuLinks.skuId, quantity: wmsTables.productVariantSkuLinks.quantity })
      .from(wmsTables.productVariantSkuLinks)
      .innerJoin(
        wmsTables.productMatchings,
        eq(wmsTables.productVariantSkuLinks.productMatchingId, wmsTables.productMatchings.id),
      )
      .where(
        and(
          eq(wmsTables.productMatchings.variantId, variantId),
          eq(wmsTables.productMatchings.status, 'matched'),
          eq(wmsTables.productMatchings.strategy, 'variant'),
        ),
      );
    const linkedSkuIds = new Set(links.map((link) => link.skuId));
    const linkedChanges = changes.filter((change) => linkedSkuIds.has(change.skuId));

    if (!linkedChanges.some((change) => change.delta > 0)) {
      return false;
    }

    const sellableRows = await tx
      .select({ id: wmsTables.warehouses.id })
      .from(wmsTables.warehouses)
      .where(inSellableWarehouse(wmsTables.warehouses.id));
    const sellableIds = new Set(sellableRows.map((row) => row.id));
    const addedBySku = new Map<string, number>();

    for (const change of linkedChanges) {
      const wasSellable = change.transferredFrom !== undefined && sellableIds.has(change.transferredFrom);

      if (sellableIds.has(change.warehouseId) && !wasSellable) {
        addedBySku.set(change.skuId, (addedBySku.get(change.skuId) ?? 0) + change.delta);
      }
    }

    if (![...addedBySku.values()].some((added) => added > 0)) {
      return false;
    }

    const onHandRows = await tx
      .select({
        skuId: wmsTables.stockLedgers.skuId,
        onHand: sql<number>`COALESCE(SUM(${wmsTables.stockLedgers.qty}), 0)::int`,
      })
      .from(wmsTables.stockLedgers)
      .where(
        and(
          inArray(wmsTables.stockLedgers.skuId, [...linkedSkuIds]),
          eq(wmsTables.stockLedgers.stockState, 'ON_HAND'),
          inSellableWarehouse(wmsTables.stockLedgers.warehouseId),
        ),
      )
      .groupBy(wmsTables.stockLedgers.skuId);
    const onHandBySku = new Map(onHandRows.map((row) => [row.skuId, row.onHand]));
    const setsOf = (quantityOf: (skuId: string) => number) =>
      Math.min(...links.map((link) => Math.floor(quantityOf(link.skuId) / Math.max(1, link.quantity))));
    const now = setsOf((skuId) => onHandBySku.get(skuId) ?? 0);
    const before = setsOf((skuId) => (onHandBySku.get(skuId) ?? 0) - (addedBySku.get(skuId) ?? 0));

    return before <= 0 && now > 0;
  }

  async recalculateAndPublishForVariants(
    variantIds: string[],
    tx?: AnyTx,
    options: RecalculateOptions = {},
  ): Promise<Array<{ projection: ProductSellableQuantityResult | null; published: boolean }>> {
    const uniqueVariantIds = [...new Set(variantIds.filter(Boolean))].sort((a, b) => a.localeCompare(b));

    if (uniqueVariantIds.length === 0) {
      return [];
    }

    return this.dbService.run(
      async (trx) => {
        const results: Array<{ projection: ProductSellableQuantityResult | null; published: boolean }> = [];
        for (const variantId of uniqueVariantIds) {
          results.push(await this.recalculateAndPublishForVariant(variantId, trx, options));
        }
        return results;
      },
      tx as MergedTx | undefined,
    );
  }

  async recalculateAndPublishForVersion(
    versionId: string,
    tx?: AnyTx,
  ): Promise<Array<{ projection: ProductSellableQuantityResult | null; published: boolean }>> {
    return this.dbService.run(
      async (trx) => {
        const rows = await trx
          .select({ variantId: productMasterVariants.variantId })
          .from(productMasterVariants)
          .where(eq(productMasterVariants.versionId, versionId));

        return this.recalculateAndPublishForVariants(
          rows.map((row) => row.variantId),
          trx,
        );
      },
      tx as MergedTx | undefined,
    );
  }

  async recalculateAndPublishForSku(skuId: string, tx?: AnyTx, options: RecalculateOptions = {}) {
    return this.recalculateAndPublishForSkus([skuId], tx, options);
  }

  async recalculateAndPublishForSkus(
    skuIds: string[],
    tx?: AnyTx,
    options: RecalculateOptions = {},
  ): Promise<Array<{ projection: ProductSellableQuantityResult | null; published: boolean }>> {
    const uniqueSkuIds = [...new Set(skuIds.filter(Boolean))];
    if (uniqueSkuIds.length === 0) return [];

    return this.dbService.run(
      async (trx) => {
        const rows = await trx
          .select({ variantId: wmsTables.productMatchings.variantId })
          .from(wmsTables.productVariantSkuLinks)
          .innerJoin(
            wmsTables.productMatchings,
            eq(wmsTables.productVariantSkuLinks.productMatchingId, wmsTables.productMatchings.id),
          )
          .where(inArray(wmsTables.productVariantSkuLinks.skuId, uniqueSkuIds));

        return this.recalculateAndPublishForVariants(
          rows.map((row) => row.variantId),
          trx,
          options,
        );
      },
      tx as MergedTx | undefined,
    );
  }

  async recalculateAndPublishForMaster(
    masterId: string,
    tx?: AnyTx,
  ): Promise<Array<{ projection: ProductSellableQuantityResult | null; published: boolean }>> {
    return this.dbService.run(
      async (trx) => {
        const rows = await trx
          .select({ variantId: productMasterVariants.variantId })
          .from(productMasterVariants)
          .where(eq(productMasterVariants.masterId, masterId));

        return this.recalculateAndPublishForVariants(
          rows.map((row) => row.variantId),
          trx,
        );
      },
      tx as MergedTx | undefined,
    );
  }

  @CronOnce(CronExpression.EVERY_5_MINUTES, { name: 'product-restock-projection-refresh' })
  async refreshRestockProjectionsCron(): Promise<void> {
    if (this.isRefreshingRestockProjections) return;

    this.isRefreshingRestockProjections = true;

    try {
      await this.refreshRestockProjections();
    } catch (error) {
      this.logger.error('Failed to refresh restock projections', error instanceof Error ? error.stack : String(error));
    } finally {
      this.isRefreshingRestockProjections = false;
    }
  }

  /** 날짜 만료와 마이그레이션 이후 최초 반영만 처리한다. 변경되지 않은 발주는 조회하지 않는다. */
  async refreshRestockProjections(batchSize = 100): Promise<void> {
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 500) {
      throw new RangeError('Restock refresh batch size must be between 1 and 500');
    }

    const projection = wmsTables.productSellableQuantityProjections;
    const rows = await this.dbService.db
      .select({ variantId: projection.variantId })
      .from(projection)
      .innerJoin(productVariants, eq(productVariants.id, projection.variantId))
      .where(or(sql`${projection.inboundDate} < ${restockToday()}`, isNull(projection.restockCalculatedAt)))
      // 실제 날짜 만료를 먼저 정리하고, 최초 반영은 남은 슬롯에서 진행한다.
      .orderBy(sql`${projection.inboundDate} ASC NULLS LAST`, projection.variantId)
      .limit(batchSize);

    for (const row of rows) {
      try {
        await this.recalculateAndPublishForVariant(row.variantId);
      } catch (error) {
        this.logger.error(
          `Failed to expire restock date for ${row.variantId}`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }
  }

  @CronOnce(CronExpression.EVERY_MINUTE, {
    name: 'product-sellable-quantity-sales-period-refresh',
  })
  async refreshSalesPeriodProjectionsCron(): Promise<void> {
    if (this.isRefreshingSalesPeriodProjections) {
      return;
    }

    this.isRefreshingSalesPeriodProjections = true;

    try {
      const results = await this.refreshSalesPeriodProjections();
      const publishedCount = results.filter((result) => result.published).length;

      if (results.length > 0) {
        this.logger.log(`Refreshed sales-period sellable projections: ${publishedCount}/${results.length} published`);
      }
    } catch (error) {
      this.logger.error(
        'Failed to refresh sales-period sellable projections',
        error instanceof Error ? error.stack : String(error),
      );
    } finally {
      this.isRefreshingSalesPeriodProjections = false;
    }
  }

  async refreshSalesPeriodProjections(
    now = new Date(),
    limit = 500,
    tx?: AnyTx,
  ): Promise<Array<{ projection: ProductSellableQuantityResult | null; published: boolean }>> {
    return this.dbService.run(
      async (trx) => {
        const rows = await trx
          .select({ variantId: productMasterVariants.variantId })
          .from(productMasterVariants)
          .innerJoin(productMasterVersions, eq(productMasterVariants.versionId, productMasterVersions.id))
          .innerJoin(productMasters, eq(productMasterVariants.masterId, productMasters.id))
          .leftJoin(
            wmsTables.productSellableQuantityProjections,
            eq(wmsTables.productSellableQuantityProjections.variantId, productMasterVariants.variantId),
          )
          .where(
            and(
              eq(productMasterVersions.status, 'active'),
              isNull(productMasterVersions.deletedAt),
              isNull(productMasters.deletedAt),
              or(
                and(
                  isNotNull(productMasterVersions.salesStartDate),
                  lte(productMasterVersions.salesStartDate, now),
                  or(
                    isNull(wmsTables.productSellableQuantityProjections.calculatedAt),
                    sql`${wmsTables.productSellableQuantityProjections.calculatedAt} < ${productMasterVersions.salesStartDate}`,
                  ),
                ),
                and(
                  isNotNull(productMasterVersions.salesEndDate),
                  lte(productMasterVersions.salesEndDate, now),
                  or(
                    isNull(wmsTables.productSellableQuantityProjections.calculatedAt),
                    sql`${wmsTables.productSellableQuantityProjections.calculatedAt} < ${productMasterVersions.salesEndDate}`,
                  ),
                ),
              ),
            ),
          )
          .orderBy(productMasterVariants.variantId)
          .limit(limit);

        return this.recalculateAndPublishForVariants(
          rows.map((row) => row.variantId),
          trx,
        );
      },
      tx as MergedTx | undefined,
    );
  }
}

export function toProductSellableQuantityChangedPayload(
  projection: ProductSellableQuantityResult,
): ProductSellableQuantityChangedPayload {
  return {
    variantId: projection.variantId,
    masterId: projection.masterId,
    versionId: projection.versionId,
    matchingId: projection.matchingId,
    sellableQuantity: projection.sellableQuantity,
    stockBoundQuantity: projection.stockBoundQuantity,
    isSellable: projection.isSellable,
    reason: projection.reason,
    availabilityOverride: projection.availabilityOverride,
    comingSoonDate: projection.comingSoonDate,
    discontinuing: projection.discontinuing,
    unlimitedStock: projection.unlimitedStock,
    inboundDate: projection.inboundDate ?? null,
    inboundApproximate: projection.inboundApproximate ?? false,
    preStockSellable: projection.preStockSellable,
    calculatedAt: projection.calculatedAt.toISOString(),
  };
}

export function hasProductSellableQuantityProjectionChanged(
  current: ProductSellableQuantityResult,
  previous: {
    masterId: string | null;
    versionId: string | null;
    matchingId: string | null;
    sellableQuantity: number;
    stockBoundQuantity: number;
    isSellable: boolean;
    reason: string;
    comingSoonDate?: string | null;
    discontinuing?: boolean;
    unlimitedStock?: boolean;
    inboundDate?: string | null;
    inboundApproximate?: boolean;
  },
): boolean {
  return (
    current.masterId !== previous.masterId ||
    current.versionId !== previous.versionId ||
    current.matchingId !== previous.matchingId ||
    current.sellableQuantity !== previous.sellableQuantity ||
    current.stockBoundQuantity !== previous.stockBoundQuantity ||
    current.isSellable !== previous.isSellable ||
    current.reason !== previous.reason ||
    (current.comingSoonDate ?? null) !== (previous.comingSoonDate ?? null) ||
    current.discontinuing !== (previous.discontinuing ?? false) ||
    current.unlimitedStock !== (previous.unlimitedStock ?? false) ||
    (current.inboundDate ?? null) !== (previous.inboundDate ?? null) ||
    (current.inboundApproximate ?? false) !== (previous.inboundApproximate ?? false)
  );
}
