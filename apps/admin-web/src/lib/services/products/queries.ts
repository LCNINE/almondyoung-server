// src/lib/services/products/queries.ts
// PIM API 쿼리 훅

'use client';

import {
  keepPreviousData,
  useQuery,
  useSuspenseQuery,
} from '@tanstack/react-query';
import { productQueryKeys } from './query-keys';
import { products } from '@/lib/api/domains';
import { channelListingsClient } from '@/lib/api/domains/products/channel-listings.client';
import { channelCategoriesClient } from '@/lib/api/domains/products/channel-categories.client';
import type {
  CategoryDto,
  ChannelVariantListQuery,
  CategoryTreeResponseDto,
  CategoryPathResponseDto,
  MasterDto,
  MastersQuery,
  MastersResponseDto,
  MyDraftsQuery,
  PricePreviewDto,
  VariantDto,
  VariantsQuery,
  VariantsResponseDto,
  VariantPriceDto,
  ActiveChannelsResponseDto,
  NoticeListQuery,
  AdminShopListingListQuery,
  SitePopupListQuery,
  TopNoticeListQuery,
} from '@/lib/types/dto/products';
import type { PrintKind } from '@/lib/types/dto/print-catalog';
import type { BatchVariantInfo } from '@/lib/api/domains/products/variants.client';
import type {
  MasterVersionDetailDto,
  ProductMasterDetail,
  ProductVariantsResponse,
} from './products-detail.types';

// ===== 카테고리 관련 쿼리 =====

/**
 * 카테고리 트리 조회
 * - includeInactive: 어드민 트리에서 비활성 카테고리까지 노출하려면 true.
 */
export const useCategoryTree = (options?: {
  maxDepth?: number;
  includeInactive?: boolean;
}) => {
  return useQuery({
    queryKey: productQueryKeys.categoryTree(options),
    queryFn: () => products.categories.getTree(options),
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
  });
};

/**
 * 카테고리 상세 조회
 */
export const useCategory = (id: string) => {
  return useQuery({
    queryKey: productQueryKeys.category(id),
    queryFn: () => products.categories.get(id),
    enabled: !!id,
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
  });
};

/**
 * 하위 카테고리 조회
 */
export const useCategoryChildren = (id: string) => {
  return useQuery({
    queryKey: productQueryKeys.categoryChildren(id),
    queryFn: () => products.categories.getChildren(id),
    enabled: !!id,
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
  });
};

/**
 * 카테고리 경로 조회
 */
export const useCategoryPath = (id: string) => {
  return useQuery({
    queryKey: productQueryKeys.categoryPath(id),
    queryFn: () => products.categories.getPath(id),
    enabled: !!id,
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
  });
};

// ===== 제품 마스터 관련 쿼리 =====

/**
 * 제품 마스터 목록 조회
 */
export const useMasters = (query: MastersQuery = {}) => {
  return useQuery({
    queryKey: productQueryKeys.mastersList(query),
    queryFn: () => products.masters.getList(query),
    staleTime: 30 * 1000, // 30초
    gcTime: 5 * 60 * 1000, // 5분
  });
};

/**
 * 제품 마스터 목록 요약 조회
 * 백엔드 `GET /masters` 가 실제로 반환하는 ProductSummaryDto 모양에 맞춰진 훅.
 */
export const useMastersSummary = (query: MastersQuery = {}) => {
  return useQuery({
    queryKey: productQueryKeys.mastersSummaryList(query),
    queryFn: () => products.masters.getListSummary(query),
    staleTime: 30 * 1000,
    gcTime: 5 * 60 * 1000,
  });
};

/**
 * 내 작성중(임시저장) 상품 목록 조회
 */
export const useMyDrafts = (
  query: MyDraftsQuery = {},
  options: { refetchOnMount?: 'always' } = {}
) => {
  return useQuery({
    queryKey: productQueryKeys.myDrafts(query),
    queryFn: () => products.versions.listMyDrafts(query),
    staleTime: 30 * 1000,
    gcTime: 5 * 60 * 1000,
    ...options,
  });
};

/**
 * 제품 마스터 상세 조회
 */
export const useMaster = (id: string) => {
  return useQuery({
    queryKey: productQueryKeys.master(id),
    queryFn: () => products.masters.get(id),
    enabled: !!id,
    staleTime: 30 * 1000,
    gcTime: 5 * 60 * 1000,
  });
};

