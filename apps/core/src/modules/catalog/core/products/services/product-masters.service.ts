import { Injectable, Logger, forwardRef, Inject, NotFoundException, BadRequestException } from '@nestjs/common';
import { DbService, InjectDb } from '@app/db';
import { ConflictError } from '@app/shared';
import { InjectPublisher, PublisherFor } from '@app/events';
import { PRODUCT_STREAM } from '@packages/event-contracts';
import {
  ProductMaster,
  ProductMasterVersion,
  UpdateProductMasterVersion,
  DbTransaction,
  OptionDiff,
  ProductMasterWithVersion,
  ProductDetailDto,
  PriceSummary,
} from '../../../catalog.types';
import { ProductMasterMapper } from '../mappers';
import {
  type PimSchema,
  productMasters,
  productMasterVersions,
  productMasterCategories,
  productCategories,
  productOptionGroups,
  productOptionValues,
  productOptionGroupDisplays,
  productOptionValueDisplays,
  productVariants,
  variantOptionValues,
  productImages,
  productMasterOptionGroups,
  productMasterVariants,
  productVariantPriceCache,
  productMasterPricingRules,
  productMasterPurchaseConstraints,
  productPurchaseConstraints,
  productMasterQuantityDiscounts,
  productQuantityDiscounts,
  productTagValues,
  tagValues,
  tagGroups,
} from '../../../schema/catalog.schema';
import { eq, and, or, ilike, count, asc, desc, gte, lte, inArray, isNull, isNotNull, sql } from 'drizzle-orm';
import { keywordMatch } from '../../../common/keyword-match';
import { MAX_BULK_PRODUCTS } from '../../../operations/bulk/dto/bulk-operations.dto';
import { ProductVersionsService } from './product-versions.service';
import { resolveMasterSort } from './product-masters-sort.util';
import { resolveMasterListPaging } from './product-masters-paging.util';
import { PricingCalculatorService } from '../../pricing/pricing-calculator.service';
import { VariantPriceCacheService } from '../../pricing/variant-price-cache.service';
import { v7 as uuidv7 } from 'uuid';
import { deleteEntitiesIfUnmapped } from '../../version-isolation/delete-if-unmapped';
import { removeOrphanVariantStock } from '../../version-isolation/remove-orphan-variant-stock';
import { diffFields, recordProductAudit } from './product-audit-log';
import { lockProductMasters } from './product-master-lock';
import { DraftOwnedByOtherError, isOwnedByOther } from './draft-owner';
import {
  SkuLinkFilter,
  SkuLinkRow,
  SkuLinkState,
  buildSkuLinkFilterCondition,
  hasSkuBarcodeCondition,
  skuLinkRowsSql,
  summarizeSkuLinks,
} from './product-masters-sku-link';
import { ProductVersionDto } from '../dto/entities/master-version.entity';
import { MasterProductWithPrimaryVersionDto } from '../dto/products/product-response.dto';
import { ProductMasterVersionEntity } from '../../../schema/catalog.schema.types';
import { ProductReadAssembler } from '../assemblers/product-read.assembler';
import { ProductMatchingService } from '../../../../product-matching/services/product-matching.service';
import {
  ProductSellableQuantityService,
  SoldOutState,
} from '../../../../inventory/product-sellable-quantity/services/product-sellable-quantity.service';

/** 공급처 필터에서 '미지정'(supplier_id IS NULL) 을 가리키는 sentinel. */
export const UNASSIGNED_SUPPLIER = 'unassigned';

/** 목록에 내려주는 상품당 품목 미리보기 상한. 잘린 나머지는 variantCount 와의 차이로 알 수 있다. */
export const VARIANT_PREVIEW_LIMIT = 20;

export type VariantPreview = {
  variantId: string;
  /** 수동 지정 이름이 없으면 옵션값 표시명을 ' / ' 로 이은 값. */
  name: string;
  basePrice: number | null;
  membershipPrice: number | null;
  status: string;
};

export type VariantPreviewWithSkuLink = VariantPreview & { skuLinkState: SkuLinkState; skuCount: number };

type VersionOptionValueDisplay = {
  optionValueId: string;
  displayName: string;
  colorCode: string | null;
  imageUrl: string | null;
  sortOrder: number | null;
};

type VersionOptionGroupWithDisplays = {
  optionGroupId: string;
  displayName: string;
  description: string | null;
  sortOrder: number | null;
  values: VersionOptionValueDisplay[];
};

// Master 목록 조회 모드
type MasterListMode =
  | 'active' // active 버전만
  | 'active-or-inactive' // active 우선, 없으면 최신 inactive
  | 'all'; // active 우선 → 최신 inactive → 최신 draft (draft만 있는 신규 상품 포함)

export type MasterListFilters = {
  mode?: MasterListMode;
  categoryId?: string;
  brand?: string;
  name?: string;
  page?: number;
  limit?: number;
  deleted?: boolean;
  ids?: string[];
  status?: 'active' | 'inactive' | 'draft';
  productType?: 'regular_sale' | 'limited_edition';
  createdBy?: string;
  supplierId?: string | string[];
  createdFrom?: string;
  createdTo?: string;
  sort?: 'createdAt' | 'name' | 'updatedAt';
  order?: 'asc' | 'desc';
  // 품절 상태 필터. soldOutState 는 후처리 계산이라 SQL 페이징과 함께 걸 수 없어
  // 별도 경로로 처리한다. all=필터 없음.
  stock?: 'all' | 'in_stock' | 'partial' | 'sold_out';
  skuLink?: SkuLinkFilter;
};

/** 필터에 걸린 상품 1건. 목록의 집계는 없고, 일괄 작업에 필요한 id + 정책 플래그만 담는다. */
export type MasterSelectionItem = {
  masterId: string;
  hideMembershipPriceForNonMembers: boolean;
  isVisibleToMembersOnly: boolean;
  isOverseas: boolean;
};

@Injectable()
export class ProductMastersService {
  private readonly logger = new Logger(ProductMastersService.name);

  constructor(
    @InjectDb() private readonly db: DbService<PimSchema>,

    @InjectPublisher(PRODUCT_STREAM)
    private readonly productPublisher: PublisherFor<typeof PRODUCT_STREAM>,

    @Inject(forwardRef(() => ProductVersionsService))
    private readonly productVersionsService: ProductVersionsService,

    private readonly productReadAssembler: ProductReadAssembler,
    private readonly pricingCalculatorService: PricingCalculatorService,
    private readonly priceCacheService: VariantPriceCacheService,
    private readonly productSellableQuantity: ProductSellableQuantityService,

    @Inject(forwardRef(() => ProductMatchingService))
    private readonly productMatchingService: ProductMatchingService,
  ) {}

  /**
   * ProductVariantCreated 를 outbox 에 적재하고, Product Matching BC 를 직접 부른다.
   *
   * 이벤트는 호출자의 트랜잭션에 행으로 남는다 — 롤백되면 이벤트도 사라지고, 봉투의 테넌트는 그 행이 든 DB 로
   * 찍힌다(`core-no-direct-publish.spec`). 그래서 적재 실패는 삼키지 않고 트랜잭션을 실패시킨다.
   */
  private async enqueueVariantCreatedEvent(
    version: ProductMasterVersion,
    variant: any,
    tx: DbTransaction,
  ): Promise<void> {
    await this.productPublisher.enqueue(
      {
        eventType: 'ProductVariantCreated',
        aggregateId: version.masterId,
        payload: {
          masterId: version.masterId,
          versionId: version.id,
          productName: version.name,
          variantId: variant.id,
          variantName: variant.variantName,
          isDefault: variant.isDefault ?? false,
          status: variant.status ?? 'active',

          // 재고 관리 설정 (현재는 기본값, 추후 master 테이블에 필드 추가)
          inventoryManagement: true,
          preStockSellable: false,
          alwaysSellableZeroStock: false,

          createdAt: new Date().toISOString(),
        },
      },
      tx,
    );

    this.logger.log(`📥 Enqueued ProductVariantCreated: ${variant.id} (${version.name})`);

    try {
      // 매칭도 같은 트랜잭션에 쓰되, 실패가 상품 생성까지 깨지 않게 savepoint 로 감싼다
      await tx.transaction((savepoint) =>
        this.productMatchingService.handleVariantCreated(
          {
            masterId: version.masterId,
            productName: version.name,
            variantId: variant.id,
            variantName: variant.variantName ?? undefined,
            inventoryManagement: true,
            preStockSellable: false,
            alwaysSellableZeroStock: false,
          },
          savepoint,
        ),
      );
    } catch (error) {
      this.logger.error(`❌ Failed to create product matching for variant: ${variant.id}`, error.stack);
      // 매칭 생성 실패해도 트랜잭션은 커밋한다.
    }
  }

  async createMaster(ownerId: string, tx?: DbTransaction): Promise<ProductMasterVersion> {
    return this.db.run(async (tx) => {
      const masterId = uuidv7();
      const versionId = uuidv7();

      // 1. 마스터 메타데이터 생성
      const [master] = await tx
        .insert(productMasters)
        .values({
          id: masterId,
          createdBy: ownerId,
        })
        .returning();

      // 2. 첫 번째 버전 생성 (생성자를 draft 소유자로 기록 → '내 작성중 상품' 목록의 기준)
      const versionData = {
        id: versionId,
        masterId: masterId,
        draftOwnerId: ownerId,
        createdBy: ownerId,
        status: 'draft' as const,
      };

      const [version] = await tx.insert(productMasterVersions).values(versionData).returning();

      // 3. 항상 기본 variant 1개 생성 (옵션 없음)
      const [variant] = await tx
        .insert(productVariants)
        .values({
          variantName: null,
          isDefault: true,
          status: 'active',
        })
        .returning();

      // 4. 매핑 테이블에 연결
      await tx.insert(productMasterVariants).values({
        id: uuidv7(),
        masterId: masterId,
        variantId: variant.id,
        versionId: version.id,
        createdAt: new Date(),
      });

      // 5. WMS 이벤트 적재(outbox, 같은 트랜잭션)
      await this.enqueueVariantCreatedEvent(version, variant, tx);

      await recordProductAudit(tx, { masterId, versionId, action: 'created', userId: ownerId });

      return version;
    }, tx);
  }

