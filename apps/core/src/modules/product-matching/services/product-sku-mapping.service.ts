import { lockProductVariants } from '../../inventory/product-sellable-quantity/services/product-variant-lock';
import { Injectable, BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import { BadRequestError, NotFoundError } from '@app/shared';
import { AnyTx, DbService, InjectTypedDb, TxFor } from '@app/db';
import { LockWait } from '../../../platform/database/lock-wait';
import { MergedSchema } from '../../../platform/database/merged-schema';
import { skuNameKey } from '../../inventory/sku-catalog/sku-name-key';
import { newSkuCreationWait } from '../../inventory/sku-catalog/services/sku-catalog.manager';
import { wmsTables, DbTx } from '../../inventory/schema/inventory.schema';
import { eq, inArray, isNull, sql, and, desc } from 'drizzle-orm';
import { UpsertMatchingDto } from '../dto/upsert-matching.dto';
import { BulkUpsertMatchingDto, BulkUpsertMatchingItemDto, NewStockItemDto } from '../dto/bulk-upsert-matching.dto';
import { CreateSkuDto } from '../../inventory/sku-catalog/dto/create-sku.dto';
import { ProductSellableQuantityService } from '../../inventory/product-sellable-quantity/services/product-sellable-quantity.service';
import { ProductSellableQuantityResult } from '../../inventory/product-sellable-quantity/services/product-sellable-quantity.calculator';
import { FulfillmentOrderCreationBacklogService } from '../../fulfillment/backlog/fulfillment-order-creation-backlog.service';
import {
  HeldStockChangedError,
  StoredVariantLinks,
  VariantAlreadyLiveError,
  VariantLinksChangedError,
} from '../product-matching.errors';
import { HeldStockChangeDto, HeldStockLinkDto } from '../dto/held-stock-change.dto';
import {
  assertHeldStockChange,
  hasHeldStockChanged,
  isHeldStockApplied,
  linksKey,
  StoredStock,
} from './held-stock-check';
import { MatchingLinkResolver } from './matching-link-resolver';
import { toSalePolicyPatch } from './sale-policy-patch';
import { isStockOnlyUpsert, keepSaleFlags } from './stock-only-save';
import { productMasterVariants, productMasterVersions, productVariants } from '../../catalog/schema/catalog.schema';
import { DbTransaction } from '../../catalog/catalog.types';
import { assertDraftOnlyVariantsEditor } from '../../catalog/core/products/services/draft-owner';
import { ProductModel3dProjection } from '../../catalog/core/products/services/product-model3d-projection';
import {
  UpdateVariantStockPolicyDto,
  VariantMatchingBatchItemDto,
  VariantMatchingBatchResponseDto,
} from '../dto/variant-matching-batch.dto';

function readStoredLinks(links: unknown): HeldStockLinkDto[] {
  if (!Array.isArray(links)) {
    return [];
  }

  return links.flatMap((link: unknown): HeldStockLinkDto[] => {
    if (!link || typeof link !== 'object' || !('skuId' in link) || !('quantity' in link)) {
      return [];
    }

    const { skuId, quantity } = link;

    return typeof skuId === 'string' && typeof quantity === 'number' ? [{ skuId, quantity }] : [];
  });
}

type StockPolicyPatch = UpsertMatchingDto['policy'] | UpdateVariantStockPolicyDto | undefined;

// ADR-0025 cross-BC seam 마커. catalog(PimSchema) 호출자(FormExportSnapshotReader)가 이
// 서비스에 자기 트랜잭션을 그대로 넘길 수 있어야 해서, 이 서비스는 ProductSellableQuantityService
// 와 같은 모양으로 `DbService<MergedSchema>` 를 선언한다 — `git grep 'DbService<MergedSchema>'`
// 로 cross-BC 접점을 셀 때 이 서비스가 그 목록에 있어야 한다.
type MergedTx = TxFor<MergedSchema>;

@Injectable()
export class ProductSkuMappingService {
  private readonly logger = new Logger(ProductSkuMappingService.name);

  constructor(
    @InjectTypedDb<MergedSchema>()
    private readonly dbService: DbService<MergedSchema>,
    private readonly productSellableQuantity: ProductSellableQuantityService,
    private readonly fulfillmentBacklog: FulfillmentOrderCreationBacklogService,
    private readonly linkResolver: MatchingLinkResolver,
    private readonly modelProjection: ProductModel3dProjection,
  ) {}

  private async upsertSalesVariantPolicy(
    trx: DbTx,
    variantId: string,
    policy: StockPolicyPatch,
    fallback: { preStockSellable: boolean; alwaysSellableZeroStock: boolean },
    now = new Date(),
    options: { preserveExistingUnspecified?: boolean } = {},
  ) {
    const preserveExistingUnspecified = options.preserveExistingUnspecified ?? true;
    const storedPolicy = await trx.query.salesVariantPolicies.findFirst({
      where: (p, { eq }) => eq(p.variantId, variantId),
    });
    const existingPolicy = preserveExistingUnspecified ? storedPolicy : null;
    const salePolicyPatch = toSalePolicyPatch(policy, storedPolicy?.availabilityOverride);

    const variantPolicyValues = {
      variantId,
      inventoryManagement: true,
      preStockSellable: policy?.preStockSellable ?? existingPolicy?.preStockSellable ?? fallback.preStockSellable,
      alwaysSellableZeroStock:
        policy?.alwaysSellableZeroStock ?? existingPolicy?.alwaysSellableZeroStock ?? fallback.alwaysSellableZeroStock,
      ...salePolicyPatch,
      updatedAt: now,
    };

    await trx
      .insert(wmsTables.salesVariantPolicies)
      .values(variantPolicyValues)
      .onConflictDoUpdate({
        target: wmsTables.salesVariantPolicies.variantId,
        set: {
          inventoryManagement: true,
          preStockSellable: variantPolicyValues.preStockSellable,
          alwaysSellableZeroStock: variantPolicyValues.alwaysSellableZeroStock,
          ...salePolicyPatch,
          updatedAt: now,
        },
      });

    return variantPolicyValues;
  }

  private toProjectionView(projection: ProductSellableQuantityResult | undefined | null) {
    if (!projection) return null;

    return {
      ...projection,
      calculatedAt: projection.calculatedAt.toISOString(),
    };
  }

  /**
   * catalog(PimSchema) 대량등록 프리필(FormExportSnapshotReader)이 잡의 단일 트랜잭션
   * 위에서 이 메서드를 부른다 — 그 tx 는 wmsSchema 가 아니라 PimSchema 로 타입된
   * 트랜잭션이다. 이 클래스가 `DbService<MergedSchema>`(위 `MergedTx` 참조)를 선언하는
   * 이유가 그것이다 — PimSchema/wmsSchema 둘 다 `MergedSchema` 의 부분집합이라 `AnyTx` 로
   * 받은 뒤 `run()` 호출부에서 `MergedTx` 로 한 번만 좁히면 어느 BC 의 트랜잭션이 와도
   * 타입이 맞는다(ADR-0025 cross-BC seam — `ProductSellableQuantityService` 와 같은 모양).
   */
  async getVariantMatchingBatch(variantIds: string[], tx?: AnyTx): Promise<VariantMatchingBatchResponseDto> {
    if (!Array.isArray(variantIds)) {
      throw new BadRequestException('variantIds must be an array');
    }

    if (variantIds.length > 500) {
      throw new BadRequestException('variantIds must not exceed 500 items');
    }

    if (variantIds.length === 0) {
      return { data: [] };
    }

    return this.dbService.run(
      async (trx) => {
        const uniqueVariantIds = [...new Set(variantIds.filter(Boolean))];

        if (uniqueVariantIds.length === 0) {
          return {
            data: variantIds.map((variantId) => ({
              variantId,
              exists: false,
              matching: null,
              hasPolicy: false,
              stockPolicy: {
                preStockSellable: true,
                alwaysSellableZeroStock: false,
                availabilityOverride: null,
                comingSoonDate: null,
                discontinuing: false,
              },
              projection: null,
            })),
          };
        }

        const variants = await (trx as any)
          .select({
            id: productVariants.id,
          })
          .from(productVariants)
          .where(inArray(productVariants.id, uniqueVariantIds));

        const matchings = await trx
          .select({
            id: wmsTables.productMatchings.id,
            variantId: wmsTables.productMatchings.variantId,
            masterId: wmsTables.productMatchings.masterId,
            skuGroupId: wmsTables.productMatchings.skuGroupId,
            status: wmsTables.productMatchings.status,
            priority: wmsTables.productMatchings.priority,
            strategy: wmsTables.productMatchings.strategy,
            isResolved: wmsTables.productMatchings.isResolved,
            preStockSellable: wmsTables.productMatchings.preStockSellable,
            alwaysSellableZeroStock: wmsTables.productMatchings.alwaysSellableZeroStock,
            createdAt: wmsTables.productMatchings.createdAt,
            updatedAt: wmsTables.productMatchings.updatedAt,
          })
          .from(wmsTables.productMatchings)
          .where(inArray(wmsTables.productMatchings.variantId, uniqueVariantIds));

        const policies = await trx
          .select({
            variantId: wmsTables.salesVariantPolicies.variantId,
            preStockSellable: wmsTables.salesVariantPolicies.preStockSellable,
            alwaysSellableZeroStock: wmsTables.salesVariantPolicies.alwaysSellableZeroStock,
            availabilityOverride: wmsTables.salesVariantPolicies.availabilityOverride,
            comingSoonDate: wmsTables.salesVariantPolicies.comingSoonDate,
            restockDate: wmsTables.salesVariantPolicies.restockDate,
            restockApproximate: wmsTables.salesVariantPolicies.restockApproximate,
            discontinuing: wmsTables.salesVariantPolicies.discontinuing,
          })
          .from(wmsTables.salesVariantPolicies)
          .where(inArray(wmsTables.salesVariantPolicies.variantId, uniqueVariantIds));

        const matchingIds = matchings.map((matching) => matching.id);
        const links =
          matchingIds.length > 0
            ? await trx
                .select({
                  productMatchingId: wmsTables.productVariantSkuLinks.productMatchingId,
                  skuId: wmsTables.productVariantSkuLinks.skuId,
                  quantity: wmsTables.productVariantSkuLinks.quantity,
                  skuName: wmsTables.skus.name,
                  skuCode: wmsTables.skus.code,
                })
                .from(wmsTables.productVariantSkuLinks)
                .leftJoin(wmsTables.skus, eq(wmsTables.productVariantSkuLinks.skuId, wmsTables.skus.id))
                .where(inArray(wmsTables.productVariantSkuLinks.productMatchingId, matchingIds))
            : [];

        const projections = await this.productSellableQuantity.getByVariantIds(uniqueVariantIds, trx as any);

        const existingVariantIds = new Set(variants.map((variant) => variant.id));
        const matchingByVariantId = new Map(matchings.map((matching) => [matching.variantId, matching]));
        const policyByVariantId = new Map(policies.map((policy) => [policy.variantId, policy]));
        const projectionByVariantId = new Map(projections.map((projection) => [projection.variantId, projection]));
        const linksByMatchingId = new Map<string, typeof links>();

        for (const link of links) {
          const matchingLinks = linksByMatchingId.get(link.productMatchingId) ?? [];
          matchingLinks.push(link);
          linksByMatchingId.set(link.productMatchingId, matchingLinks);
        }

        const data: VariantMatchingBatchItemDto[] = variantIds.map((variantId) => {
          const matching = matchingByVariantId.get(variantId);
          const policy = policyByVariantId.get(variantId);
          const stockPolicy = {
            preStockSellable: matching?.preStockSellable ?? policy?.preStockSellable ?? true,
            alwaysSellableZeroStock: matching?.alwaysSellableZeroStock ?? policy?.alwaysSellableZeroStock ?? false,
            availabilityOverride: policy?.availabilityOverride ?? null,
            comingSoonDate: policy?.comingSoonDate ?? null,
            restockDate: policy?.restockDate ?? null,
            restockApproximate: policy?.restockApproximate ?? false,
            discontinuing: policy?.discontinuing ?? false,
          };

          if (!existingVariantIds.has(variantId)) {
            return {
              variantId,
              exists: false,
              matching: null,
              hasPolicy: policy !== undefined,
              stockPolicy,
              projection: null,
            };
          }

          return {
            variantId,
            exists: true,
            matching: matching
              ? {
                  ...matching,
                  createdAt: matching.createdAt.toISOString(),
                  updatedAt: matching.updatedAt.toISOString(),
                  stockPolicy,
                  links: (linksByMatchingId.get(matching.id) ?? []).map((link) => ({
                    skuId: link.skuId,
                    skuName: link.skuName ?? undefined,
                    skuCode: link.skuCode ?? undefined,
                    quantity: link.quantity,
                  })),
                }
              : null,
            hasPolicy: policy !== undefined,
            stockPolicy,
            projection: this.toProjectionView(projectionByVariantId.get(variantId)),
          };
        });

        return { data };
      },
      tx as MergedTx | undefined,
    );
  }

  async getByVariant(variantId: string, tx?: AnyTx) {
    return await this.dbService.run(
      async (trx) => {
        const matching = await trx.query.productMatchings.findFirst({
          where: (m, { eq }) => eq(m.variantId, variantId),
        });
        if (!matching) return null;
        const policy = await trx.query.salesVariantPolicies.findFirst({
          where: (p, { eq }) => eq(p.variantId, variantId),
        });
        // 배치 조회(getMatchingsByVariantIds)와 동일하게 SKU 이름/코드를 함께 내려준다.
        // UUID 만 주면 어드민 매칭 화면이 어떤 재고인지 표시할 수 없다.
        const links = await trx
          .select({
            productMatchingId: wmsTables.productVariantSkuLinks.productMatchingId,
            skuId: wmsTables.productVariantSkuLinks.skuId,
            quantity: wmsTables.productVariantSkuLinks.quantity,
            createdAt: wmsTables.productVariantSkuLinks.createdAt,
            skuName: wmsTables.skus.name,
            skuCode: wmsTables.skus.code,
          })
          .from(wmsTables.productVariantSkuLinks)
          .leftJoin(wmsTables.skus, eq(wmsTables.productVariantSkuLinks.skuId, wmsTables.skus.id))
          .where(eq(wmsTables.productVariantSkuLinks.productMatchingId, matching.id));
        return {
          ...matching,
          links,
          stockPolicy: {
            preStockSellable: matching.preStockSellable,
            alwaysSellableZeroStock: matching.alwaysSellableZeroStock,
            availabilityOverride: policy?.availabilityOverride ?? null,
            comingSoonDate: policy?.comingSoonDate ?? null,
            restockDate: policy?.restockDate ?? null,
            restockApproximate: policy?.restockApproximate ?? false,
            discontinuing: policy?.discontinuing ?? false,
          },
        };
      },
      tx as MergedTx | undefined,
    );
  }

  private async lockLinkedSkus(trx: DbTx, links: UpsertMatchingDto['links'], wait?: LockWait) {
    const catalogTx = trx as unknown as DbTransaction;
    const linkedSkuIds = [...new Set(links.flatMap((link) => (link.skuId ? [link.skuId] : [])))].sort();

    if (linkedSkuIds.length > 0) {
      const lock = () => this.modelProjection.lockSkus(catalogTx, linkedSkuIds);

      await (wait ? wait.take(lock) : lock());
    }

    return catalogTx;
  }

  private async lockForMatching(trx: DbTx, links: UpsertMatchingDto['links'], variantIds: string[], wait?: LockWait) {
    const catalogTx = await this.lockLinkedSkus(trx, links, wait);
    const lockMasters = () => this.modelProjection.lockVariantTargets(catalogTx, variantIds);
    const modelTargets = variantIds.length === 0 ? [] : await (wait ? wait.take(lockMasters) : lockMasters());

    await lockProductVariants(trx, variantIds, wait);
    await wait?.release();

    return { catalogTx, modelTargets };
  }

  private waitForCreation(trx: DbTx, links: UpsertMatchingDto['links']): LockWait | undefined {
    return links.some((link) => link.newSku) ? newSkuCreationWait(trx) : undefined;
  }

  async upsertMany(
    dto: BulkUpsertMatchingDto,
    tx?: AnyTx,
    editorId?: string,
  ): Promise<VariantMatchingBatchResponseDto> {
    return this.dbService.run(
      async (trx) => {
        const items = dto.items.map((item) => this.canonicaliseIds(item));
        const newStocks = (dto.newStocks ?? []).map((entry) => this.canonicaliseNewStock(entry));

        items.forEach((item) => this.assertSavable(item.variantId, item));

        const variantIds = items.map((item) => item.variantId);
        const links = items.flatMap((item) => item.links);

        this.assertNewNamesApart(links, newStocks);

        const wait = this.waitForCreation(trx, links);
        const { catalogTx, modelTargets } = await this.lockForMatching(trx, links, variantIds, wait);

        await this.assertVariantsExist(trx, variantIds);
        await this.assertVariantsOfMaster(trx, items);
        await assertDraftOnlyVariantsEditor(trx, variantIds, editorId);
        await this.assertNotLive(
          trx,
          items.filter((item) => item.expectNotLive).map((item) => item.variantId),
        );
        await this.assertLinksAsExpected(trx, items);

        const previousModels = await this.modelProjection.capture(catalogTx, modelTargets);
        const wakingVariantIds: string[] = [];
        const save = async (item: BulkUpsertMatchingItemDto) => {
          const { wakesBacklog } = await this.saveMatching(trx, item.variantId, item, {
            namesReserved: true,
            keepUnlinked: item.keepUnlinked,
          });

          if (wakesBacklog) {
            wakingVariantIds.push(item.variantId);
          }
        };
        const createsStock = (item: BulkUpsertMatchingItemDto) => item.links.some((link) => link.newSku);

        for (const item of items.filter((item) => !createsStock(item))) {
          await save(item);
        }

        await this.linkResolver.reserveNewSkuNames(links, trx, wait);

        for (const item of items.filter(createsStock)) {
          await save(item);
        }

        const createdStocks = newStocks.length > 0 ? await this.linkResolver.createStocks(newStocks, trx) : [];

        await this.productSellableQuantity.recalculateAndPublishForVariants(variantIds, trx);

        for (const variantId of wakingVariantIds) {
          await this.fulfillmentBacklog.wakeBacklogsWaitingForVariant(variantId, trx);
        }

        await this.modelProjection.refresh(catalogTx, modelTargets, previousModels);

        const { data } = await this.getVariantMatchingBatch(variantIds, trx);

        return dto.newStocks === undefined ? { data } : { data, createdStocks };
      },
      tx as MergedTx | undefined,
    );
  }

  async lockHeldStockSkus(changes: HeldStockChangeDto[], tx: DbTransaction): Promise<void> {
    const skuIds = [
      ...new Set(changes.flatMap((change) => (change.links ?? []).map((link) => link.skuId.toLowerCase()))),
    ].sort();

    if (skuIds.length > 0) {
      await this.modelProjection.lockSkus(tx, skuIds);
    }
  }

  async applyHeldStock(masterId: string, changes: HeldStockChangeDto[], tx: AnyTx): Promise<void> {
    await this.dbService.run(
      async (trx) => {
        const { items, read } = await this.readHeldStock(trx, changes);
        const changed = items.filter((item) => hasHeldStockChanged(item, read(item.variantId)));

        if (changed.length > 0) {
          throw new HeldStockChangedError(changed.map((item) => item.variantId));
        }

        for (const item of items) {
          const wakesBacklog = await this.saveHeldStock(trx, masterId, item, read(item.variantId));

          if (wakesBacklog) {
            await this.fulfillmentBacklog.wakeBacklogsWaitingForVariant(item.variantId, trx);
          }
        }
      },
      tx as MergedTx | undefined,
    );
  }

  async findUnappliedHeldStock(changes: HeldStockChangeDto[], tx: AnyTx): Promise<string[]> {
    const { items, read } = await this.readHeldStock(tx, changes);

    return items.filter((item) => !isHeldStockApplied(item, read(item.variantId))).map((item) => item.variantId);
  }

  private async readHeldStock(tx: AnyTx, changes: HeldStockChangeDto[]) {
    const items = changes.map((change) => this.canonicaliseHeld(change));

    items.forEach(assertHeldStockChange);

    const { data } = await this.getVariantMatchingBatch(
      items.map((item) => item.variantId),
      tx,
    );
    const storedByVariantId = new Map(data.map((item) => [item.variantId, this.toStoredStock(item)]));
    const read = (variantId: string): StoredStock => {
      const stored = storedByVariantId.get(variantId);

      if (!stored) {
        throw new NotFoundError(`Variant not found: ${variantId}`);
      }

      return stored;
    };

    return { items, read };
  }

  private canonicaliseHeld(change: HeldStockChangeDto): HeldStockChangeDto {
    return {
      ...change,
      variantId: change.variantId.toLowerCase(),
      links: change.links?.map((link) => ({ ...link, skuId: link.skuId.toLowerCase() })),
    };
  }

  private toStoredStock(item: VariantMatchingBatchItemDto): StoredStock {
    return {
      links: readStoredLinks(item.matching?.links),
      policy: item.stockPolicy,
    };
  }

  private async saveHeldStock(
    trx: DbTx,
    masterId: string,
    item: HeldStockChangeDto,
    stored: StoredStock,
  ): Promise<boolean> {
    const { variantId, links, policy } = item;

    if (links === undefined || (links.length === 0 && stored.links.length === 0)) {
      if (policy) {
        await this.savePolicy(trx, variantId, policy);
      }

      return false;
    }

    const { wakesBacklog } = await this.saveMatching(trx, variantId, { masterId, links, policy });

    return wakesBacklog;
  }

  private canonicaliseIds(item: BulkUpsertMatchingItemDto): BulkUpsertMatchingItemDto {
    return {
      ...item,
      variantId: item.variantId.toLowerCase(),
      masterId: item.masterId?.toLowerCase(),
      links: item.links.map((link) => ({
        ...link,
        skuId: link.skuId?.toLowerCase(),
        newSku: link.newSku && this.canonicaliseSkuIds(link.newSku),
      })),
    };
  }

  private canonicaliseNewStock(entry: NewStockItemDto): NewStockItemDto {
    return {
      variantId: entry.variantId.toLowerCase(),
      newSku: { ...this.canonicaliseSkuIds(entry.newSku), id: entry.newSku.id?.toLowerCase() },
    };
  }

  private canonicaliseSkuIds(newSku: CreateSkuDto): CreateSkuDto {
    const lower = (id: string | undefined) => id && id.toLowerCase();

    return {
      ...newSku,
      skuGroupId: lower(newSku.skuGroupId),
      holderId: lower(newSku.holderId),
      deliveryProfileId: lower(newSku.deliveryProfileId),
      logisticsPartnerId: lower(newSku.logisticsPartnerId),
      primaryLocationId: lower(newSku.primaryLocationId),
      secondaryLocationId: lower(newSku.secondaryLocationId),
      supplierIds: newSku.supplierIds?.map((id) => id.toLowerCase()),
      categoryIds: newSku.categoryIds?.map((id) => id.toLowerCase()),
      imageUploadIds: newSku.imageUploadIds?.map((id) => id.toLowerCase()),
    };
  }

  private async assertVariantsExist(trx: DbTx, variantIds: string[]): Promise<void> {
    if (variantIds.length === 0) {
      return;
    }

    const variants = await trx
      .select({ id: productVariants.id })
      .from(productVariants)
      .where(inArray(productVariants.id, variantIds));
    const existingIds = new Set(variants.map((variant) => variant.id));
    const missing = variantIds.filter((variantId) => !existingIds.has(variantId));

    if (missing.length > 0) {
      throw new NotFoundError(`Variant not found: ${missing.join(', ')}`);
    }
  }

  private async assertVariantsOfMaster(trx: DbTx, items: BulkUpsertMatchingItemDto[]): Promise<void> {
    const claimed = items.flatMap(({ variantId, masterId }) => (masterId ? [{ variantId, masterId }] : []));

    if (claimed.length === 0) {
      return;
    }

    const rows = await trx
      .selectDistinct({ variantId: productMasterVariants.variantId, masterId: productMasterVariants.masterId })
      .from(productMasterVariants)
      .where(
        inArray(
          productMasterVariants.variantId,
          claimed.map(({ variantId }) => variantId),
        ),
      );
    const owned = new Set(rows.map((row) => `${row.variantId}:${row.masterId}`));
    const foreign = claimed.filter(({ variantId, masterId }) => !owned.has(`${variantId}:${masterId}`));

    if (foreign.length > 0) {
      throw new BadRequestError(`상품에 없는 옵션입니다: ${foreign.map(({ variantId }) => variantId).join(', ')}`);
    }
  }

  private async assertNotLive(trx: DbTx, variantIds: string[]): Promise<void> {
    if (variantIds.length === 0) {
      return;
    }

    const [live] = await trx
      .select({ variantId: productMasterVariants.variantId })
      .from(productMasterVariants)
      .innerJoin(productMasterVersions, eq(productMasterVersions.id, productMasterVariants.versionId))
      .where(
        and(
          inArray(productMasterVariants.variantId, variantIds),
          eq(productMasterVersions.status, 'active'),
          isNull(productMasterVersions.deletedAt),
        ),
      )
      .limit(1);

    if (live) {
      throw new VariantAlreadyLiveError();
    }
  }

  private assertNewNamesApart(links: UpsertMatchingDto['links'], newStocks: NewStockItemDto[]): void {
    const linkedNames = new Set(links.flatMap((link) => (link.newSku ? [skuNameKey(link.newSku.name)] : [])));
    const shared = newStocks.find(({ newSku }) => linkedNames.has(skuNameKey(newSku.name)));

    if (shared) {
      throw new BadRequestError(`한 요청에 같은 이름의 새 재고가 두 번 있습니다: ${shared.newSku.name}`);
    }
  }

  private async assertLinksAsExpected(trx: DbTx, items: BulkUpsertMatchingItemDto[]): Promise<void> {
    const checked = items.flatMap(({ variantId, links, expectedLinks }) =>
      expectedLinks ? [{ variantId, links, expectedLinks }] : [],
    );

    if (checked.length === 0) {
      return;
    }

    const rows = await trx
      .select({
        variantId: wmsTables.productMatchings.variantId,
        skuId: wmsTables.productVariantSkuLinks.skuId,
        quantity: wmsTables.productVariantSkuLinks.quantity,
        skuName: wmsTables.skus.name,
        skuCode: wmsTables.skus.code,
      })
      .from(wmsTables.productVariantSkuLinks)
      .innerJoin(
        wmsTables.productMatchings,
        eq(wmsTables.productMatchings.id, wmsTables.productVariantSkuLinks.productMatchingId),
      )
      .leftJoin(wmsTables.skus, eq(wmsTables.skus.id, wmsTables.productVariantSkuLinks.skuId))
      .where(
        inArray(
          wmsTables.productMatchings.variantId,
          checked.map(({ variantId }) => variantId),
        ),
      );
    const storedByVariantId = new Map<string, StoredVariantLinks['links']>();

    for (const { variantId, skuId, quantity, skuName, skuCode } of rows) {
      const links = storedByVariantId.get(variantId) ?? [];

      links.push({ skuId, skuName: skuName ?? undefined, skuCode: skuCode ?? undefined, quantity });
      storedByVariantId.set(variantId, links);
    }

    const changed = checked.flatMap(({ variantId, links, expectedLinks }): StoredVariantLinks[] => {
      const stored = storedByVariantId.get(variantId) ?? [];
      const wanted = links.flatMap(({ skuId, quantity }) => (skuId ? [{ skuId, quantity: quantity ?? 1 }] : []));
      const storedKey = linksKey(stored);
      const isSaved = wanted.length === links.length && linksKey(wanted) === storedKey;

      return isSaved || linksKey(expectedLinks) === storedKey ? [] : [{ variantId, links: stored }];
    });

    if (changed.length > 0) {
      throw new VariantLinksChangedError(changed);
    }
  }

  async upsert(variantId: string, dto: UpsertMatchingDto, tx?: AnyTx) {
    return this.dbService.run(
      async (trx) => {
        this.assertSavable(variantId, dto);

        const wait = this.waitForCreation(trx, dto.links ?? []);
        const { catalogTx, modelTargets } = await this.lockForMatching(trx, dto.links ?? [], [variantId], wait);
        const previousModels = await this.modelProjection.capture(catalogTx, modelTargets);
        const { wakesBacklog } = await this.saveMatching(
          trx,
          variantId,
          isStockOnlyUpsert(dto) ? { ...dto, policy: {} } : dto,
          { wait },
        );

        await this.productSellableQuantity.recalculateAndPublishForVariant(variantId, trx);

        if (wakesBacklog) {
          await this.fulfillmentBacklog.wakeBacklogsWaitingForVariant(variantId, trx);
        }

        await this.modelProjection.refresh(catalogTx, modelTargets, previousModels);

        return this.getByVariant(variantId, trx);
      },
      tx as MergedTx | undefined,
    );
  }

  private assertSavable(variantId: string, dto: UpsertMatchingDto): void {
    if (!variantId) {
      throw new BadRequestException('variantId required');
    }

    const hasLinks = Array.isArray(dto.links) && dto.links.length > 0;

    if (!hasLinks && dto.policy === undefined) {
      throw new BadRequestException('variant strategy requires at least one SKU link');
    }
  }

  private async saveMatching(
    trx: DbTx,
    variantId: string,
    dto: UpsertMatchingDto,
    options: { namesReserved?: boolean; keepUnlinked?: boolean; wait?: LockWait } = {},
  ) {
    const hasLinks = Array.isArray(dto.links) && dto.links.length > 0;

    const existing = await trx.query.productMatchings.findFirst({
      where: (m, { eq }) => eq(m.variantId, variantId),
    });
    const hasExplicitEmptyLinks = Array.isArray(dto.links) && dto.links.length === 0;
    const existingLinksForEmptyUpdate =
      existing && hasExplicitEmptyLinks
        ? await trx.query.productVariantSkuLinks.findMany({
            where: (l, { eq }) => eq(l.productMatchingId, existing.id),
          })
        : [];
    const isClearingExistingLinks = hasExplicitEmptyLinks && !!existing && existingLinksForEmptyUpdate.length > 0;
    const isPolicyOnlySave = !hasLinks && !isClearingExistingLinks && dto.policy !== undefined;

    if (isPolicyOnlySave) {
      const now = new Date();
      const matchingPolicyPatch = {
        ...(dto.policy?.preStockSellable !== undefined ? { preStockSellable: dto.policy.preStockSellable } : {}),
        ...(dto.policy?.alwaysSellableZeroStock !== undefined
          ? { alwaysSellableZeroStock: dto.policy.alwaysSellableZeroStock }
          : {}),
        updatedAt: now,
      };

      if (existing && Object.keys(matchingPolicyPatch).length > 1) {
        await trx
          .update(wmsTables.productMatchings)
          .set(matchingPolicyPatch)
          .where(eq(wmsTables.productMatchings.variantId, variantId));
      }

      const flags = await this.upsertSalesVariantPolicy(
        trx,
        variantId,
        dto.policy,
        {
          preStockSellable: existing?.preStockSellable ?? true,
          alwaysSellableZeroStock: existing?.alwaysSellableZeroStock ?? false,
        },
        now,
      );

      if (!existing && options.keepUnlinked) {
        await trx.insert(wmsTables.productMatchings).values({
          variantId,
          masterId: dto.masterId ?? null,
          status: 'pending',
          strategy: null,
          isResolved: false,
          preStockSellable: flags.preStockSellable,
          alwaysSellableZeroStock: flags.alwaysSellableZeroStock,
        });
      }

      return { wakesBacklog: false };
    }

    if (isClearingExistingLinks && existing) {
      // 연결을 전부 지우면 «더는 매칭되지 않음»이다. matched+variant+링크 0개는 판매·출고에서 미매칭처럼 동작하면서
      // 화면엔 매칭됨으로 보여 운영자가 고칠 기회가 없다 — pending 으로 내려 매칭 작업 목록에 다시 띄운다(#1016 12번, 스펙 §5.5).
      const now = new Date();

      await trx
        .delete(wmsTables.productVariantSkuLinks)
        .where(eq(wmsTables.productVariantSkuLinks.productMatchingId, existing.id));

      const flags = keepSaleFlags(dto.policy, existing);

      await trx
        .update(wmsTables.productMatchings)
        .set({ status: 'pending', strategy: null, isResolved: false, ...flags, updatedAt: now })
        .where(eq(wmsTables.productMatchings.id, existing.id));

      if (dto.policy !== undefined) {
        await this.upsertSalesVariantPolicy(trx, variantId, { ...dto.policy, ...flags }, flags, now);
      }

      return { wakesBacklog: false };
    }

    const [storedPolicy] = existing
      ? []
      : await trx
          .select({
            preStockSellable: wmsTables.salesVariantPolicies.preStockSellable,
            alwaysSellableZeroStock: wmsTables.salesVariantPolicies.alwaysSellableZeroStock,
          })
          .from(wmsTables.salesVariantPolicies)
          .where(eq(wmsTables.salesVariantPolicies.variantId, variantId))
          .limit(1);
    const base = {
      variantId: variantId,
      masterId: dto.masterId ?? existing?.masterId ?? null,
      status: 'matched' as const,
      priority: 'normal' as const,
      strategy: 'variant' as const,
      isResolved: true,
      ...keepSaleFlags(dto.policy, existing, storedPolicy),
    };

    let matchingId: string;
    if (existing) {
      const [row] = await trx
        .update(wmsTables.productMatchings)
        .set(base)
        .where(eq(wmsTables.productMatchings.variantId, variantId))
        .returning();
      matchingId = row.id;

      await trx
        .delete(wmsTables.productVariantSkuLinks)
        .where(eq(wmsTables.productVariantSkuLinks.productMatchingId, matchingId));
    } else {
      const [row] = await trx.insert(wmsTables.productMatchings).values(base).returning();
      matchingId = row.id;
    }

    if (Array.isArray(dto.links) && dto.links.length > 0) {
      // newSku 가 있으면 여기서 이 트랜잭션 위에 SKU 가 만들어진다.
      const mappings = await this.linkResolver.resolve(dto.links, trx, options);

      await trx.insert(wmsTables.productVariantSkuLinks).values(
        mappings.map((mapping) => ({
          productMatchingId: matchingId,
          skuId: mapping.skuId,
          quantity: mapping.quantity,
        })),
      );
    }

    await this.upsertSalesVariantPolicy(
      trx,
      variantId,
      dto.policy,
      {
        preStockSellable: base.preStockSellable,
        alwaysSellableZeroStock: base.alwaysSellableZeroStock,
      },
      undefined,
      { preserveExistingUnspecified: false },
    );

    // 라인에는 쓰지 않는다 — 라인 구성은 FO 생성이 굳히고(#1063), 이미 굳힌 라인을 바꾸는 건 «기존 출고에도 적용»(PR 2)이다

    return { wakesBacklog: true };
  }

  async updateVariantStockPolicy(variantId: string, dto: UpdateVariantStockPolicyDto, tx?: AnyTx) {
    return this.dbService.run(
      async (trx) => {
        if (!variantId) throw new BadRequestException('variantId required');

        const policy: UpdateVariantStockPolicyDto = dto ?? {};
        const [variant] = await (trx as any)
          .select({ id: productVariants.id })
          .from(productVariants)
          .where(eq(productVariants.id, variantId))
          .limit(1);

        if (!variant) {
          throw new NotFoundException(`Variant not found: ${variantId}`);
        }

        await lockProductVariants(trx, [variantId]);
        await this.savePolicy(trx, variantId, policy);

        await this.productSellableQuantity.recalculateAndPublishForVariant(variantId, trx);
        const response = await this.getVariantMatchingBatch([variantId], trx);
        return response.data[0];
      },
      tx as MergedTx | undefined,
    );
  }

  private async savePolicy(trx: DbTx, variantId: string, policy: StockPolicyPatch): Promise<void> {
    const existing = await trx.query.productMatchings.findFirst({
      where: (m, { eq }) => eq(m.variantId, variantId),
    });
    const now = new Date();
    const matchingPolicyPatch = {
      ...(policy?.preStockSellable !== undefined ? { preStockSellable: policy.preStockSellable } : {}),
      ...(policy?.alwaysSellableZeroStock !== undefined
        ? { alwaysSellableZeroStock: policy.alwaysSellableZeroStock }
        : {}),
      updatedAt: now,
    };

    if (existing && Object.keys(matchingPolicyPatch).length > 1) {
      await trx
        .update(wmsTables.productMatchings)
        .set(matchingPolicyPatch)
        .where(eq(wmsTables.productMatchings.variantId, variantId));
    }

    await this.upsertSalesVariantPolicy(
      trx,
      variantId,
      policy,
      {
        preStockSellable: existing?.preStockSellable ?? true,
        alwaysSellableZeroStock: existing?.alwaysSellableZeroStock ?? false,
      },
      now,
    );
  }

  async getActiveMapping(
    productId: string,
    warehouseId: string,
    tx?: AnyTx,
  ): Promise<{
    id: string;
    productId: string;
    warehouseId: string;
    version: number;
    isActive: boolean;
    mappings: Array<{ variantId: string; skuId: string; quantity: number }>;
  } | null> {
    return this.dbService.run(
      async (trx) => {
        const mappings = await trx
          .select()
          .from(wmsTables.productSkuMappings)
          .where(
            and(
              eq(wmsTables.productSkuMappings.productId, productId),
              eq(wmsTables.productSkuMappings.warehouseId, warehouseId),
              eq(wmsTables.productSkuMappings.isActive, true),
            ),
          )
          .orderBy(desc(wmsTables.productSkuMappings.version))
          .limit(1);

        const mapping = mappings[0];
        if (!mapping) return null;

        const items = await trx
          .select()
          .from(wmsTables.productSkuMappingItems)
          .where(eq(wmsTables.productSkuMappingItems.mappingId, mapping.id));

        return {
          id: mapping.id,
          productId: mapping.productId,
          warehouseId: mapping.warehouseId,
          version: mapping.version,
          isActive: mapping.isActive,
          mappings: items.map((item) => ({
            variantId: item.variantId,
            skuId: item.skuId,
            quantity: item.qtyPerProduct,
          })),
        };
      },
      tx as MergedTx | undefined,
    );
  }

  async getMastersBatchStats(masterIds: string[], tx?: AnyTx) {
    return this.dbService.run(
      async (trx) => {
        if (!masterIds || masterIds.length === 0) {
          return [];
        }

        const results = await trx
          .select({
            masterId: wmsTables.productMatchings.masterId,
            totalVariants: sql<number>`count(*)::int`,
            matchedVariants: sql<number>`count(*) FILTER (
            WHERE ${wmsTables.productMatchings.status} = 'matched'
              AND (
                ${wmsTables.productMatchings.strategy} = 'void'
                OR (
                  ${wmsTables.productMatchings.strategy} = 'variant'
                  AND EXISTS (
                    SELECT 1
                    FROM ${wmsTables.productVariantSkuLinks}
                    WHERE ${wmsTables.productVariantSkuLinks.productMatchingId} = ${wmsTables.productMatchings.id}
                  )
                )
              )
          )::int`,
            pendingVariants: sql<number>`count(*) FILTER (
            WHERE ${wmsTables.productMatchings.status} = 'pending'
              OR (
                ${wmsTables.productMatchings.status} = 'matched'
                AND ${wmsTables.productMatchings.strategy} IS NULL
              )
              OR (
                ${wmsTables.productMatchings.status} = 'matched'
                AND ${wmsTables.productMatchings.strategy} = 'variant'
                AND NOT EXISTS (
                  SELECT 1
                  FROM ${wmsTables.productVariantSkuLinks}
                  WHERE ${wmsTables.productVariantSkuLinks.productMatchingId} = ${wmsTables.productMatchings.id}
                )
              )
          )::int`,
            ignoredVariants: sql<number>`count(*) FILTER (WHERE ${wmsTables.productMatchings.status} = 'ignored')::int`,
          })
          .from(wmsTables.productMatchings)
          .where(inArray(wmsTables.productMatchings.masterId, masterIds))
          .groupBy(wmsTables.productMatchings.masterId);

        const statsMap = results.reduce(
          (acc, stat) => {
            if (stat.masterId) {
              acc[stat.masterId] = {
                totalVariants: stat.totalVariants,
                matchedVariants: stat.matchedVariants,
                pendingVariants: stat.pendingVariants,
                ignoredVariants: stat.ignoredVariants,
                matchingRate:
                  stat.totalVariants > 0 ? Math.round((stat.matchedVariants / stat.totalVariants) * 100) : 0,
              };
            }
            return acc;
          },
          {} as Record<
            string,
            {
              totalVariants: number;
              matchedVariants: number;
              pendingVariants: number;
              ignoredVariants: number;
              matchingRate: number;
            }
          >,
        );

        return masterIds.map((masterId) => ({
          masterId,
          ...(statsMap[masterId] || {
            totalVariants: 0,
            matchedVariants: 0,
            pendingVariants: 0,
            ignoredVariants: 0,
            matchingRate: 0,
          }),
        }));
      },
      tx as MergedTx | undefined,
    );
  }
}