/**
 * 제품 마스터 상세 조회 (Suspense).
 * products-detail 페이지 전용. 글로벌 MasterDto 가 백엔드 응답과 어긋나있어
 * 로컬 ProductMasterDetail 타입으로 받는다. 정합 정비는 별도 PR.
 */
export const useMasterSuspense = (id: string) => {
  return useSuspenseQuery({
    queryKey: productQueryKeys.master(id),
    queryFn: async () =>
      (await products.masters.get(id)) as unknown as ProductMasterDetail,
    staleTime: 30 * 1000,
    gcTime: 5 * 60 * 1000,
  });
};

/**
 * 제품 마스터 ID 목록으로 배치 조회 (썸네일/이름 lookup용)
 */
export const useMastersByIds = (ids: string[]) => {
  const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
  return useQuery({
    queryKey: productQueryKeys.mastersBatch(uniqueIds),
    queryFn: () => products.masters.listByIds(uniqueIds),
    enabled: uniqueIds.length > 0,
    staleTime: 60 * 1000,
    gcTime: 5 * 60 * 1000,
  });
};

/**
 * 제품 마스터 배치 조회
 */
export const useMastersByIdsSuspense = (ids: string[]) => {
  const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
  return useSuspenseQuery({
    queryKey: productQueryKeys.mastersBatch(uniqueIds),
    queryFn: () => products.masters.listByIds(uniqueIds),
    staleTime: 60 * 1000,
    gcTime: 5 * 60 * 1000,
  });
};

/**
 * 가격 미리보기 조회
 */
export const useMasterPricePreview = (id: string) => {
  return useQuery({
    queryKey: productQueryKeys.masterPricePreview(id),
    queryFn: () => products.masters.getPricePreview(id),
    enabled: !!id,
    staleTime: 30 * 1000,
    gcTime: 5 * 60 * 1000,
  });
};

// ===== 제품 변형 관련 쿼리 =====

/**
 * 마스터별 제품 변형 조회
 */
export const useVariantsByMaster = (query: VariantsQuery) => {
  return useQuery({
    queryKey: productQueryKeys.variantsByMaster(query.masterId, query),
    queryFn: () => products.variants.getByMaster(query.masterId, query),
    enabled: !!query.masterId,
    staleTime: 30 * 1000,
    gcTime: 5 * 60 * 1000,
  });
};

/**
 * 마스터별 제품 변형 조회 (Suspense).
 * products-detail 페이지 전용. 글로벌 VariantDto 가 백엔드 응답과 어긋나있어
 * 로컬 ProductVariantsResponse 타입으로 받는다. 정합 정비는 별도 PR.
 */
export const useVariantsByMasterSuspense = (
  masterId: string,
  page = 1,
  limit = 100
) => {
  const query = { masterId, page, limit };
  return useSuspenseQuery({
    queryKey: productQueryKeys.variantsByMaster(masterId, query),
    queryFn: async () =>
      (await products.variants.getByMaster(
        masterId,
        query
      )) as unknown as ProductVariantsResponse,
    staleTime: 30 * 1000,
    gcTime: 5 * 60 * 1000,
  });
};

/**
 * 마스터별 제품 변형 조회. 응답 모양은 useVariantsByMasterSuspense 와 같다.
 * 필요할 때만 부르도록 enabled 로 지연할 수 있다.
 */
export const useVariantRowsByMaster = (
  masterId: string,
  { page = 1, limit = 100, enabled = true } = {}
) => {
  const query = { masterId, page, limit };
  return useQuery({
    queryKey: productQueryKeys.variantsByMaster(masterId, query),
    queryFn: async () =>
      (await products.variants.getByMaster(
        masterId,
        query
      )) as unknown as ProductVariantsResponse,
    enabled: enabled && !!masterId,
    staleTime: 30 * 1000,
    gcTime: 5 * 60 * 1000,
  });
};

export const useVariantsByMasterVersionSuspense = (
  masterId: string,
  versionId: string,
  page = 1,
  limit = 100
) => {
  const query = { masterId, versionId, page, limit };
  return useSuspenseQuery({
    queryKey: productQueryKeys.variantsByMasterVersion(
      masterId,
      versionId,
      query
    ),
    queryFn: async () =>
      (await products.variants.getByMasterVersion(
        masterId,
        versionId,
        query
      )) as unknown as ProductVariantsResponse,
    staleTime: 30 * 1000,
    gcTime: 5 * 60 * 1000,
  });
};