  private async _linkCategories(
    masterId: string,
    versionId: string,
    categoryIds: string[],
    primaryCategoryId: string | undefined,
    tx: DbTransaction,
  ): Promise<void> {
    if (!categoryIds || categoryIds.length === 0) {
      return;
    }

    // Validate categories exist
    const existingCategories = await tx
      .select({ id: productCategories.id })
      .from(productCategories)
      .where(inArray(productCategories.id, categoryIds));

    const existingCategoryIds = existingCategories.map((c) => c.id);
    const missingCategoryIds = categoryIds.filter((id) => !existingCategoryIds.includes(id));

    if (missingCategoryIds.length > 0) {
      throw new NotFoundException(`Categories not found: ${missingCategoryIds.join(', ')}`);
    }

    // Validate primaryCategoryId if provided
    if (primaryCategoryId && !categoryIds.includes(primaryCategoryId)) {
      throw new BadRequestException('primaryCategoryId must be one of the categoryIds');
    }

    // Create category relations
    const categoryRelations = categoryIds.map((categoryId) => ({
      masterId: masterId,
      versionId: versionId,
      categoryId: categoryId,
      isPrimary: categoryId === primaryCategoryId,
      createdAt: new Date(),
    }));

    await tx.insert(productMasterCategories).values(categoryRelations);
  }

  async getVersionById(
    versionId: string,
    options?: { includeDeleted?: boolean },
    tx?: DbTransaction,
  ): Promise<ProductMasterVersion> {
    if (!versionId) {
      throw new BadRequestException('Version ID is required');
    }

    const conditions = [eq(productMasterVersions.id, versionId)];
    if (!options?.includeDeleted) {
      conditions.push(isNull(productMasterVersions.deletedAt));
    }

    const version = await this.db.run(async (tx) => {
      const result = await tx
        .select()
        .from(productMasterVersions)
        .where(and(...conditions));

      return result.length > 0 ? result[0] : null;
    }, tx);

    if (!version) {
      throw new NotFoundException(`Version ${versionId} not found`);
    }

    return version;
  }

  async getMasterDetail(masterId: string, tx?: DbTransaction): Promise<ProductDetailDto> {
    return this.productReadAssembler.getMasterDetail(masterId, undefined, tx);
  }

  /**
   * options 는 HTTP 를 거치지 않는 내부 호출(엑셀 내보내기)만 쓴다 — 한 쪽 상한을 올리고
   * 화면용 품목 미리보기를 건너뛴다.
   */
  async getMasters(
    filters?: MasterListFilters,
    tx?: DbTransaction,
    options?: { maxLimit?: number; withPreviews?: boolean },
  ): Promise<{
    data: {
      product: ProductMasterWithVersion;
      aggregate: {
        optionGroupNames: string[];
        variantCount: number;
        variantPreviews: VariantPreviewWithSkuLink[];
        thumbnail: string | null;
        priceSummary: PriceSummary | null;
        soldOutState: SoldOutState;
        unlinkedVariantCount: number;
      };
    }[];
    total: number;
    page: number;
    limit: number;
  }> {
    return this.db.run(async (trx) => {
      // ===== 페이징 기초 계산 =====
      const { page, limit, offset } = resolveMasterListPaging(filters ?? {}, options?.maxLimit);

      const { mode, rankedVersionsSubquery, categoryIds, whereClause } = await this.buildMasterListScope(
        trx,
        filters ?? {},
      );

      // ===== COUNT 쿼리 =====
      // Drizzle 빌더는 mutable이므로 count/data를 별개 인스턴스로 만든다.
      // 사내 컨벤션: sales-channels.service.ts:126-148 참고.
      const countBaseQuery =
        mode === 'active'
          ? trx
              .select({ c: count() })
              .from(productMasters)
              .innerJoin(productMasterVersions, eq(productMasters.id, productMasterVersions.masterId))
          : trx
              .select({ c: count() })
              .from(productMasters)
              .innerJoin(rankedVersionsSubquery!, eq(productMasters.id, rankedVersionsSubquery!.masterId))
              .innerJoin(productMasterVersions, eq(rankedVersionsSubquery!.versionId, productMasterVersions.id));

      const countQuery =
        categoryIds && categoryIds.length > 0
          ? countBaseQuery.innerJoin(
              productMasterCategories,
              and(
                eq(productMasterCategories.masterId, productMasters.id),
                eq(productMasterCategories.versionId, productMasterVersions.id),
                inArray(productMasterCategories.categoryId, categoryIds),
              ),
            )
          : countBaseQuery;

      // ===== DATA 쿼리 (정렬 및 페이지네이션) =====
      const dataBaseQuery =
        mode === 'active'
          ? trx
              .select()
              .from(productMasters)
              .innerJoin(productMasterVersions, eq(productMasters.id, productMasterVersions.masterId))
          : trx
              .select()
              .from(productMasters)
              .innerJoin(rankedVersionsSubquery!, eq(productMasters.id, rankedVersionsSubquery!.masterId))
              .innerJoin(productMasterVersions, eq(rankedVersionsSubquery!.versionId, productMasterVersions.id));

      const dataQueryWithCategory =
        categoryIds && categoryIds.length > 0
          ? dataBaseQuery.innerJoin(
              productMasterCategories,
              and(
                eq(productMasterCategories.masterId, productMasters.id),
                eq(productMasterCategories.versionId, productMasterVersions.id),
                inArray(productMasterCategories.categoryId, categoryIds),
              ),
            )
          : dataBaseQuery;

      const filteredDataQuery = whereClause ? dataQueryWithCategory.where(whereClause) : dataQueryWithCategory;
      const { column: sortColumn, direction: sortDirection } = resolveMasterSort(filters?.sort, filters?.order);
      // 안정 페이지네이션을 위해 master id 를 2차 정렬키로 고정
      const orderedQuery = filteredDataQuery.orderBy(sortDirection(sortColumn), desc(productMasters.id));

      let rawData: Awaited<typeof orderedQuery>;
      let total: number;

      const [{ c }] = await (whereClause ? countQuery.where(whereClause) : countQuery);
      total = c;
      rawData = await orderedQuery.limit(limit).offset(offset);

      // ===== 결과 가공: ProductMasterWithVersion + aggregate 데이터 =====

      // ===== 배치 쿼리로 N+1 문제 해결 =====
      const versionIds = rawData.map((item) => item.product_master_versions.id);

      if (versionIds.length === 0) {
        return { data: [], total, page, limit };
      }

      // 한 번에 모든 optionGroup names 조회 (displayName 기준)
      const optionGroupNamesResult = await trx
        .select({
          versionId: productMasterOptionGroups.versionId,
          names: sql<
            string[]
          >`array_agg(DISTINCT ${productOptionGroupDisplays.displayName} ORDER BY ${productOptionGroupDisplays.displayName})`,
        })
        .from(productMasterOptionGroups)
        .innerJoin(
          productOptionGroupDisplays,
          and(
            eq(productMasterOptionGroups.optionGroupId, productOptionGroupDisplays.optionGroupId),
            eq(productMasterOptionGroups.versionId, productOptionGroupDisplays.versionId),
            eq(productOptionGroupDisplays.locale, 'ko-KR'),
          ),
        )
        .where(inArray(productMasterOptionGroups.versionId, versionIds))
        .groupBy(productMasterOptionGroups.versionId);

      // 한 번에 모든 variant count 조회
      const variantCounts = await trx
        .select({
          versionId: productMasterVariants.versionId,
          count: count(),
        })
        .from(productMasterVariants)
        .where(inArray(productMasterVariants.versionId, versionIds))
        .groupBy(productMasterVariants.versionId);

      // 엑셀 내보내기는 화면 렌더가 아니라 미리보기를 만들지 않는다.
      const variantPreviewMap =
        options?.withPreviews === false
          ? new Map<string, VariantPreview[]>()
          : await this.getVariantPreviewsByVersionIds(versionIds, trx);

      // 한 번에 모든 primary 이미지 조회 (thumbnail용)
      const thumbnailMap = await this.productReadAssembler.getPrimaryImagesByVersionIds(versionIds, trx);

      const priceSummaryMap = await this.priceCacheService.getPriceSummariesByVersionIds(versionIds, trx);

      // 한 번에 모든 품절 상태 집계 (현재 페이지 기준 상수 쿼리 1회).
      const soldOutStateMap = await this.productSellableQuantity.getSoldOutStateByVersionIds(versionIds, trx);

      const skuLinks = summarizeSkuLinks(await trx.execute<SkuLinkRow>(skuLinkRowsSql(versionIds)));

      // Map으로 변환 (O(1) 조회)
      const optionGroupNamesMap = new Map(optionGroupNamesResult.map((item) => [item.versionId, item.names]));
      const variantCountMap = new Map(variantCounts.map((item) => [item.versionId, item.count]));

      // 결과 조합 (더 이상 비동기 쿼리 없음)
      const data = rawData.map((item) => {
        const master = item.product_masters;
        const version = item.product_master_versions;

        const product: ProductMasterWithVersion = {
          ...master,
          version,
        };

        return {
          product,
          aggregate: {
            optionGroupNames: optionGroupNamesMap.get(version.id) ?? [],
            variantCount: variantCountMap.get(version.id) ?? 0,
            variantPreviews: (variantPreviewMap.get(version.id) ?? []).map((preview) => ({
              ...preview,
              skuLinkState: skuLinks.byVariant.get(preview.variantId)?.state ?? 'unlinked',
              skuCount: skuLinks.byVariant.get(preview.variantId)?.skuCount ?? 0,
            })),
            thumbnail: thumbnailMap.get(version.id) ?? null,
            priceSummary: priceSummaryMap.get(version.id) ?? null,
            soldOutState: soldOutStateMap.get(version.id) ?? 'none',
            unlinkedVariantCount: skuLinks.unlinkedCountByVersion.get(version.id) ?? 0,
          },
        };
      });

      return {
        data,
        total,
        page,
        limit,
      };
    }, tx);
  }