/**
 * Variant 일괄 조회 (PIM batch endpoint)
 * 매칭 페이지 등에서 N+1 방지용
 */
/** includeInactive 면 판매 중인 버전에서 빠진 품목도 마지막 공개 버전의 이름으로 받는다 */
export const useVariantsBatch = (ids: string[], includeInactive = false) => {
  return useQuery({
    queryKey: [...productQueryKeys.variantsBatch(ids), { includeInactive }],
    queryFn: () => products.variants.getBatch(ids, includeInactive),
    enabled: ids.length > 0,
    staleTime: 60 * 1000,
    gcTime: 5 * 60 * 1000,
    select: (data: BatchVariantInfo[]) => {
      const map = new Map<string, BatchVariantInfo>();
      data.forEach((v) => map.set(v.id, v));
      return map;
    },
  });
};

/**
 * 제품 변형 가격 조회
 */
export const useVariantPrice = (id: string) => {
  return useQuery({
    queryKey: productQueryKeys.variantPrice(id),
    queryFn: () => products.variants.getPrice(id),
    enabled: !!id,
    staleTime: 30 * 1000,
    gcTime: 5 * 60 * 1000,
  });
};

// ===== 활성 판매 채널 조회 (order/input 등에서 사용) =====

export const useActiveChannels = () => {
  return useQuery({
    queryKey: productQueryKeys.activeChannels(),
    queryFn: () => products.channels.getActive(),
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
  });
};

// ===== 채널별 제품 관련 쿼리 =====

// ===== 배너 그룹 관련 쿼리 =====

export const useBannerGroups = (query?: { category?: string }) => {
  return useQuery({
    queryKey: productQueryKeys.bannerGroupsList(query ?? {}),
    queryFn: () => products.bannerGroups.list(query),
    staleTime: 2 * 60 * 1000,
  });
};

export const useBannerGroup = (id: string) => {
  return useQuery({
    queryKey: productQueryKeys.bannerGroup(id),
    queryFn: () => products.bannerGroups.get(id),
    enabled: !!id,
    staleTime: 2 * 60 * 1000,
  });
};

export const useBannersByGroup = (groupId: string, includeInactive = true) => {
  return useQuery({
    queryKey: productQueryKeys.bannersByGroup(groupId),
    queryFn: () => products.banners.listByGroup(groupId, includeInactive),
    enabled: !!groupId,
    staleTime: 2 * 60 * 1000,
  });
};

// ===== 태그 관련 쿼리 =====

export const useTagGroups = (query?: { isActive?: boolean }) => {
  return useQuery({
    queryKey: productQueryKeys.tagGroupsList(query ?? {}),
    queryFn: () => products.tags.listGroups(query),
    staleTime: 2 * 60 * 1000,
  });
};

export const useTagGroup = (id: string) => {
  return useQuery({
    queryKey: productQueryKeys.tagGroup(id),
    queryFn: () => products.tags.getGroup(id),
    enabled: !!id,
    staleTime: 2 * 60 * 1000,
  });
};

// ===== 버전 관련 쿼리 =====

export const useMasterVersions = (masterId: string) => {
  return useQuery({
    queryKey: productQueryKeys.masterVersions(masterId),
    queryFn: () => products.versions.listByMaster(masterId),
    enabled: !!masterId,
    staleTime: 30 * 1000,
  });
};

/**
 * 버전 트리 조회 (Suspense). 버전 트리 페이지 전용.
 * 백엔드가 parent→children 재귀 트리로 응답한다.
 */
export const useVersionTreeSuspense = (masterId: string) => {
  return useSuspenseQuery({
    queryKey: productQueryKeys.masterVersions(masterId),
    queryFn: () => products.versions.listByMaster(masterId),
    staleTime: 30 * 1000,
  });
};

/**
 * 특정 버전 상세 조회 (Suspense). products-detail 페이지가 ?versionId 로 진입했을 때 사용.
 * MasterDto/VersionDetailDto 정합 정비 전까지는 로컬 타입으로 받는다.
 */
export const useVersionDetailSuspense = (
  masterId: string,
  versionId: string
) => {
  return useSuspenseQuery({
    queryKey: productQueryKeys.versionDetailRaw(masterId, versionId),
    queryFn: () => products.versions.getById(masterId, versionId),
    staleTime: 30 * 1000,
    gcTime: 5 * 60 * 1000,
  });
};