  /**
   * 필터에 걸린 상품 전량의 id + 정책 플래그. 목록의 집계(미리보기·가격·품절)는 전부 건너뛴다.
   *
   * 정책 플래그를 함께 싣는 이유: 화면의 일괄 정책 변경 모달이 선택 항목의 플래그를 세어
   * "몇 건이 바뀝니다"를 보여준다. id 만 주면 그 수가 전부 false 로 잡혀 틀린 수를 보고한다.
   * 세 플래그는 이미 조인된 product_master_versions 의 컬럼이라 쿼리가 늘지 않는다.
   *
   * page/limit 은 무시한다 — 다만 **상한+1 행에서 끊는다**(아래 SELECTION_ROW_LIMIT).
   * 상한 초과를 알아채는 데 필요한 만큼만 읽고 그 이상은 메모리에 올리지 않기 위해서다.
   * 그래서 초과 상황의 total 은 "정확한 전체 건수"가 아니라 "상한+1"이다 — 호출부는
   * 그 수를 표시용으로 쓰지 말고 상한 초과 판정에만 써야 한다(컨트롤러가 400 으로 끊는다).
   */
  async getMasterSelection(
    filters: MasterListFilters,
    tx?: DbTransaction,
  ): Promise<{ items: MasterSelectionItem[]; total: number }> {
    return this.db.run(async (trx) => {
      const { mode, rankedVersionsSubquery, categoryIds, whereClause } = await this.buildMasterListScope(trx, filters);

      const projection = {
        masterId: productMasters.id,
        hideMembershipPriceForNonMembers: productMasterVersions.hideMembershipPriceForNonMembers,
        isVisibleToMembersOnly: productMasterVersions.isVisibleToMembersOnly,
        isOverseas: productMasterVersions.isOverseas,
      };

      // COUNT/DATA 쿼리와 같은 형태의 세 번째 형제. Drizzle 빌더는 mutable 이라
      // 조인 체인은 여기서 새로 짓는다.
      //
      // DISTINCT ON (product_masters.id): 아래 LIMIT 이 **마스터 수**를 세게 만드는 장치다.
      // 카테고리 이너 조인은 같은 마스터 행을 여러 벌 만들 수 있어(팬아웃), 원시 행에
      // LIMIT 을 걸면 5001행이 마스터 2600개로 줄어드는 일이 생긴다 — 상한을 넘겼는데도
      // 안 넘긴 것처럼 보이고 선택은 조용히 잘린다. DISTINCT ON 을 먼저 걸면 LIMIT 이
      // 세는 단위가 마스터가 된다. (투영 컬럼은 전부 마스터/버전 쪽이라 팬아웃으로 생긴
      // 중복 행은 값이 완전히 같고, 어느 행이 남든 결과가 같다.)
      const baseQuery =
        mode === 'active'
          ? trx
              .selectDistinctOn([productMasters.id], projection)
              .from(productMasters)
              .innerJoin(productMasterVersions, eq(productMasters.id, productMasterVersions.masterId))
          : trx
              .selectDistinctOn([productMasters.id], projection)
              .from(productMasters)
              .innerJoin(rankedVersionsSubquery!, eq(productMasters.id, rankedVersionsSubquery!.masterId))
              .innerJoin(productMasterVersions, eq(rankedVersionsSubquery!.versionId, productMasterVersions.id));

      const withCategory =
        categoryIds && categoryIds.length > 0
          ? baseQuery.innerJoin(
              productMasterCategories,
              and(
                eq(productMasterCategories.masterId, productMasters.id),
                eq(productMasterCategories.versionId, productMasterVersions.id),
                inArray(productMasterCategories.categoryId, categoryIds),
              ),
            )
          : baseQuery;

      // 상한을 넘겼다는 걸 알아채는 데 필요한 최소 행수. 넘겼으면 컨트롤러가 400 으로
      // 끊으므로 그 이상은 읽어봐야 버려진다 — 상한 초과 호출이 전량을 메모리에 올리지
      // 않게 하는 게 이 LIMIT 의 전부다.
      const limited = (whereClause ? withCategory.where(whereClause) : withCategory).limit(MAX_BULK_PRODUCTS + 1);
      const rows = await limited;

      // 한 버전이 categoryIds 안의 카테고리 여러 개에 매핑돼 있으면 위 이너 조인이 같은
      // 마스터 행을 여러 벌 만든다(팬아웃). 목록(getMasters)의 COUNT/DATA 도 같은 이유로
      // 부풀지만 그건 물려받은 동작이라 여기서 고치지 않는다 — 반면 **선택 결과는
      // 벌크 액션의 대상 목록이자 5000건 상한의 판정 근거**라서, 상한은 distinct 마스터
      // 수로 세야 맞다. 중복이 섞이면 실제 4000개인 선택이 상한에 걸려 거부된다.
      // 위 DISTINCT ON 이 이미 마스터당 한 행을 보장하지만, 이 루프는 그 보장이 깨진
      // 데이터(한 마스터에 active 버전이 둘 이상)에서도 결과가 성립하게 남겨 둔다.
      // 첫 등장 순서는 유지한다.
      const seen = new Set<string>();
      const items: MasterSelectionItem[] = [];
      for (const row of rows) {
        if (seen.has(row.masterId)) continue;
        seen.add(row.masterId);
        items.push(row);
      }

      // total 을 별도 COUNT 쿼리로 다시 세지 않는다 — 상한 이하면 전량을 손에 쥐고 있어
      // items.length 가 정의상 같은 값이고(중복 제거 **후**의 수), 쿼리가 하나 줄어든다.
      // 상한을 넘었으면 items.length 는 MAX_BULK_PRODUCTS + 1 에서 멈추는데, 그 값이면
      // 컨트롤러의 `total > MAX_BULK_PRODUCTS` 가 그대로 걸린다.
      return { items, total: items.length };
    }, tx);
  }

  /**
   * 목록 조회와 선택 조회가 공유하는 "어떤 상품이 걸리는가" 스코프.
   *
   * 두 경로가 같은 필터를 보게 만드는 게 이 메서드의 존재 이유다 — 갈라지면
   * 화면에 안 보이는 상품이 일괄 수정 대상에 섞인다.
   * 등가성은 product-masters-selection.integration.spec.ts 가 지킨다.
   */
  private async buildMasterListScope(trx: DbTransaction, filters: MasterListFilters) {
    const mode = filters.mode ?? 'active';
    const deleted = filters.deleted ?? false;
    const stockFilter = filters.stock && filters.stock !== 'all' ? filters.stock : undefined;

    // ===== 모드별 버전 선택 서브쿼리 =====
    // - active: 서브쿼리 불필요 — productMasterVersions에 직접 status/deletedAt 조건을 건다.
    // - active-or-inactive: master당 active 우선 → 최신 inactive 1개를 ROW_NUMBER로 선택.
    // - all: active 우선 → 최신 inactive → 최신 draft. draft만 있는 신규 상품도 목록에 나온다.
    const rankedVersionStatuses: ('active' | 'inactive' | 'draft')[] =
      mode === 'all' ? ['active', 'inactive', 'draft'] : ['active', 'inactive'];
    const rankedVersionsSubquery =
      mode === 'active'
        ? null
        : trx
            .select({
              masterId: productMasterVersions.masterId,
              versionId: productMasterVersions.id,
              status: productMasterVersions.status,
              createdAt: productMasterVersions.createdAt,
              rn: sql<number>`
                  ROW_NUMBER() OVER (
                    PARTITION BY ${productMasterVersions.masterId}
                    ORDER BY
                      CASE
                        WHEN ${productMasterVersions.status} = 'active' THEN 0
                        WHEN ${productMasterVersions.status} = 'inactive' THEN 1
                        ELSE 2
                      END,
                      ${productMasterVersions.createdAt} DESC
                  )
                `.as('rn'),
            })
            .from(productMasterVersions)
            .where(
              and(
                inArray(productMasterVersions.status, rankedVersionStatuses),
                isNull(productMasterVersions.deletedAt),
              ),
            )
            .as('ranked_versions');

    // ===== 카테고리 필터: 하위 카테고리 포함 ID 목록 (Recursive CTE) =====
    let categoryIds: string[] | undefined;

    if (filters.categoryId) {
      // Recursive CTE로 카테고리 트리 조회
      const categoryTreeResult = await trx.execute<{ id: string }>(sql`
          WITH RECURSIVE category_tree AS (
            -- Base: 선택된 카테고리
            SELECT id
            FROM ${productCategories}
            WHERE id = ${filters.categoryId}

            UNION ALL

            -- Recursive: 자식 카테고리들
            SELECT pc.id
            FROM ${productCategories} pc
            INNER JOIN category_tree ct ON pc.parent_id = ct.id
          )
          SELECT id FROM category_tree
        `);

      categoryIds = categoryTreeResult.map((row) => row.id);
    }

    // ===== 공통 where 조건 빌드 =====
    const whereConditions: any[] = [];

    // soft delete 필터
    if (!deleted) {
      whereConditions.push(isNull(productMasters.deletedAt));
    }

    // brand 필터
    if (filters.brand) {
      whereConditions.push(ilike(productMasterVersions.brand, `%${filters.brand}%`));
    }

    // 키워드 검색: 상품명 + 품번코드 부분 일치 (대소문자·공백 무시, 토큰 AND), 또는 연결된 SKU 바코드 완전 일치
    if (filters.name) {
      const match = keywordMatch(filters.name, [productMasterVersions.name, productMasterVersions.productCode]);
      if (match) whereConditions.push(or(match, hasSkuBarcodeCondition(filters.name.trim())));
    }

    // ids 필터 (배치 조회용)
    if (filters.ids && filters.ids.length > 0) {
      whereConditions.push(inArray(productMasters.id, filters.ids));
    }

    // 상품 유형 필터
    if (filters.productType) {
      whereConditions.push(eq(productMasterVersions.productType, filters.productType));
    }

    if (filters.status) {
      whereConditions.push(eq(productMasterVersions.status, filters.status));
    }

    // 등록자 필터 — 등록일과 같은 기준(product_masters)이라 버전 수정자와 섞이지 않는다.
    if (filters.createdBy) {
      whereConditions.push(eq(productMasters.createdBy, filters.createdBy));
    }

    // 공급처는 다중 선택 가능 — 콤마 목록으로 들어오면 OR 로 묶는다.
    // 'unassigned' 는 공급처 미지정(IS NULL) 을 뜻한다. UUID 와 섞어 보낼 수 있다.
    const supplierIds = typeof filters.supplierId === 'string' ? [filters.supplierId] : (filters.supplierId ?? []);
    if (supplierIds.length > 0) {
      const includeUnassigned = supplierIds.includes(UNASSIGNED_SUPPLIER);
      const concreteIds = supplierIds.filter((id) => id !== UNASSIGNED_SUPPLIER);
      const supplierConditions = [
        ...(concreteIds.length > 0 ? [inArray(productMasterVersions.supplierId, concreteIds)] : []),
        ...(includeUnassigned ? [isNull(productMasterVersions.supplierId)] : []),
      ];
      // or() 는 인자가 1개면 그대로 통과하므로 단일 조건도 안전하다.
      whereConditions.push(supplierConditions.length === 1 ? supplierConditions[0] : or(...supplierConditions));
    }

    // 등록일 범위 필터 — 화면 '등록일' 컬럼과 동일하게 product_masters.createdAt 기준
    if (filters.createdFrom) {
      whereConditions.push(gte(productMasters.createdAt, new Date(filters.createdFrom)));
    }
    if (filters.createdTo) {
      whereConditions.push(lte(productMasters.createdAt, new Date(filters.createdTo)));
    }

    // 품절 필터는 읽기모델(product_sellable_quantity_projections)을 SQL 조건으로 사용한다.
    // 이전처럼 전체 상품을 앱 메모리로 가져와 실시간 계산한 뒤 slice 하면 상품 수에 비례해 느려지고
    // DB count/limit/offset도 무력화된다.
    if (stockFilter) {
      whereConditions.push(this.buildStockFilterCondition(stockFilter));
    }

    if (filters.skuLink && filters.skuLink !== 'all') {
      whereConditions.push(buildSkuLinkFilterCondition(filters.skuLink));
    }

    // 모드별 버전 필터: active는 productMasterVersions 컬럼으로, 다른 모드는 ranked subquery의 rn=1로.
    if (mode === 'active') {
      whereConditions.push(eq(productMasterVersions.status, 'active'));
      whereConditions.push(isNull(productMasterVersions.deletedAt));
    } else {
      whereConditions.push(eq(rankedVersionsSubquery!.rn, 1));
    }

    // ===== 최종 where 절 빌드 =====
    const whereClause = whereConditions.length > 0 ? and(...whereConditions) : undefined;

    return { mode, rankedVersionsSubquery, categoryIds, whereClause };
  }

  /** 이름은 수동 지정값 우선, 없으면 옵션값 표시명을 옵션그룹 순서대로 잇는다(상세 화면과 같은 규칙). */
  private async getVariantPreviewsByVersionIds(
    versionIds: string[],
    trx: DbTransaction,
  ): Promise<Map<string, VariantPreview[]>> {
    if (versionIds.length === 0) {
      return new Map();
    }

    const rankedVariants = trx
      .select({
        versionId: productMasterVariants.versionId,
        variantId: productVariants.id,
        variantName: productVariants.variantName,
        status: productVariants.status,
        basePrice: productVariantPriceCache.basePrice,
        membershipPrice: productVariantPriceCache.membershipPrice,
        rn: sql<number>`
          ROW_NUMBER() OVER (
            PARTITION BY ${productMasterVariants.versionId}
            ORDER BY ${productVariants.displayOrder} ASC, ${productVariants.createdAt} ASC
          )
        `.as('rn'),
      })
      .from(productMasterVariants)
      .innerJoin(productVariants, eq(productMasterVariants.variantId, productVariants.id))
      .leftJoin(
        productVariantPriceCache,
        and(
          eq(productVariantPriceCache.versionId, productMasterVariants.versionId),
          eq(productVariantPriceCache.variantId, productVariants.id),
        ),
      )
      .where(inArray(productMasterVariants.versionId, versionIds))
      .as('ranked_variants');

    const rows = await trx
      .select()
      .from(rankedVariants)
      .where(sql`${rankedVariants.rn} <= ${VARIANT_PREVIEW_LIMIT}`)
      .orderBy(asc(rankedVariants.versionId), asc(rankedVariants.rn));

    if (rows.length === 0) {
      return new Map();
    }

    // 이름이 비어 있는 품목만 옵션값 표시명으로 채운다.
    const unnamedVariantIds = rows.filter((row) => !row.variantName).map((row) => row.variantId);
    const optionLabelMap = new Map<string, string[]>();

    if (unnamedVariantIds.length > 0) {
      // 옵션 값은 master 스코프가 없고 이름만 (master, version) 별로 있어서, 페이지의 versionIds
      // 전체로 조인하면 값 행을 공유하는 다른 상품의 이름이 붙는다.
      const optionRows = await trx
        .select({
          variantId: variantOptionValues.variantId,
          displayName: productOptionValueDisplays.displayName,
        })
        .from(productMasterVariants)
        .innerJoin(variantOptionValues, eq(variantOptionValues.variantId, productMasterVariants.variantId))
        .innerJoin(productOptionValues, eq(variantOptionValues.optionValueId, productOptionValues.id))
        .innerJoin(
          productOptionValueDisplays,
          and(
            eq(productOptionValueDisplays.optionValueId, productOptionValues.id),
            eq(productOptionValueDisplays.masterId, productMasterVariants.masterId),
            eq(productOptionValueDisplays.versionId, productMasterVariants.versionId),
            eq(productOptionValueDisplays.locale, 'ko-KR'),
          ),
        )
        .innerJoin(
          productOptionGroupDisplays,
          and(
            eq(productOptionGroupDisplays.optionGroupId, productOptionValues.optionGroupId),
            eq(productOptionGroupDisplays.masterId, productMasterVariants.masterId),
            eq(productOptionGroupDisplays.versionId, productMasterVariants.versionId),
            eq(productOptionGroupDisplays.locale, 'ko-KR'),
          ),
        )
        .where(
          and(
            inArray(productMasterVariants.versionId, versionIds),
            inArray(productMasterVariants.variantId, unnamedVariantIds),
          ),
        )
        .orderBy(asc(productOptionGroupDisplays.sortOrder), asc(productOptionValueDisplays.sortOrder));

      for (const option of optionRows) {
        const labels = optionLabelMap.get(option.variantId) ?? [];
        labels.push(option.displayName);
        optionLabelMap.set(option.variantId, labels);
      }
    }

    const previewMap = new Map<string, VariantPreview[]>();

    for (const row of rows) {
      const previews = previewMap.get(row.versionId) ?? [];
      previews.push({
        variantId: row.variantId,
        name: row.variantName ?? optionLabelMap.get(row.variantId)?.join(' / ') ?? '',
        basePrice: row.basePrice ?? null,
        membershipPrice: row.membershipPrice ?? null,
        status: row.status,
      });
      previewMap.set(row.versionId, previews);
    }

    return previewMap;
  }

  private buildStockFilterCondition(stockFilter: 'in_stock' | 'partial' | 'sold_out') {
    const hasSoldOutVariant = sql`
      EXISTS (
        SELECT 1
        FROM product_master_variants pmv_stock
        INNER JOIN product_sellable_quantity_projections psq_stock
          ON psq_stock.variant_id = pmv_stock.variant_id
          AND psq_stock.version_id = pmv_stock.version_id
        WHERE pmv_stock.version_id = ${productMasterVersions.id}
          AND psq_stock.reason IN ('MANUAL_OUT_OF_STOCK', 'INSUFFICIENT_COMPONENT_STOCK')
      )
    `;

    const hasNonSoldOutVariant = sql`
      EXISTS (
        SELECT 1
        FROM product_master_variants pmv_stock
        LEFT JOIN product_sellable_quantity_projections psq_stock
          ON psq_stock.variant_id = pmv_stock.variant_id
          AND psq_stock.version_id = pmv_stock.version_id
        WHERE pmv_stock.version_id = ${productMasterVersions.id}
          AND (
            psq_stock.variant_id IS NULL
            OR psq_stock.reason NOT IN ('MANUAL_OUT_OF_STOCK', 'INSUFFICIENT_COMPONENT_STOCK')
          )
      )
    `;

    if (stockFilter === 'sold_out') {
      return sql`${hasSoldOutVariant} AND NOT ${hasNonSoldOutVariant}`;
    }

    if (stockFilter === 'partial') {
      return sql`${hasSoldOutVariant} AND ${hasNonSoldOutVariant}`;
    }

    return sql`NOT ${hasSoldOutVariant}`;
  }