export const useVersionDetail = (
  masterId: string,
  versionId: string | null
) => {
  return useQuery<MasterVersionDetailDto>({
    queryKey: versionId
      ? productQueryKeys.versionDetailRaw(masterId, versionId)
      : [...productQueryKeys.masterVersions(masterId), 'detail', 'none'],
    queryFn: () => {
      if (!versionId) {
        throw new Error('versionId is required');
      }
      return products.versions.getById(masterId, versionId);
    },
    enabled: !!masterId && !!versionId,
    staleTime: 30 * 1000,
    gcTime: 5 * 60 * 1000,
  });
};

// ===== 가격 관리 관련 쿼리 =====

export const useVersionPricingRules = (versionId: string) => {
  return useQuery({
    queryKey: productQueryKeys.pricingVersionRules(versionId),
    queryFn: () => products.pricing.versions.getRules(versionId),
    enabled: !!versionId,
    staleTime: 30 * 1000,
  });
};

export const useVersionQuantityDiscount = (masterId: string, versionId: string) => {
  return useQuery({
    queryKey: productQueryKeys.pricingVersionQuantityDiscount(versionId),
    queryFn: () => products.pricing.versions.getQuantityDiscount(masterId, versionId),
    enabled: !!masterId && !!versionId,
    staleTime: 30 * 1000,
  });
};

export const useActiveVersion = (masterId: string, enabled: boolean) => {
  return useQuery({
    queryKey: productQueryKeys.activeVersion(masterId),
    queryFn: () => products.versions.getActive(masterId),
    enabled: enabled && !!masterId,
    retry: false,
    staleTime: 30 * 1000,
  });
};

export const useVersionAddons = (masterId: string, versionId: string) => {
  return useQuery({
    queryKey: productQueryKeys.versionAddons(masterId, versionId),
    queryFn: () => products.versions.getAddons(masterId, versionId),
    enabled: !!masterId && !!versionId,
    staleTime: 30 * 1000,
  });
};

export const useAddonRecommendations = (
  masterId: string,
  enabled: boolean
) => {
  return useQuery({
    queryKey: productQueryKeys.addonRecommendations(masterId),
    queryFn: () => products.versions.getAddonRecommendations(masterId),
    enabled: enabled && !!masterId,
    staleTime: 30 * 1000,
  });
};

export const useMasterPricingRules = (masterId: string) => {
  return useQuery({
    queryKey: productQueryKeys.pricingMasterRules(masterId),
    queryFn: () => products.pricing.masters.getRules(masterId),
    enabled: !!masterId,
    staleTime: 30 * 1000,
    retry: (count, error: any) => {
      if (error?.response?.status === 404) return false;
      return count < 2;
    },
  });
};

export const useVersionVariantPriceSet = (
  versionId: string,
  variantId: string
) => {
  return useQuery({
    queryKey: productQueryKeys.pricingVersionPriceSet(versionId, variantId),
    queryFn: () => products.pricing.versions.getPriceSet(versionId, variantId),
    enabled: !!versionId && !!variantId,
    staleTime: 30 * 1000,
  });
};

export const useMasterVariantPriceSet = (
  masterId: string,
  variantId: string
) => {
  return useQuery({
    queryKey: productQueryKeys.pricingMasterPriceSet(masterId, variantId),
    queryFn: () => products.pricing.masters.getPriceSet(masterId, variantId),
    enabled: !!masterId && !!variantId,
    staleTime: 30 * 1000,
  });
};

// ===== 채널 리스팅 =====

export const useChannelVariantList = (query: ChannelVariantListQuery) => {
  return useQuery({
    queryKey: productQueryKeys.channelVariantList(query),
    queryFn: () => channelListingsClient.listVariants(query),
    enabled: !!query.salesChannelId,
    staleTime: 30 * 1000,
  });
};

// ===== 채널 카테고리 =====

export const useChannelCategories = () => {
  return useQuery({
    queryKey: productQueryKeys.channelCategories,
    queryFn: () => channelCategoriesClient.listChannelCategories(),
    staleTime: 60 * 1000,
  });
};

// ===== 감사 로그 =====

export const useAuditLogs = (params: {
  page: number;
  limit: number;
  action?: string;
}) => {
  return useQuery({
    queryKey: productQueryKeys.auditLogs(params),
    queryFn: () => products.audit.list(params),
    placeholderData: keepPreviousData,
    staleTime: 30 * 1000,
  });
};