  /**
   * Draft 버전 수정
   * @param versionId - Version ID (product_master_versions.id)
   * @param data - 수정할 데이터
   * @param tx - 트랜잭션 객체 (선택)
   * @returns 수정된 버전
   */
  async updateVersion(
    versionId: string,
    data: UpdateProductMasterVersion,
    userId: string,
    tx?: DbTransaction,
    options: { ownerOnly?: boolean } = {},
  ): Promise<ProductMasterVersion> {
    if (!versionId) {
      throw new BadRequestException('Version ID is required');
    }

    return this.db.run(async (tx) => {
      const initial = await this.getVersionById(versionId, {}, tx);

      await lockProductMasters(tx, [initial.masterId]);

      const existingVersion = await this.getVersionById(versionId, {}, tx);

      if (existingVersion.status !== 'draft') {
        throw new BadRequestException('Only draft versions can be modified');
      }

      if (options.ownerOnly && isOwnedByOther(existingVersion.draftOwnerId, userId)) {
        throw new DraftOwnedByOtherError();
      }

      // 기본 필드 수정
      const {
        categoryIds,
        primaryCategoryId,
        migrationData,
        optionDiff,
        tagValueIds,
        thumbnailFileId,
        additionalImageFileIds,
        ...masterUpdateData
      } = data;

      if (
        masterUpdateData.hideMembershipPriceForNonMembers !== undefined &&
        masterUpdateData.isMembershipOnly === undefined
      ) {
        masterUpdateData.isMembershipOnly = masterUpdateData.hideMembershipPriceForNonMembers;
      } else if (
        masterUpdateData.isMembershipOnly !== undefined &&
        masterUpdateData.hideMembershipPriceForNonMembers === undefined
      ) {
        masterUpdateData.hideMembershipPriceForNonMembers = masterUpdateData.isMembershipOnly;
      }

      const touchesRelations = [
        categoryIds,
        primaryCategoryId,
        optionDiff,
        tagValueIds,
        thumbnailFileId,
        additionalImageFileIds,
      ].some((value) => value !== undefined);
      const relationsBefore = touchesRelations
        ? await this._loadAuditedRelations(existingVersion.masterId, versionId, tx)
        : {};

      const [updated] = await tx
        .update(productMasterVersions)
        .set({
          ...masterUpdateData,
          updatedAt: new Date(),
        })
        .where(eq(productMasterVersions.id, versionId))
        .returning();

      if (!updated) {
        throw new NotFoundException(`Failed to update version: ${versionId}`);
      }

      //이미지 처리 (product_images 테이블)

      // 1. 대표 이미지 (thumbnailFileId → product_images with isPrimary=true)
      if (thumbnailFileId !== undefined) {
        // 기존 대표 이미지 삭제
        await tx
          .delete(productImages)
          .where(and(eq(productImages.versionId, versionId), eq(productImages.isPrimary, true)));

        if (thumbnailFileId) {
          // 새 대표 이미지 추가
          await tx.insert(productImages).values({
            id: uuidv7(),
            versionId: versionId,
            fileId: thumbnailFileId,
            isPrimary: true,
            sortOrder: 0,
            createdAt: new Date(),
          });
        }
      }

      // 2. 부가 이미지 (additionalImageFileIds → product_images with isPrimary=false)
      if (additionalImageFileIds !== undefined) {
        // 기존 부가 이미지 삭제 (대표 이미지 제외)
        await tx
          .delete(productImages)
          .where(and(eq(productImages.versionId, versionId), eq(productImages.isPrimary, false)));

        // 새 부가 이미지 추가 (최대 5개)
        if (additionalImageFileIds.length > 0) {
          if (additionalImageFileIds.length > 5) {
            throw new BadRequestException('부가 이미지는 최대 5개까지 가능합니다');
          }

          const imageRecords = additionalImageFileIds.map((fileId, index) => ({
            id: uuidv7(),
            versionId: versionId,
            fileId: fileId,
            isPrimary: false,
            sortOrder: index + 1,
            createdAt: new Date(),
          }));

          await tx.insert(productImages).values(imageRecords);
        }
      }

      // 카테고리 업데이트
      if (categoryIds !== undefined) {
        await tx
          .delete(productMasterCategories)
          .where(
            and(
              eq(productMasterCategories.masterId, updated.masterId),
              eq(productMasterCategories.versionId, updated.id),
            ),
          );

        if (categoryIds.length > 0) {
          await this._linkCategories(updated.masterId, updated.id, categoryIds, primaryCategoryId, tx);
        }
      }

      // 옵션 diff 처리
      if (optionDiff) {
        const structureChanged = await this._applyOptionDiff(versionId, updated.masterId, optionDiff, tx);

        // 옵션 구조 변경 시 variants 재생성
        if (structureChanged) {
          const changeType = optionDiff.add || optionDiff.remove ? 'option_group_changed' : 'option_value_changed';

          this.logger.log(
            `Option structure changed for version ${versionId}. Regenerating variants (${changeType})...`,
          );

          await this._regenerateVariantsForVersion(updated.masterId, updated.id, changeType, tx);
        }
      }

      // 태그 값 업데이트
      if (data.tagValueIds !== undefined) {
        await tx
          .delete(productTagValues)
          .where(and(eq(productTagValues.masterId, updated.masterId), eq(productTagValues.versionId, updated.id)));

        if (data.tagValueIds.length > 0) {
          const uniqueTagValueIds = [...new Set(data.tagValueIds)];

          if (uniqueTagValueIds.length !== data.tagValueIds.length) {
            throw new BadRequestException('Duplicate tag value IDs are not allowed');
          }

          const validTagValues = await tx
            .select({ id: tagValues.id })
            .from(tagValues)
            .where(and(inArray(tagValues.id, data.tagValueIds), eq(tagValues.isActive, true)));

          if (validTagValues.length !== data.tagValueIds.length) {
            const validIds = validTagValues.map((v) => v.id);
            const invalidIds = data.tagValueIds.filter((id) => !validIds.includes(id));
            throw new NotFoundException(`Tag values not found or inactive: ${invalidIds.join(', ')}`);
          }

          await tx.insert(productTagValues).values(
            data.tagValueIds.map((tagValueId) => ({
              masterId: updated.masterId,
              versionId: updated.id,
              tagValueId,
              createdAt: new Date(),
            })),
          );
        }
      }

      await recordProductAudit(tx, {
        masterId: updated.masterId,
        versionId,
        action: 'updated',
        userId,
        changes: {
          ...diffFields(existingVersion, masterUpdateData),
          ...(touchesRelations
            ? diffFields(relationsBefore, await this._loadAuditedRelations(updated.masterId, versionId, tx))
            : {}),
        },
      });

      return updated;
    }, tx);
  }

  private async _loadAuditedRelations(
    masterId: string,
    versionId: string,
    tx: DbTransaction,
  ): Promise<Record<string, unknown>> {
    const [categories, tags, images, optionGroups] = await Promise.all([
      tx
        .select({ categoryId: productMasterCategories.categoryId, isPrimary: productMasterCategories.isPrimary })
        .from(productMasterCategories)
        .where(and(eq(productMasterCategories.masterId, masterId), eq(productMasterCategories.versionId, versionId))),
      tx
        .select({ tagValueId: productTagValues.tagValueId })
        .from(productTagValues)
        .where(and(eq(productTagValues.masterId, masterId), eq(productTagValues.versionId, versionId))),
      tx
        .select({ fileId: productImages.fileId, isPrimary: productImages.isPrimary })
        .from(productImages)
        .where(eq(productImages.versionId, versionId))
        .orderBy(asc(productImages.sortOrder)),
      this._getVersionOptionGroupsWithDisplays(masterId, versionId, 'ko-KR', tx),
    ]);

    return {
      categoryIds: categories.map((c) => c.categoryId).sort(),
      primaryCategoryId: categories.find((c) => c.isPrimary)?.categoryId ?? null,
      tagValueIds: tags.map((t) => t.tagValueId).sort(),
      thumbnailFileId: images.find((i) => i.isPrimary)?.fileId ?? null,
      additionalImageFileIds: images.filter((i) => !i.isPrimary).map((i) => i.fileId),
      options: optionGroups,
    };
  }

  private generateOptionCombinations(optionGroups: any[]): any[][] {
    if (!optionGroups || optionGroups.length === 0) {
      return [];
    }

    if (optionGroups.length === 1) {
      return optionGroups[0].values.map((value: any) => [value]);
    }
    const [firstGroup, ...restGroups] = optionGroups;
    const restCombinations = this.generateOptionCombinations(restGroups);

    const combinations: any[][] = [];

    for (const value of firstGroup.values) {
      if (restCombinations.length === 0) {
        combinations.push([value]);
      } else {
        for (const restCombination of restCombinations) {
          combinations.push([value, ...restCombination]);
        }
      }
    }

    return combinations;
  }

  /**
   * Emit ProductMasterDeleted event
   */
  private async _emitMasterDeletedEvent(masterId: string, tx: DbTransaction): Promise<void> {
    await this.productPublisher.enqueue(
      {
        eventType: 'ProductMasterDeleted',
        aggregateId: masterId,
        payload: {
          masterId,
          deletedAt: new Date().toISOString(),
        },
      },
      tx,
    );

    this.logger.log(`📦 Enqueued ProductMasterDeleted: ${masterId}`);
  }

  /**
   * Soft delete a product
   */
  async deleteVersion(id: string, userId: string, tx?: DbTransaction): Promise<ProductMasterVersion> {
    const deleted = await this.db.run(async (tx) => {
      const initial = await this.getVersionById(id, { includeDeleted: true }, tx);

      if (!initial) {
        throw new NotFoundException(`Product with ID ${id} not found`);
      }

      await lockProductMasters(tx, [initial.masterId]);

      // 대기 중 공개 상태가 바뀔 수 있으므로 삭제 검사와 이벤트 판단을 잠금 안에서 다시 한다.
      const product = await this.getVersionById(id, { includeDeleted: true }, tx);
      if (!product) {
        throw new NotFoundException(`Product with ID ${id} not found`);
      }

      if (product.bulkSessionId) {
        throw new ConflictError('일괄 등록 세션이 관리하는 상품입니다. 세션을 취소하면 삭제할 수 있습니다.');
      }

      if (product.deletedAt) {
        throw new BadRequestException('Product is already deleted');
      }

      const [deleted] = await tx
        .update(productMasterVersions)
        .set({
          deletedAt: new Date(),
          deletedBy: userId,
          updatedAt: new Date(),
        })
        .where(eq(productMasterVersions.id, id))
        .returning();

      await recordProductAudit(tx, {
        masterId: product.masterId,
        versionId: id,
        action: 'deleted',
        userId,
        changes: { deletedAt: { old: null, new: deleted.deletedAt } },
      });

      if (product.status === 'active') {
        await this._emitMasterDeletedEvent(product.masterId, tx);
      }

      await this.productSellableQuantity.recalculateAndPublishForVersion(id, tx);

      return deleted;
    }, tx);

    return deleted;
  }

  /**
   * Restore a soft-deleted product
   */
  async restore(id: string, userId: string, tx?: DbTransaction): Promise<ProductMasterVersion> {
    return await this.db.run(async (tx) => {
      // Find product including deleted ones
      const [product] = await tx.select().from(productMasterVersions).where(eq(productMasterVersions.id, id));

      if (!product) {
        throw new NotFoundException(`Product with ID ${id} not found`);
      }

      if (!product.deletedAt) {
        throw new BadRequestException('Product is not deleted');
      }

      const [restored] = await tx
        .update(productMasterVersions)
        .set({
          deletedAt: null,
          deletedBy: null,
          updatedAt: new Date(),
        })
        .where(eq(productMasterVersions.id, id))
        .returning();

      await recordProductAudit(tx, {
        masterId: product.masterId,
        versionId: id,
        action: 'restored',
        userId,
        changes: { deletedAt: { old: product.deletedAt, new: null } },
      });

      await this.productSellableQuantity.recalculateAndPublishForVersion(id, tx);

      return restored;
    }, tx);
  }

  /**
   * Master 자체를 soft delete (product_masters.deletedAt 설정)
   * Master가 삭제되면 모든 Version은 자동으로 조회되지 않음 (join 시 필터링)
   * Active 버전이 있었다면 ProductMasterDeleted 이벤트 발행
   */
  async deleteMaster(masterId: string, userId: string, tx?: DbTransaction): Promise<ProductMaster> {
    return await this.db.run(async (tx) => {
      // 1. Master 존재 및 삭제 여부 확인
      const [master] = await tx.select().from(productMasters).where(eq(productMasters.id, masterId));

      if (!master) {
        throw new NotFoundException(`Master not found: ${masterId}`);
      }

      if (master.deletedAt) {
        throw new BadRequestException('Master is already deleted');
      }

      // 2. Active 버전 확인 (이벤트 발행용)
      const [activeVersion] = await tx
        .select()
        .from(productMasterVersions)
        .where(and(eq(productMasterVersions.masterId, masterId), eq(productMasterVersions.status, 'active')))
        .limit(1);

      // 3. Master soft delete
      const [deletedMaster] = await tx
        .update(productMasters)
        .set({
          deletedAt: new Date(),
          deletedBy: userId,
        })
        .where(eq(productMasters.id, masterId))
        .returning();

      // 4. Active 버전이 있었다면 이벤트 발행
      if (activeVersion) {
        await this._emitMasterDeletedEvent(masterId, tx);
      }

      await recordProductAudit(tx, {
        masterId,
        versionId: activeVersion?.id ?? null,
        action: 'master_deleted',
        userId,
        changes: { deletedAt: { old: null, new: deletedMaster.deletedAt } },
      });

      await this.productSellableQuantity.recalculateAndPublishForMaster(masterId, tx);

      return deletedMaster;
    }, tx);
  }

  /**
   * Master 복원 (product_masters.deletedAt = null)
   */
  async restoreMaster(masterId: string, userId: string, tx?: DbTransaction): Promise<ProductMaster> {
    return await this.db.run(async (tx) => {
      // 1. Master 존재 확인 (includeDeleted)
      const [master] = await tx.select().from(productMasters).where(eq(productMasters.id, masterId));

      if (!master) {
        throw new NotFoundException(`Master not found: ${masterId}`);
      }

      if (!master.deletedAt) {
        throw new BadRequestException('Master is not deleted');
      }

      // 2. Master 복원
      const [restoredMaster] = await tx
        .update(productMasters)
        .set({
          deletedAt: null,
          deletedBy: null,
        })
        .where(eq(productMasters.id, masterId))
        .returning();

      await recordProductAudit(tx, {
        masterId,
        versionId: null,
        action: 'master_restored',
        userId,
        changes: { deletedAt: { old: master.deletedAt, new: null } },
      });

      await this.productSellableQuantity.recalculateAndPublishForMaster(masterId, tx);

      return restoredMaster;
    }, tx);
  }

  /**
   * Get all soft-deleted products
   */
  async findDeleted(tx?: DbTransaction): Promise<MasterProductWithPrimaryVersionDto[]> {
    return await this.db.run(async (tx) => {
      // 모든 master 를 가져오고, 각 master 에 보여줄 버전을 1) active, 2) inactive 최신, 3) 없으면 null 순서로 선택
      const masters = await tx.select().from(productMasters).where(isNotNull(productMasters.deletedAt)); // 삭제된 master 만 가져올 경우

      const results: MasterProductWithPrimaryVersionDto[] = [];

      for (const master of masters) {
        let primaryVersion: ProductVersionDto | null = null;

        // 1. active 버전 조회
        const [activeVersion] = await tx
          .select()
          .from(productMasterVersions)
          .where(and(eq(productMasterVersions.masterId, master.id), eq(productMasterVersions.status, 'active')))
          .limit(1);

        if (activeVersion) {
          primaryVersion = activeVersion;
        } else {
          // 2. 가장 최근 inactive 버전 조회
          const [inactiveVersion] = await tx
            .select()
            .from(productMasterVersions)
            .where(and(eq(productMasterVersions.masterId, master.id), eq(productMasterVersions.status, 'inactive')))
            .orderBy(desc(productMasterVersions.createdAt))
            .limit(1);

          if (inactiveVersion) {
            primaryVersion = inactiveVersion;
          }
        }

        results.push({
          ...master,
          primaryVersion: primaryVersion,
        });
      }

      return results;
    }, tx);
  }

  /**
   * Hard delete (permanent) - use with caution
   */
  async hardDelete(id: string, userId: string, tx?: DbTransaction): Promise<{ deleted: boolean }> {
    return await this.db.run(async (tx) => {
      const [initial] = await tx
        .select({ masterId: productMasterVersions.masterId })
        .from(productMasterVersions)
        .where(eq(productMasterVersions.id, id));

      if (!initial) {
        throw new NotFoundException(`Product with ID ${id} not found`);
      }

      await lockProductMasters(tx, [initial.masterId]);

      const [product] = await tx.select().from(productMasterVersions).where(eq(productMasterVersions.id, id));

      if (!product) {
        throw new NotFoundException(`Product with ID ${id} not found`);
      }

      await recordProductAudit(tx, { masterId: product.masterId, versionId: id, action: 'hard_deleted', userId });

      const purchaseConstraintMappings = await tx
        .select({ purchaseConstraintId: productMasterPurchaseConstraints.purchaseConstraintId })
        .from(productMasterPurchaseConstraints)
        .where(
          and(
            eq(productMasterPurchaseConstraints.masterId, product.masterId),
            eq(productMasterPurchaseConstraints.versionId, id),
          ),
        );

      const quantityDiscountMappings = await tx
        .select({ quantityDiscountId: productMasterQuantityDiscounts.quantityDiscountId })
        .from(productMasterQuantityDiscounts)
        .where(eq(productMasterQuantityDiscounts.versionId, id));

      await tx.delete(productMasterVersions).where(eq(productMasterVersions.id, id));

      await this._cleanupOrphanedPurchaseConstraints(
        purchaseConstraintMappings.map((mapping) => mapping.purchaseConstraintId),
        tx,
      );
      await deleteEntitiesIfUnmapped(
        tx,
        {
          entityTable: productQuantityDiscounts,
          entityIdColumn: productQuantityDiscounts.id,
          junctionTable: productMasterQuantityDiscounts,
          junctionFkColumn: productMasterQuantityDiscounts.quantityDiscountId,
        },
        quantityDiscountMappings.map((mapping) => mapping.quantityDiscountId),
      );

      return { deleted: true };
    }, tx);
  }

  private async _cleanupOrphanedPurchaseConstraints(
    candidateConstraintIds: string[],
    tx: DbTransaction,
  ): Promise<void> {
    await deleteEntitiesIfUnmapped(
      tx,
      {
        entityTable: productPurchaseConstraints,
        entityIdColumn: productPurchaseConstraints.id,
        junctionTable: productMasterPurchaseConstraints,
        junctionFkColumn: productMasterPurchaseConstraints.purchaseConstraintId,
      },
      candidateConstraintIds,
    );
  }