export const useProductAuditHistory = (masterId: string) => {
  return useQuery({
    queryKey: productQueryKeys.auditProduct(masterId),
    queryFn: () => products.audit.getProductHistory(masterId),
    enabled: !!masterId,
    staleTime: 30 * 1000,
  });
};

// ===== 공지사항 관련 쿼리 =====

export const useNotices = (query?: NoticeListQuery) => {
  return useQuery({
    queryKey: productQueryKeys.noticesList(query ?? {}),
    queryFn: () => products.notices.list(query),
    staleTime: 2 * 60 * 1000,
  });
};

export const useNotice = (id: string) => {
  return useQuery({
    queryKey: productQueryKeys.notice(id),
    queryFn: () => products.notices.get(id),
    enabled: !!id,
    staleTime: 2 * 60 * 1000,
  });
};

// ===== 샵매매 관련 쿼리 =====

export const useShopListings = (query: AdminShopListingListQuery) => {
  return useQuery({
    queryKey: productQueryKeys.shopListingsList(query),
    queryFn: () => products.shopListings.list(query),
    staleTime: 30 * 1000,
  });
};

export const useAlmondTemplates = () => {
  return useQuery({
    queryKey: productQueryKeys.almondTemplates,
    queryFn: () => products.almondTemplates.list(),
    staleTime: 30 * 1000,
  });
};

export const useAlmondTemplate = (id: string) => {
  return useQuery({
    queryKey: productQueryKeys.almondTemplate(id),
    queryFn: () => products.almondTemplates.get(id),
    enabled: !!id,
    // 편집기에서 고치고 돌아와 다시 검사하면 새 검사 결과를 읽어야 한다
    staleTime: 0,
  });
};

export const usePrintOptions = (kind: PrintKind, width: number, height: number) => {
  return useQuery({
    queryKey: productQueryKeys.printOptions(kind, width, height),
    queryFn: () => products.printCatalog.options(kind, width, height),
    enabled: width > 0 && height > 0,
    staleTime: 5 * 60 * 1000,
  });
};

export const useAlmondTemplateCategories = () => {
  return useQuery({
    queryKey: productQueryKeys.almondTemplateCategories,
    queryFn: () => products.almondTemplateCategories.list(),
    staleTime: 30 * 1000,
  });
};

export const useShopListing = (id: string) => {
  return useQuery({
    queryKey: productQueryKeys.shopListing(id),
    queryFn: () => products.shopListings.get(id),
    enabled: !!id,
    // 판정 직전의 submittedAt 이 곧 CAS 기준이라 오래 두지 않는다
    staleTime: 0,
  });
};

// ===== 팝업 공지 관련 쿼리 =====

export const useSitePopups = (query?: SitePopupListQuery) => {
  return useQuery({
    queryKey: productQueryKeys.sitePopupsList(query ?? {}),
    queryFn: () => products.sitePopups.list(query),
    staleTime: 2 * 60 * 1000,
  });
};

export const useSitePopup = (id: string) => {
  return useQuery({
    queryKey: productQueryKeys.sitePopup(id),
    queryFn: () => products.sitePopups.get(id),
    enabled: !!id,
    staleTime: 2 * 60 * 1000,
  });
};

// ===== 인테리어 투어 관련 쿼리 =====

export const useInteriorTours = () => {
  return useQuery({
    queryKey: productQueryKeys.interiorTours,
    queryFn: () => products.interiorTours.list(),
    staleTime: 2 * 60 * 1000,
  });
};

export const useInteriorTourCategories = () => {
  return useQuery({
    queryKey: productQueryKeys.interiorTourCategories,
    queryFn: () => products.interiorTours.listCategories(),
    staleTime: 2 * 60 * 1000,
  });
};

export const useInteriorTourContacts = () => {
  return useQuery({
    queryKey: productQueryKeys.interiorTourContacts,
    queryFn: () => products.interiorTours.listContacts(),
    staleTime: 2 * 60 * 1000,
  });
};

// ===== 상단 공지 띠 관련 쿼리 =====

export const useTopNotices = (query?: TopNoticeListQuery) => {
  return useQuery({
    queryKey: productQueryKeys.topNoticesList(query ?? {}),
    queryFn: () => products.topNotices.list(query),
    staleTime: 2 * 60 * 1000,
  });
};

// ===== 시즌 테마 관련 쿼리 =====

export const useSeasonThemes = () => {
  return useQuery({
    queryKey: productQueryKeys.seasonThemes,
    queryFn: () => products.seasonThemes.list(),
    staleTime: 2 * 60 * 1000,
  });
};