  /**
   * Apply option diff to a draft version
   */
  private async _applyOptionDiff(
    versionId: string,
    masterId: string,
    optionDiff: OptionDiff,
    tx: DbTransaction,
  ): Promise<boolean> {
    let structureChanged = false;
    const locale = 'ko-KR';

    // 1. add: 새 옵션 그룹 추가
    if (optionDiff.add && optionDiff.add.length > 0) {
      structureChanged = true;
      for (const addOption of optionDiff.add) {
        // 옵션 그룹 엔티티 생성
        const [optionGroup] = await tx.insert(productOptionGroups).values({}).returning();

        // Display 정보 저장
        await tx.insert(productOptionGroupDisplays).values({
          optionGroupId: optionGroup.id,
          masterId: masterId,
          versionId: versionId,
          locale,
          displayName: addOption.displayName,
          description: addOption.description,
          sortOrder: addOption.sortOrder ?? 0,
        });

        // 매핑 테이블 연결
        await tx.insert(productMasterOptionGroups).values({
          id: uuidv7(),
          masterId: masterId,
          optionGroupId: optionGroup.id,
          versionId: versionId,
        });

        // 옵션 값들 생성
        for (const addValue of addOption.values) {
          const [optionValue] = await tx
            .insert(productOptionValues)
            .values({ optionGroupId: optionGroup.id })
            .returning();

          await tx.insert(productOptionValueDisplays).values({
            optionValueId: optionValue.id,
            masterId: masterId,
            versionId: versionId,
            locale,
            displayName: addValue.displayName,
            colorCode: addValue.colorCode,
            imageUrl: addValue.imageUrl,
            sortOrder: addValue.sortOrder ?? 0,
          });
        }
      }
    }

    // 2. modifyDisplay: 표시 정보만 수정
    if (optionDiff.modifyDisplay && optionDiff.modifyDisplay.length > 0) {
      for (const modify of optionDiff.modifyDisplay) {
        const updates: any = {};
        if (modify.displayName) updates.displayName = modify.displayName;
        if (modify.description !== undefined) updates.description = modify.description;
        if (modify.sortOrder !== undefined) updates.sortOrder = modify.sortOrder;

        if (Object.keys(updates).length > 0) {
          await tx
            .update(productOptionGroupDisplays)
            .set(updates)
            .where(
              and(
                eq(productOptionGroupDisplays.optionGroupId, modify.optionGroupId),
                eq(productOptionGroupDisplays.masterId, masterId),
                eq(productOptionGroupDisplays.versionId, versionId),
                eq(productOptionGroupDisplays.locale, locale),
              ),
            );
        }

        if (modify.values && modify.values.length > 0) {
          for (const valueModify of modify.values) {
            const valueUpdates: any = {};
            if (valueModify.displayName) valueUpdates.displayName = valueModify.displayName;
            if (valueModify.colorCode !== undefined) valueUpdates.colorCode = valueModify.colorCode;
            if (valueModify.imageUrl !== undefined) valueUpdates.imageUrl = valueModify.imageUrl;
            if (valueModify.sortOrder !== undefined) valueUpdates.sortOrder = valueModify.sortOrder;

            if (Object.keys(valueUpdates).length > 0) {
              await tx
                .update(productOptionValueDisplays)
                .set(valueUpdates)
                .where(
                  and(
                    eq(productOptionValueDisplays.optionValueId, valueModify.optionValueId),
                    eq(productOptionValueDisplays.masterId, masterId),
                    eq(productOptionValueDisplays.versionId, versionId),
                    eq(productOptionValueDisplays.locale, locale),
                  ),
                );
            }
          }
        }
      }
    }

    // 3. addValues: 기존 옵션 그룹에 새 값 추가
    if (optionDiff.addValues && optionDiff.addValues.length > 0) {
      structureChanged = true;
      for (const addValues of optionDiff.addValues) {
        for (const addValue of addValues.values) {
          const [optionValue] = await tx
            .insert(productOptionValues)
            .values({ optionGroupId: addValues.optionGroupId })
            .returning();

          await tx.insert(productOptionValueDisplays).values({
            optionValueId: optionValue.id,
            masterId: masterId,
            versionId: versionId,
            locale,
            displayName: addValue.displayName,
            colorCode: addValue.colorCode,
            imageUrl: addValue.imageUrl,
            sortOrder: addValue.sortOrder ?? 0,
          });
        }
      }
    }

    // 4. removeValues: 기존 옵션 그룹에서 값 삭제
    if (optionDiff.removeValues && optionDiff.removeValues.length > 0) {
      structureChanged = true;
      for (const removeValues of optionDiff.removeValues) {
        for (const optionValueId of removeValues.optionValueIds) {
          await tx
            .delete(productOptionValueDisplays)
            .where(
              and(
                eq(productOptionValueDisplays.optionValueId, optionValueId),
                eq(productOptionValueDisplays.masterId, masterId),
                eq(productOptionValueDisplays.versionId, versionId),
              ),
            );

          this.logger.log(`Removed option value ${optionValueId} from master ${masterId} version ${versionId}`);
        }
      }
    }

    // 5. remove: 옵션 그룹 제거 (매핑만 제거)
    if (optionDiff.remove && optionDiff.remove.length > 0) {
      structureChanged = true;
      for (const optionGroupId of optionDiff.remove) {
        await tx
          .delete(productMasterOptionGroups)
          .where(
            and(
              eq(productMasterOptionGroups.masterId, masterId),
              eq(productMasterOptionGroups.optionGroupId, optionGroupId),
              eq(productMasterOptionGroups.versionId, versionId),
            ),
          );
      }
    }

    return structureChanged;
  }

  /**
   * 옵션 구조 변경에 따른 variant 재생성
   * - 옵션 그룹 추가/삭제: 모든 기존 variant 버리고 재생성
   * - 옵션값만 추가/삭제: 승계 가능한 variant는 승계, 나머지는 증분 처리
   */
  private async _regenerateVariantsForVersion(
    masterId: string,
    versionId: string,
    changeType: 'option_group_changed' | 'option_value_changed',
    tx: DbTransaction,
  ): Promise<void> {
    const [master] = await tx
      .select()
      .from(productMasterVersions)
      .where(and(eq(productMasterVersions.masterId, masterId), eq(productMasterVersions.id, versionId)))
      .limit(1);

    if (!master) {
      throw new NotFoundException(`Master not found: ${masterId} version ${versionId}`);
    }

    const locale = 'ko-KR';

    if (changeType === 'option_group_changed') {
      // 옵션 그룹 구조 변경 → 전체 재생성
      this.logger.log(
        `Option group structure changed for ${master.masterId} v${versionId}. Regenerating all variants.`,
      );

      // 1. 기존 매핑 조회 (삭제 전에 저장)
      const existingMappings = await tx
        .select({ variantId: productMasterVariants.variantId })
        .from(productMasterVariants)
        .where(
          and(eq(productMasterVariants.masterId, master.masterId), eq(productMasterVariants.versionId, versionId)),
        );

      const existingVariantIds = existingMappings.map((m) => m.variantId);

      // 2. 기존 매핑 모두 삭제
      await tx
        .delete(productMasterVariants)
        .where(
          and(eq(productMasterVariants.masterId, master.masterId), eq(productMasterVariants.versionId, versionId)),
        );

      // 3. 현재 버전의 옵션 구조로 variant 전체 생성 (이벤트 없이)
      const optionGroups = await this._getVersionOptionGroupsWithDisplays(master.masterId, versionId, locale, tx);

      await this._generateVariantsWithoutEvents(master, optionGroups, tx);

      // 4. 제거된 variant 정리 (전체 재생성이므로 모든 기존 variant가 후보)
      const newMappings = await tx
        .select({ variantId: productMasterVariants.variantId })
        .from(productMasterVariants)
        .where(
          and(eq(productMasterVariants.masterId, master.masterId), eq(productMasterVariants.versionId, versionId)),
        );

      const newVariantIds = newMappings.map((m) => m.variantId);
      const removedVariantIds = existingVariantIds.filter((id) => !newVariantIds.includes(id));

      if (removedVariantIds.length > 0) {
        await this._cleanupOrphanedVariants(master.masterId, versionId, removedVariantIds, tx);
      }

      this.logger.log(
        `Variant regeneration complete: ${newVariantIds.length} total variants created (${removedVariantIds.length} removed)`,
      );
    } else {
      // 옵션값만 변경 → 증분 업데이트 (승계 + 추가/제외)
      this.logger.log(`Option values changed for ${master.masterId} v${versionId}. Applying incremental update.`);

      // 1. 현재 버전의 옵션 구조 조회
      const currentOptionGroups = await this._getVersionOptionGroupsWithDisplays(
        master.masterId,
        versionId,
        locale,
        tx,
      );

      if (currentOptionGroups.length === 0) {
        this.logger.warn(`No option groups found for version ${versionId}. Skipping variant regeneration.`);
        return;
      }

      // 2. 새 조합 목록 생성
      const newCombinations = this.generateOptionCombinations(currentOptionGroups);

      // 3. 부모 버전에서 기존 variant 조회
      const parentVersionVariants = await this._getParentVersionVariants(master.masterId, versionId, tx);
      const currentVersionVariants = await this._getVersionVariants(master.masterId, versionId, tx);
      const inheritableVariants = [...currentVersionVariants, ...parentVersionVariants];

      // 4. 기존 매핑 조회 (삭제 전에 저장)
      const existingVariantIds = currentVersionVariants.map((variant) => variant.variantId);

      // 5. 기존 매핑 삭제
      await tx
        .delete(productMasterVariants)
        .where(
          and(eq(productMasterVariants.masterId, master.masterId), eq(productMasterVariants.versionId, versionId)),
        );

      // 6. 승계 및 신규 생성
      let inheritedCount = 0;
      let createdCount = 0;
      const newVariantIds: string[] = [];

      for (const combination of newCombinations) {
        const matchingVariant = this._findMatchingVariant(inheritableVariants, combination);

        if (matchingVariant) {
          // 승계: 기존 variant 매핑 복사
          await tx.insert(productMasterVariants).values({
            id: uuidv7(),
            masterId: master.masterId,
            variantId: matchingVariant.variantId,
            versionId: versionId,
            createdAt: new Date(),
          });

          newVariantIds.push(matchingVariant.variantId);
          inheritedCount++;
          this.logger.debug(`Inherited variant ${matchingVariant.variantId} to v${versionId}`);
        } else {
          // 신규 생성 (이벤트 없이)
          const [variant] = await tx
            .insert(productVariants)
            .values({
              variantName: combination.map((v) => v.displayName).join(' × '),
              isDefault: false,
              status: 'active',
            })
            .returning();

          await tx.insert(productMasterVariants).values({
            id: uuidv7(),
            masterId: master.masterId,
            variantId: variant.id,
            versionId: versionId,
            createdAt: new Date(),
          });

          // variant-option 연결
          for (const optionValue of combination) {
            await tx.insert(variantOptionValues).values({
              variantId: variant.id,
              optionValueId: optionValue.optionValueId || optionValue.id,
            });
          }

          newVariantIds.push(variant.id);
          createdCount++;
          this.logger.debug(`Created new variant ${variant.id} for v${versionId}`);
        }
      }

      // 7. 제거된 variant 정리
      const removedVariantIds = existingVariantIds.filter((id) => !newVariantIds.includes(id));

      if (removedVariantIds.length > 0) {
        await this._cleanupOrphanedVariants(master.masterId, versionId, removedVariantIds, tx);
      }

      this.logger.log(
        `Variant regeneration complete: ${inheritedCount} inherited, ${createdCount} created, ${newVariantIds.length} total (${removedVariantIds.length} removed)`,
      );
    }
  }

  /**
   * 이벤트 발행 없이 variant 생성 (_generateVariants의 복사본)
   */
  private async _generateVariantsWithoutEvents(
    version: ProductMasterVersion,
    optionGroups: any[],
    tx: DbTransaction,
  ): Promise<void> {
    if (!optionGroups || optionGroups.length === 0) {
      const [variant] = await tx
        .insert(productVariants)
        .values({
          variantName: null,
          isDefault: true,
          status: 'active',
        })
        .returning();

      await tx.insert(productMasterVariants).values({
        id: uuidv7(),
        masterId: version.masterId,
        variantId: variant.id,
        versionId: version.id,
        createdAt: new Date(),
      });

      return;
    }

    const combinations = this.generateOptionCombinations(optionGroups);

    for (const combination of combinations) {
      const [variant] = await tx
        .insert(productVariants)
        .values({
          variantName: combination.map((v) => v.displayName).join(' × '),
          isDefault: false,
          status: 'active',
        })
        .returning();

      await tx.insert(productMasterVariants).values({
        id: uuidv7(),
        masterId: version.masterId,
        variantId: variant.id,
        versionId: version.id,
        createdAt: new Date(),
      });

      for (const optionValue of combination) {
        await tx.insert(variantOptionValues).values({
          variantId: variant.id,
          optionValueId: optionValue.optionValueId || optionValue.id,
        });
      }
    }
  }

  /**
   * 부모 버전의 variant와 옵션 조합 조회
   */
  private async _getParentVersionVariants(
    masterId: string,
    versionId: string,
    tx: DbTransaction,
  ): Promise<Array<{ variantId: string; optionValueIds: string[] }>> {
    // 현재 버전의 부모 조회
    const [currentVersionRow] = await tx
      .select({ parentVersionId: productMasterVersions.parentVersionId })
      .from(productMasterVersions)
      .where(and(eq(productMasterVersions.masterId, masterId), eq(productMasterVersions.id, versionId)))
      .limit(1);

    if (!currentVersionRow || !currentVersionRow.parentVersionId) {
      this.logger.debug(`No parent version for v${versionId}`);
      return [];
    }

    // 부모 버전 정보 조회
    const [parentVersion] = await tx
      .select()
      .from(productMasterVersions)
      .where(eq(productMasterVersions.id, currentVersionRow.parentVersionId))
      .limit(1);

    if (!parentVersion) {
      this.logger.warn(`Parent version not found: ${currentVersionRow.parentVersionId}`);
      return [];
    }

    const result = await this._getVersionVariants(masterId, parentVersion.id, tx);

    this.logger.debug(`Found ${result.length} variants in parent version ${parentVersion.version}`);

    return result;
  }

  private async _getVersionVariants(
    masterId: string,
    versionId: string,
    tx: DbTransaction,
  ): Promise<Array<{ variantId: string; optionValueIds: string[] }>> {
    const variantMappings = await tx
      .select({ variantId: productMasterVariants.variantId })
      .from(productMasterVariants)
      .where(and(eq(productMasterVariants.masterId, masterId), eq(productMasterVariants.versionId, versionId)));

    if (variantMappings.length === 0) {
      return [];
    }

    const optionValues = await tx
      .select({ variantId: variantOptionValues.variantId, optionValueId: variantOptionValues.optionValueId })
      .from(variantOptionValues)
      .where(
        inArray(
          variantOptionValues.variantId,
          variantMappings.map((mapping) => mapping.variantId),
        ),
      );

    const optionValueIdsByVariant = new Map<string, string[]>();

    for (const { variantId, optionValueId } of optionValues) {
      const optionValueIds = optionValueIdsByVariant.get(variantId);

      if (optionValueIds) {
        optionValueIds.push(optionValueId);
      } else {
        optionValueIdsByVariant.set(variantId, [optionValueId]);
      }
    }

    return variantMappings.map(({ variantId }) => ({
      variantId,
      optionValueIds: optionValueIdsByVariant.get(variantId) ?? [],
    }));
  }

  /**
   * 옵션 조합이 동일한 variant 찾기
   */
  private _findMatchingVariant(
    parentVariants: Array<{ variantId: string; optionValueIds: string[] }>,
    combination: any[],
  ): { variantId: string } | null {
    const targetIds = combination.map((c) => c.optionValueId || c.id).sort();

    for (const parentVariant of parentVariants) {
      const parentIds = [...parentVariant.optionValueIds].sort();

      if (targetIds.length === parentIds.length && targetIds.every((id, idx) => id === parentIds[idx])) {
        return { variantId: parentVariant.variantId };
      }
    }

    return null;
  }

  /**
   * 고아 variant 정리
   * - 오직 하나의 draft 버전에만 참조되던 variant가 제거될 때 엔티티 삭제
   * - Active/inactive 버전이 참조하거나, 여러 버전이 참조하면 삭제 불가
   */
  private async _cleanupOrphanedVariants(
    masterId: string,
    versionId: string,
    removedVariantIds: string[],
    tx: DbTransaction,
  ): Promise<void> {
    if (removedVariantIds.length === 0) {
      return;
    }

    let deletedCount = 0;
    const deletedVariantIds: string[] = [];

    for (const variantId of removedVariantIds) {
      // 1. 이 variant를 참조하는 모든 버전 매핑 조회
      const allMappings = await tx
        .select({
          versionId: productMasterVariants.versionId,
          status: productMasterVersions.status,
        })
        .from(productMasterVariants)
        .innerJoin(
          productMasterVersions,
          and(
            eq(productMasterVariants.masterId, productMasterVersions.masterId),
            eq(productMasterVariants.versionId, productMasterVersions.id),
          ),
        )
        .where(and(eq(productMasterVariants.masterId, masterId), eq(productMasterVariants.variantId, variantId)));

      // 2. 삭제 조건 검증
      const canDelete =
        allMappings.length === 0 ||
        (allMappings.length === 1 && allMappings[0].status === 'draft' && allMappings[0].versionId === versionId);

      if (canDelete) {
        // 3. Variant 엔티티 삭제
        await tx.delete(productVariants).where(eq(productVariants.id, variantId));

        deletedVariantIds.push(variantId);
        deletedCount++;
        this.logger.log(
          `Deleted orphaned variant entity: ${variantId} (only referenced by current draft v${versionId})`,
        );
      } else {
        this.logger.debug(
          `Kept variant entity: ${variantId} (referenced by ${allMappings.length} version(s): ${allMappings.map((m) => `v${m.versionId}(${m.status})`).join(', ')})`,
        );
      }
    }

    await removeOrphanVariantStock(tx, deletedVariantIds);

    if (deletedCount > 0) {
      this.logger.log(
        `Cleaned up ${deletedCount} orphaned variant entities out of ${removedVariantIds.length} candidates`,
      );
    }
  }

  /**
   * Get version option groups with display information
   */

  private async _getVersionOptionGroupsWithDisplays(
    masterId: string,
    versionId: string,
    locale: string = 'ko-KR',
    tx: DbTransaction,
  ): Promise<VersionOptionGroupWithDisplays[]> {
    const groups = await tx
      .select({
        optionGroupId: productMasterOptionGroups.optionGroupId,
        displayName: productOptionGroupDisplays.displayName,
        description: productOptionGroupDisplays.description,
        sortOrder: productOptionGroupDisplays.sortOrder,
      })
      .from(productMasterOptionGroups)
      .innerJoin(
        productOptionGroupDisplays,
        and(
          eq(productMasterOptionGroups.optionGroupId, productOptionGroupDisplays.optionGroupId),
          eq(productMasterOptionGroups.masterId, productOptionGroupDisplays.masterId),
          eq(productMasterOptionGroups.versionId, productOptionGroupDisplays.versionId),
          eq(productOptionGroupDisplays.locale, locale),
        ),
      )
      .where(and(eq(productMasterOptionGroups.masterId, masterId), eq(productMasterOptionGroups.versionId, versionId)))
      .orderBy(productOptionGroupDisplays.sortOrder);

    const result: VersionOptionGroupWithDisplays[] = [];

    for (const group of groups) {
      const values = await tx
        .select({
          optionValueId: productOptionValues.id,
          displayName: productOptionValueDisplays.displayName,
          colorCode: productOptionValueDisplays.colorCode,
          imageUrl: productOptionValueDisplays.imageUrl,
          sortOrder: productOptionValueDisplays.sortOrder,
        })
        .from(productOptionValues)
        .innerJoin(
          productOptionValueDisplays,
          and(
            eq(productOptionValues.id, productOptionValueDisplays.optionValueId),
            eq(productOptionValueDisplays.masterId, masterId),
            eq(productOptionValueDisplays.versionId, versionId),
            eq(productOptionValueDisplays.locale, locale),
          ),
        )
        .where(eq(productOptionValues.optionGroupId, group.optionGroupId))
        .orderBy(productOptionValueDisplays.sortOrder);

      result.push({
        ...group,
        values,
      });
    }

    return result;
  }
}
